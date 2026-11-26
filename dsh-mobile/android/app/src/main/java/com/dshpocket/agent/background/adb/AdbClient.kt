package com.dshpocket.agent.background.adb

import com.dshpocket.adbpairing.AdbWireProtocol
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLSocket

/**
 * Synchronous ADB TCP / TLS client for executing local `shell:` commands against `adbd`
 * (`_adb-tls-connect._tcp` on Android 11+ or plain TCP loopback when enabled).
 */
class AdbClient(
    private val host: String,
    private val port: Int,
    private val key: AdbKey,
) : Closeable {

    private val streamIdCounter = AtomicInteger(1)
    private var socket: Socket? = null
    private var input: DataInputStream? = null
    private var output: DataOutputStream? = null
    private var tlsActive = false
    private var maxPayload = AdbWireProtocol.MAX_PAYLOAD

    fun connect(timeoutMs: Int = DEFAULT_TIMEOUT_MS, requireTls: Boolean = false) {
        close()
        val tcp = Socket()
        tcp.tcpNoDelay = true
        tcp.connect(InetSocketAddress(host, port), timeoutMs)
        tcp.soTimeout = timeoutMs

        socket = tcp
        input = DataInputStream(tcp.inputStream)
        output = DataOutputStream(tcp.outputStream)
        tlsActive = false

        writePacket(
            AdbWireProtocol.A_CNXN,
            AdbWireProtocol.A_VERSION,
            AdbWireProtocol.MAX_PAYLOAD,
            "host::".toByteArray(Charsets.UTF_8),
        )

        var sentSignature = false
        var sentPublicKey = false
        while (true) {
            val msg = readPacket()
            when (msg.command) {
                AdbWireProtocol.A_CNXN -> {
                    check(!requireTls || tlsActive) { "需要使用无线调试 TLS 连接端口" }
                    maxPayload = msg.arg1.coerceIn(4096, AdbWireProtocol.MAX_PAYLOAD)
                    return
                }

                AdbWireProtocol.A_STLS -> {
                    writePacket(AdbWireProtocol.A_STLS, AdbWireProtocol.A_STLS_VERSION, 0)
                    val sslSocket = key.createSslContext().socketFactory
                        .createSocket(tcp, host, port, true) as SSLSocket
                    sslSocket.soTimeout = timeoutMs
                    sslSocket.startHandshake()
                    socket = sslSocket
                    input = DataInputStream(sslSocket.inputStream)
                    output = DataOutputStream(sslSocket.outputStream)
                    tlsActive = true
                }

                AdbWireProtocol.A_AUTH -> {
                    check(!requireTls || tlsActive) { "需要使用无线调试 TLS 连接端口" }
                    check(msg.arg0 == AdbWireProtocol.ADB_AUTH_TOKEN) {
                        "Unexpected ADB auth challenge type=${msg.arg0}"
                    }
                    when {
                        !sentSignature -> {
                            sentSignature = true
                            val signature = key.sign(msg.data)
                            writePacket(
                                AdbWireProtocol.A_AUTH,
                                AdbWireProtocol.ADB_AUTH_SIGNATURE,
                                0,
                                signature,
                            )
                        }
                        !sentPublicKey -> {
                            sentPublicKey = true
                            writePacket(
                                AdbWireProtocol.A_AUTH,
                                AdbWireProtocol.ADB_AUTH_RSAPUBLICKEY,
                                0,
                                key.publicKeyWireBytes,
                            )
                        }
                        else -> error("ADB authentication rejected by adbd")
                    }
                }

                else -> error("Unexpected ADB handshake command: 0x${msg.command.toUInt().toString(16)}")
            }
        }
    }

    fun shellCommand(command: String, timeoutMs: Int = DEFAULT_TIMEOUT_MS): String {
        val curSocket = socket ?: error("AdbClient not connected")
        curSocket.soTimeout = timeoutMs

        val localId = streamIdCounter.getAndIncrement()
        var remoteId = 0
        val outBytes = ByteArrayOutputStream()

        writePacket(
            AdbWireProtocol.A_OPEN,
            localId,
            0,
            "shell:$command\u0000".toByteArray(Charsets.UTF_8),
        )

        while (true) {
            val msg = readPacket()
            when (msg.command) {
                AdbWireProtocol.A_OKAY -> {
                    if (msg.arg1 == localId && remoteId == 0) {
                        remoteId = msg.arg0
                    }
                }

                AdbWireProtocol.A_WRTE -> {
                    if (msg.arg1 == localId) {
                        if (remoteId == 0) {
                            remoteId = msg.arg0
                        }
                        if (msg.data.isNotEmpty()) {
                            outBytes.write(msg.data)
                        }
                        writePacket(AdbWireProtocol.A_OKAY, localId, remoteId)
                    }
                }

                AdbWireProtocol.A_CLSE -> {
                    if (msg.arg1 == localId || (remoteId != 0 && msg.arg0 == remoteId)) {
                        if (remoteId != 0) {
                            runCatching { writePacket(AdbWireProtocol.A_CLSE, localId, remoteId) }
                        }
                        break
                    }
                }

                else -> Unit
            }
        }

        return outBytes.toString(Charsets.UTF_8.name())
    }

    /**
     * Switches local `adbd` into TCP listen mode on [tcpPort] (typically `5555`) over an already
     * authenticated Wireless Debugging TLS session so loopback `127.0.0.1:5555` remains available
     * on 5G mobile data even after Wi-Fi is turned off (until device reboot).
     */
    fun enableTcpip(tcpPort: Int, timeoutMs: Int, sendIfEnabled: (() -> Unit) -> Boolean): Boolean {
        val curSocket = socket ?: error("AdbClient not connected")
        curSocket.soTimeout = timeoutMs

        val localId = streamIdCounter.getAndIncrement()
        var remoteId = 0
        val sent = sendIfEnabled {
            writePacket(
                AdbWireProtocol.A_OPEN,
                localId,
                0,
                "tcpip:$tcpPort\u0000".toByteArray(Charsets.UTF_8),
            )
        }
        if (!sent) return false

        runCatching {
            while (true) {
                val msg = readPacket()
                when (msg.command) {
                    AdbWireProtocol.A_OKAY -> {
                        if (msg.arg1 == localId && remoteId == 0) {
                            remoteId = msg.arg0
                        }
                    }

                    AdbWireProtocol.A_WRTE -> {
                        if (msg.arg1 == localId) {
                            if (remoteId == 0) {
                                remoteId = msg.arg0
                            }
                            runCatching { writePacket(AdbWireProtocol.A_OKAY, localId, remoteId) }
                        }
                    }

                    AdbWireProtocol.A_CLSE -> {
                        if (msg.arg1 == localId || (remoteId != 0 && msg.arg0 == remoteId)) {
                            if (remoteId != 0) {
                                runCatching { writePacket(AdbWireProtocol.A_CLSE, localId, remoteId) }
                            }
                            break
                        }
                    }

                    else -> Unit
                }
            }
        }

        return true
    }

    private fun writePacket(
        command: Int,
        arg0: Int,
        arg1: Int,
        data: ByteArray = ByteArray(0),
    ) {
        val out = output ?: error("AdbClient output stream closed")
        val packet = AdbWireProtocol.encodeAdbPacket(command, arg0, arg1, data)
        out.write(packet)
        out.flush()
    }

    private fun readPacket(): AdbWireProtocol.AdbPacket {
        val inp = input ?: error("AdbClient input stream closed")
        val headerBytes = ByteArray(AdbWireProtocol.ADB_HEADER_BYTES)
        inp.readFully(headerBytes)
        val header = AdbWireProtocol.decodeAdbHeader(headerBytes)
        val payload = if (header.dataLength > 0) {
            ByteArray(header.dataLength).also { inp.readFully(it) }
        } else {
            ByteArray(0)
        }
        val full = header.copy(data = payload)
        if (!tlsActive) {
            check(full.verifyChecksum()) { "ADB packet checksum mismatch" }
        }
        return full
    }

    override fun close() {
        runCatching { input?.close() }
        runCatching { output?.close() }
        runCatching { socket?.close() }
        input = null
        output = null
        socket = null
        tlsActive = false
    }

    private companion object {
        const val DEFAULT_TIMEOUT_MS = 10_000
    }
}
