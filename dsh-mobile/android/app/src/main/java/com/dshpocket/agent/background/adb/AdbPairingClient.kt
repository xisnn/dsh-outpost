package com.dshpocket.agent.background.adb

import com.dshpocket.adbpairing.AdbPairingContext
import com.dshpocket.adbpairing.AdbWireProtocol
import org.conscrypt.Conscrypt
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import javax.net.ssl.SSLSocket

/**
 * Performs Android 11+ Wireless Debugging SPAKE2+AES-GCM pairing over Conscrypt TLS
 * against a local pairing port (`_adb-tls-pairing._tcp`) and registers [AdbKey] in
 * the system's persistent `/data/misc/adb/adb_keys` store.
 */
class AdbPairingClient(
    private val host: String,
    private val port: Int,
    private val pairCode: String,
    private val key: AdbKey,
) {

    fun start(timeoutMs: Int = DEFAULT_TIMEOUT_MS) {
        val cleanedCode = pairCode.trim()
        require(cleanedCode.isNotEmpty()) { "配对码不能为空" }

        val rawSocket = Socket()
        rawSocket.tcpNoDelay = true
        rawSocket.connect(InetSocketAddress(host, port), timeoutMs)
        rawSocket.soTimeout = timeoutMs

        val sslSocket = key.createSslContext().socketFactory
            .createSocket(rawSocket, host, port, true) as SSLSocket

        sslSocket.use { socket ->
            socket.soTimeout = timeoutMs
            socket.startHandshake()

            val input = DataInputStream(socket.inputStream)
            val output = DataOutputStream(socket.outputStream)

            val keyMaterial = Conscrypt.exportKeyingMaterial(
                socket,
                ADB_LABEL,
                null,
                EXPORTED_KEY_MATERIAL_BYTES,
            ) ?: error("Failed to export TLS keying material for ADB pairing")

            val password = cleanedCode.toByteArray(Charsets.UTF_8) + keyMaterial

            AdbPairingContext.createClient(password).use { pairingCtx ->
                val ourMsg = pairingCtx.msg
                writePacket(output, AdbWireProtocol.PAIRING_TYPE_SPAKE2_MSG, ourMsg)

                val peerMsg = readPacket(input, AdbWireProtocol.PAIRING_TYPE_SPAKE2_MSG)
                check(pairingCtx.initCipher(peerMsg)) {
                    "配对码校验失败，请确认 6 位无线调试配对码是否输入正确"
                }

                val ourPeerInfo = AdbWireProtocol.encodePeerInfo(key.publicKeyWireBytes)
                val encryptedPeerInfo = pairingCtx.encrypt(ourPeerInfo)
                writePacket(output, AdbWireProtocol.PAIRING_TYPE_PEER_INFO, encryptedPeerInfo)

                val peerEncryptedInfo = readPacket(input, AdbWireProtocol.PAIRING_TYPE_PEER_INFO)
                pairingCtx.decrypt(peerEncryptedInfo)
            }
        }
    }

    private fun writePacket(output: DataOutputStream, type: Byte, payload: ByteArray) {
        output.write(AdbWireProtocol.encodePairingHeader(type, payload.size))
        output.write(payload)
        output.flush()
    }

    private fun readPacket(input: DataInputStream, expectedType: Byte): ByteArray {
        val headerBytes = ByteArray(AdbWireProtocol.PAIRING_HEADER_BYTES)
        input.readFully(headerBytes)
        val header = AdbWireProtocol.decodePairingHeader(headerBytes)
        check(header.type == expectedType) {
            "Unexpected pairing packet type=${header.type}, expected=$expectedType"
        }
        val payload = ByteArray(header.payloadSize)
        input.readFully(payload)
        return payload
    }

    private companion object {
        const val ADB_LABEL = "adb-label\u0000"
        const val EXPORTED_KEY_MATERIAL_BYTES = 64
        const val DEFAULT_TIMEOUT_MS = 10_000
    }
}
