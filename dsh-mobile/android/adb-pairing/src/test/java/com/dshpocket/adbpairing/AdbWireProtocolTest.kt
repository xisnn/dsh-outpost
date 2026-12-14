package com.dshpocket.adbpairing

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPublicKey
import javax.crypto.Cipher

class AdbWireProtocolTest {

    @Test
    fun adbPacketRoundTripAndChecksum() {
        val payload = "host::features=shell_v2".toByteArray(Charsets.UTF_8)
        val wire = AdbWireProtocol.encodeAdbPacket(
            AdbWireProtocol.A_CNXN,
            AdbWireProtocol.A_VERSION,
            AdbWireProtocol.MAX_PAYLOAD,
            payload,
        )
        assertEquals(24 + payload.size, wire.size)

        val header = AdbWireProtocol.decodeAdbHeader(wire)
        assertEquals(AdbWireProtocol.A_CNXN, header.command)
        assertEquals(AdbWireProtocol.A_VERSION, header.arg0)
        assertEquals(AdbWireProtocol.MAX_PAYLOAD, header.arg1)
        assertEquals(payload.size, header.dataLength)
        assertTrue(header.verifyMagic())

        val parsed = header.copy(data = wire.copyOfRange(24, wire.size))
        assertTrue(parsed.verifyChecksum())
    }

    @Test
    fun pairingHeaderAndPeerInfoEncoding() {
        val header = AdbWireProtocol.encodePairingHeader(
            type = AdbWireProtocol.PAIRING_TYPE_PEER_INFO,
            payloadSize = 8208,
        )
        assertEquals(6, header.size)
        val decoded = AdbWireProtocol.decodePairingHeader(header)
        assertEquals(1.toByte(), decoded.version)
        assertEquals(AdbWireProtocol.PAIRING_TYPE_PEER_INFO, decoded.type)
        assertEquals(8208, decoded.payloadSize)

        val pubBytes = "QUFBQQ== rurea@android\u0000".toByteArray(Charsets.UTF_8)
        val peerInfo = AdbWireProtocol.encodePeerInfo(pubBytes)
        assertEquals(8192, peerInfo.size)
        assertEquals(0.toByte(), peerInfo[0])
        assertArrayEquals(pubBytes, peerInfo.copyOfRange(1, 1 + pubBytes.size))
        assertEquals(0.toByte(), peerInfo[8191])
    }

    @Test
    fun rsaPublicKeyStructAndTokenSignatureVerify() {
        val kpg = KeyPairGenerator.getInstance("RSA")
        kpg.initialize(2048)
        val kp = kpg.generateKeyPair()
        val pub = kp.public as RSAPublicKey

        val struct = AdbPublicKeyEncoder.encodeStruct(pub)
        assertEquals(524, struct.size)
        val buf = ByteBuffer.wrap(struct).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(64, buf.getInt(0))
        assertEquals(pub.publicExponent.toInt(), buf.getInt(520))

        val wireKey = AdbPublicKeyEncoder.encodeAdbKeyWireBytes(pub, "rurea@test")
        assertTrue(String(wireKey, Charsets.UTF_8).endsWith(" rurea@test\u0000"))

        val token = ByteArray(20) { (it * 7 + 3).toByte() }
        val sig = AdbPublicKeyEncoder.signToken(kp.private, token)
        assertEquals(256, sig.size)

        val verifier = Cipher.getInstance("RSA/ECB/PKCS1Padding")
        verifier.init(Cipher.DECRYPT_MODE, pub)
        val recovered = verifier.doFinal(sig)
        assertArrayEquals(AdbPublicKeyEncoder.SHA1_DIGEST_INFO_PREFIX + token, recovered)
    }

    @Test
    fun selfSignedX509CertParsesAndVerifies() {
        val kpg = KeyPairGenerator.getInstance("RSA")
        kpg.initialize(2048)
        val kp = kpg.generateKeyPair()

        val cert = X509SelfSignedCert.generate(kp, commonName = "Rurea")
        cert.checkValidity()
        cert.verify(kp.public)
        assertArrayEquals(kp.public.encoded, cert.publicKey.encoded)
        assertTrue(cert.subjectX500Principal.name.contains("CN=Rurea"))
    }
}
