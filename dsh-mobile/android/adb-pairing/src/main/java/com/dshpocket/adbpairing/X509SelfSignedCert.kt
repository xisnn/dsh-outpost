package com.dshpocket.adbpairing

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.security.KeyPair
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Pure-Kotlin ASN.1 DER builder for a self-signed X.509 v3 certificate used during
 * Conscrypt mutual TLS with Android's `adbd`.
 */
object X509SelfSignedCert {

    // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
    private val OID_SHA256_WITH_RSA = byteArrayOf(
        0x06, 0x09,
        0x2a, 0x86.toByte(), 0x48, 0x86.toByte(), 0xf7.toByte(), 0x0d, 0x01, 0x01, 0x0b,
    )

    // commonName (CN): 2.5.4.3
    private val OID_CN = byteArrayOf(0x06, 0x03, 0x55, 0x04, 0x03)

    private val ALGORITHM_IDENTIFIER = derSequence(OID_SHA256_WITH_RSA + byteArrayOf(0x05, 0x00))

    @JvmStatic
    fun generate(
        keyPair: KeyPair,
        commonName: String = "Rurea",
        serialNumber: BigInteger = BigInteger.valueOf(System.currentTimeMillis().coerceAtLeast(1L)),
        notBefore: Date = Date(1704067200_000L), // 2024-01-01T00:00:00Z
        notAfter: Date = Date(2524521600_000L), // 2049-12-31T00:00:00Z
    ): X509Certificate {
        val positiveSerial = if (serialNumber.signum() <= 0) BigInteger.ONE else serialNumber
        val serialDer = derTag(0x02, positiveSerial.toByteArray())
        val nameDer = derSequence(
            derTag(
                0x31,
                derSequence(OID_CN + derTag(0x0c, commonName.toByteArray(Charsets.UTF_8))),
            ),
        )
        val validityDer = derSequence(
            derTag(0x17, formatUtcTime(notBefore).toByteArray(Charsets.US_ASCII)) +
                derTag(0x17, formatUtcTime(notAfter).toByteArray(Charsets.US_ASCII)),
        )
        val versionDer = derTag(0xa0.toByte(), byteArrayOf(0x02, 0x01, 0x02))
        val spkiDer = keyPair.public.encoded

        val tbs = derSequence(
            versionDer +
                serialDer +
                ALGORITHM_IDENTIFIER +
                nameDer +
                validityDer +
                nameDer +
                spkiDer,
        )

        val signer = Signature.getInstance("SHA256withRSA")
        signer.initSign(keyPair.private)
        signer.update(tbs)
        val sigBytes = signer.sign()
        val sigBitString = derTag(0x03, byteArrayOf(0x00) + sigBytes)

        val certDer = derSequence(tbs + ALGORITHM_IDENTIFIER + sigBitString)
        val factory = CertificateFactory.getInstance("X.509")
        return factory.generateCertificate(ByteArrayInputStream(certDer)) as X509Certificate
    }

    private fun formatUtcTime(date: Date): String {
        val fmt = SimpleDateFormat("yyMMddHHmmss'Z'", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(date)
    }

    private fun derSequence(content: ByteArray): ByteArray = derTag(0x30, content)

    private fun derTag(tag: Byte, content: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(content.size + 6)
        out.write(tag.toInt())
        val len = content.size
        when {
            len < 0x80 -> out.write(len)
            len <= 0xFF -> {
                out.write(0x81)
                out.write(len)
            }
            len <= 0xFFFF -> {
                out.write(0x82)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
            else -> {
                out.write(0x83)
                out.write((len ushr 16) and 0xFF)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
        }
        out.write(content)
        return out.toByteArray()
    }
}
