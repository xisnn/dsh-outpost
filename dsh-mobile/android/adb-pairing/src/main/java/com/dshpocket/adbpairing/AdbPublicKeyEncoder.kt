package com.dshpocket.adbpairing

import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.PrivateKey
import java.security.interfaces.RSAPublicKey
import javax.crypto.Cipher

/**
 * Encodes an RSA-2048 public key into AOSP's 524-byte `RSAPublicKey` struct and
 * formats the matching `adb_keys` entry & ADB RSA token signature.
 */
object AdbPublicKeyEncoder {
    const val MODULUS_BYTES = 256
    const val MODULUS_WORDS = MODULUS_BYTES / 4
    const val STRUCT_BYTES = 4 + 4 + MODULUS_BYTES + MODULUS_BYTES + 4

    // DER-encoded SHA-1 DigestInfo prefix prepended by AOSP adb_auth_sign.
    val SHA1_DIGEST_INFO_PREFIX: ByteArray = byteArrayOf(
        0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e,
        0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14,
    )

    private const val BASE64_ALPHABET =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

    @JvmStatic
    fun encodeStruct(publicKey: RSAPublicKey): ByteArray {
        val modulus = publicKey.modulus
        val exponent = publicKey.publicExponent

        val r32 = BigInteger.ONE.shiftLeft(32)
        val n0Inv = r32.subtract(modulus.modInverse(r32)).mod(r32)

        val r = BigInteger.ONE.shiftLeft(MODULUS_BYTES * 8)
        val rr = r.multiply(r).mod(modulus)

        val buf = ByteBuffer.allocate(STRUCT_BYTES).order(ByteOrder.LITTLE_ENDIAN)
        buf.putInt(MODULUS_WORDS)
        buf.putInt(n0Inv.toLong().toInt())
        buf.put(toLittleEndianPadded(modulus, MODULUS_BYTES))
        buf.put(toLittleEndianPadded(rr, MODULUS_BYTES))
        buf.putInt(exponent.toInt())
        return buf.array()
    }

    @JvmStatic
    fun encodeAdbKeyString(publicKey: RSAPublicKey, name: String = "rurea@android"): String {
        val struct = encodeStruct(publicKey)
        return "${encodeBase64(struct)} $name"
    }

    @JvmStatic
    fun encodeAdbKeyWireBytes(publicKey: RSAPublicKey, name: String = "rurea@android"): ByteArray =
        (encodeAdbKeyString(publicKey, name) + "\u0000").toByteArray(Charsets.UTF_8)

    @JvmStatic
    fun signToken(privateKey: PrivateKey, token: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding")
        cipher.init(Cipher.ENCRYPT_MODE, privateKey)
        cipher.update(SHA1_DIGEST_INFO_PREFIX)
        return cipher.doFinal(token)
    }

    internal fun toLittleEndianPadded(value: BigInteger, size: Int): ByteArray {
        val raw = value.toByteArray()
        val bigEndian = ByteArray(size)
        val copyLen = minOf(raw.size, size)
        val srcStart = raw.size - copyLen
        val dstStart = size - copyLen
        System.arraycopy(raw, srcStart, bigEndian, dstStart, copyLen)
        val littleEndian = ByteArray(size)
        for (i in 0 until size) {
            littleEndian[i] = bigEndian[size - 1 - i]
        }
        return littleEndian
    }

    @JvmStatic
    fun encodeBase64(input: ByteArray): String {
        if (input.isEmpty()) return ""
        val out = StringBuilder(((input.size + 2) / 3) * 4)
        var i = 0
        while (i < input.size) {
            val b0 = input[i++].toInt() and 0xFF
            val hasB1 = i < input.size
            val b1 = if (hasB1) input[i++].toInt() and 0xFF else 0
            val hasB2 = i < input.size
            val b2 = if (hasB2) input[i++].toInt() and 0xFF else 0
            val triple = (b0 shl 16) or (b1 shl 8) or b2
            out.append(BASE64_ALPHABET[(triple ushr 18) and 0x3F])
            out.append(BASE64_ALPHABET[(triple ushr 12) and 0x3F])
            out.append(if (hasB1) BASE64_ALPHABET[(triple ushr 6) and 0x3F] else '=')
            out.append(if (hasB2) BASE64_ALPHABET[triple and 0x3F] else '=')
        }
        return out.toString()
    }
}
