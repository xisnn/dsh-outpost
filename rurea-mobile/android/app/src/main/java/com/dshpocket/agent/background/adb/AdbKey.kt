package com.dshpocket.agent.background.adb

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.dshpocket.adbpairing.AdbPublicKeyEncoder
import com.dshpocket.adbpairing.X509SelfSignedCert
import org.conscrypt.Conscrypt
import java.net.Socket
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.security.interfaces.RSAPublicKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.KeyManager
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.TrustManager
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509ExtendedTrustManager

/**
 * Manages Rurea's persistent RSA-2048 identity for built-in loopback ADB pairing & connect,
 * encrypting the private key at rest with an AndroidKeyStore AES-256-GCM master key.
 */
class AdbKey(context: Context) {

    private val appContext = context.applicationContext
    private val keyPair: KeyPair by lazy { loadOrGenerateKeyPair() }
    private val certificate: X509Certificate by lazy {
        X509SelfSignedCert.generate(keyPair, commonName = "Rurea")
    }

    val publicKeyWireBytes: ByteArray
        get() = AdbPublicKeyEncoder.encodeAdbKeyWireBytes(keyPair.public as RSAPublicKey, "rurea@android")

    val publicKeyText: String
        get() = AdbPublicKeyEncoder.encodeAdbKeyString(keyPair.public as RSAPublicKey, "rurea@android")

    fun sign(token: ByteArray): ByteArray =
        AdbPublicKeyEncoder.signToken(keyPair.private, token)

    fun createSslContext(): SSLContext {
        val provider = Conscrypt.newProvider()
        val sslContext = runCatching { SSLContext.getInstance("TLSv1.3", provider) }
            .getOrElse { SSLContext.getInstance("TLSv1.2", provider) }

        val keyManagers: Array<KeyManager> = arrayOf(object : X509ExtendedKeyManager() {
            private val alias = "rurea-adb"

            override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?): Array<String> =
                arrayOf(alias)

            override fun chooseClientAlias(
                keyTypes: Array<out String>?,
                issuers: Array<out Principal>?,
                socket: Socket?,
            ): String = alias

            override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String>? =
                null

            override fun chooseServerAlias(
                keyType: String?,
                issuers: Array<out Principal>?,
                socket: Socket?,
            ): String? = null

            override fun getCertificateChain(alias: String?): Array<X509Certificate> =
                arrayOf(certificate)

            override fun getPrivateKey(alias: String?): PrivateKey = keyPair.private
        })

        // Localhost ADB pairing/TLS endpoints present adbd's ephemeral self-signed device cert;
        // peer trust is enforced via SPAKE2 pairing password and mutual ADB key exchange.
        val trustManagers: Array<TrustManager> = arrayOf(object : X509ExtendedTrustManager() {
            override fun checkClientTrusted(
                chain: Array<out X509Certificate>?,
                authType: String?,
                socket: Socket?,
            ) = checkServerTrusted(chain, authType)

            override fun checkClientTrusted(
                chain: Array<out X509Certificate>?,
                authType: String?,
                engine: SSLEngine?,
            ) = checkServerTrusted(chain, authType)

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) =
                checkServerTrusted(chain, authType)

            override fun checkServerTrusted(
                chain: Array<out X509Certificate>?,
                authType: String?,
                socket: Socket?,
            ) = checkServerTrusted(chain, authType)

            override fun checkServerTrusted(
                chain: Array<out X509Certificate>?,
                authType: String?,
                engine: SSLEngine?,
            ) = checkServerTrusted(chain, authType)

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                require(!chain.isNullOrEmpty()) { "Peer adbd certificate chain was empty" }
                chain[0].encoded
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        })

        sslContext.init(keyManagers, trustManagers, null)
        return sslContext
    }

    private fun loadOrGenerateKeyPair(): KeyPair {
        val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val encPrivB64 = prefs.getString(KEY_PRIV_ENC, null)
        val pubB64 = prefs.getString(KEY_PUB, null)
        if (!encPrivB64.isNullOrEmpty() && !pubB64.isNullOrEmpty()) {
            val loaded = runCatching {
                val privBytes = decryptPrivateKey(Base64.decode(encPrivB64, Base64.NO_WRAP))
                val pubBytes = Base64.decode(pubB64, Base64.NO_WRAP)
                val kf = KeyFactory.getInstance("RSA")
                KeyPair(
                    kf.generatePublic(X509EncodedKeySpec(pubBytes)),
                    kf.generatePrivate(PKCS8EncodedKeySpec(privBytes)),
                )
            }.getOrNull()
            if (loaded != null) {
                return loaded
            }
        }

        val kpg = KeyPairGenerator.getInstance("RSA")
        kpg.initialize(2048)
        val generated = kpg.generateKeyPair()
        val encryptedPriv = encryptPrivateKey(generated.private.encoded)
        prefs.edit()
            .putString(KEY_PRIV_ENC, Base64.encodeToString(encryptedPriv, Base64.NO_WRAP))
            .putString(KEY_PUB, Base64.encodeToString(generated.public.encoded, Base64.NO_WRAP))
            .apply()
        return generated
    }

    private fun encryptPrivateKey(pkcs8: ByteArray): ByteArray {
        val secretKey = getOrCreateMasterKey()
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey)
        val iv = cipher.iv
        val ct = cipher.doFinal(pkcs8)
        return ByteBuffer.allocate(4 + iv.size + ct.size)
            .putInt(iv.size)
            .put(iv)
            .put(ct)
            .array()
    }

    private fun decryptPrivateKey(blob: ByteArray): ByteArray {
        val buf = ByteBuffer.wrap(blob)
        val ivLen = buf.getInt()
        require(ivLen in 8..32) { "Invalid GCM IV length: $ivLen" }
        val iv = ByteArray(ivLen)
        buf.get(iv)
        val ct = ByteArray(buf.remaining())
        buf.get(ct)
        val secretKey = getOrCreateMasterKey()
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(128, iv))
        return cipher.doFinal(ct)
    }

    private fun getOrCreateMasterKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = (ks.getEntry(KEYSTORE_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
        if (existing != null) {
            return existing
        }
        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    setUnlockedDeviceRequired(false)
                }
            }
            .build()
        kg.init(spec)
        return kg.generateKey()
    }

    private companion object {
        const val PREFS_NAME = "agent-adb-key"
        const val KEY_PRIV_ENC = "rsa_priv_enc"
        const val KEY_PUB = "rsa_pub"
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val KEYSTORE_ALIAS = "rurea_adb_master_key_v1"
        const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
