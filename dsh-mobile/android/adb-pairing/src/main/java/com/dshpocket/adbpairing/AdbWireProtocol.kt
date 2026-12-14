package com.dshpocket.adbpairing

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Binary wire framing for both:
 * 1) ADB transport messages (`CNXN`, `AUTH`, `STLS`, `OPEN`, `OKAY`, `WRTE`, `CLSE`).
 * 2) Android 11+ Wireless Debugging pairing protocol (`PairingPacketHeader`, `PeerInfo`).
 */
object AdbWireProtocol {

    // ADB Transport commands (little-endian ASCII tags)
    const val A_SYNC = 0x434e5953
    const val A_CNXN = 0x4e584e43
    const val A_OPEN = 0x4e45504f
    const val A_OKAY = 0x59414b4f
    const val A_CLSE = 0x45534c43
    const val A_WRTE = 0x45545257
    const val A_AUTH = 0x48545541
    const val A_STLS = 0x534c5453

    const val A_VERSION = 0x01000001
    const val A_STLS_VERSION = 0x01000000
    const val MAX_PAYLOAD = 1024 * 1024
    const val ADB_HEADER_BYTES = 24

    const val ADB_AUTH_TOKEN = 1
    const val ADB_AUTH_SIGNATURE = 2
    const val ADB_AUTH_RSAPUBLICKEY = 3

    // Wireless Debugging Pairing protocol constants (big-endian header)
    const val PAIRING_HEADER_BYTES = 6
    const val CURRENT_KEY_HEADER_VERSION: Byte = 1
    const val MIN_KEY_HEADER_VERSION: Byte = 1
    const val MAX_KEY_HEADER_VERSION: Byte = 1
    const val PAIRING_TYPE_SPAKE2_MSG: Byte = 0
    const val PAIRING_TYPE_PEER_INFO: Byte = 1
    const val MAX_PAIRING_PAYLOAD = 8192 * 2

    const val PEER_INFO_BYTES = 8192
    const val PEER_INFO_TYPE_ADB_RSA_PUB_KEY: Byte = 0

    data class AdbPacket(
        val command: Int,
        val arg0: Int,
        val arg1: Int,
        val dataLength: Int,
        val dataChecksum: Int,
        val magic: Int,
        val data: ByteArray,
    ) {
        fun verifyMagic(): Boolean = magic == command.inv()

        fun verifyChecksum(): Boolean =
            dataChecksum == 0 || dataChecksum == computeChecksum(data)
    }

    data class PairingPacketHeader(
        val version: Byte,
        val type: Byte,
        val payloadSize: Int,
    )

    @JvmStatic
    fun computeChecksum(data: ByteArray): Int {
        var sum = 0
        for (b in data) {
            sum += b.toInt() and 0xFF
        }
        return sum
    }

    @JvmStatic
    fun encodeAdbPacket(
        command: Int,
        arg0: Int,
        arg1: Int,
        data: ByteArray = ByteArray(0),
    ): ByteArray {
        val len = data.size
        val buf = ByteBuffer.allocate(ADB_HEADER_BYTES + len).order(ByteOrder.LITTLE_ENDIAN)
        buf.putInt(command)
        buf.putInt(arg0)
        buf.putInt(arg1)
        buf.putInt(len)
        buf.putInt(computeChecksum(data))
        buf.putInt(command.inv())
        if (len > 0) {
            buf.put(data)
        }
        return buf.array()
    }

    @JvmStatic
    fun decodeAdbHeader(headerBytes: ByteArray): AdbPacket {
        require(headerBytes.size >= ADB_HEADER_BYTES) {
            "Expected $ADB_HEADER_BYTES ADB header bytes, got ${headerBytes.size}"
        }
        val buf = ByteBuffer.wrap(headerBytes, 0, ADB_HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN)
        val command = buf.getInt()
        val arg0 = buf.getInt()
        val arg1 = buf.getInt()
        val dataLength = buf.getInt()
        val dataChecksum = buf.getInt()
        val magic = buf.getInt()
        require(dataLength in 0..MAX_PAYLOAD) { "Invalid ADB payload length: $dataLength" }
        require(magic == command.inv()) {
            "Invalid ADB header magic: 0x${magic.toUInt().toString(16)} for cmd 0x${command.toUInt().toString(16)}"
        }
        return AdbPacket(command, arg0, arg1, dataLength, dataChecksum, magic, ByteArray(0))
    }

    @JvmStatic
    fun encodePairingHeader(
        type: Byte,
        payloadSize: Int,
        version: Byte = CURRENT_KEY_HEADER_VERSION,
    ): ByteArray {
        val buf = ByteBuffer.allocate(PAIRING_HEADER_BYTES).order(ByteOrder.BIG_ENDIAN)
        buf.put(version)
        buf.put(type)
        buf.putInt(payloadSize)
        return buf.array()
    }

    @JvmStatic
    fun decodePairingHeader(bytes: ByteArray): PairingPacketHeader {
        require(bytes.size >= PAIRING_HEADER_BYTES) {
            "Expected $PAIRING_HEADER_BYTES pairing header bytes"
        }
        val buf = ByteBuffer.wrap(bytes, 0, PAIRING_HEADER_BYTES).order(ByteOrder.BIG_ENDIAN)
        val version = buf.get()
        val type = buf.get()
        val payloadSize = buf.getInt()
        require(version in MIN_KEY_HEADER_VERSION..MAX_KEY_HEADER_VERSION) {
            "Unsupported pairing header version: $version"
        }
        require(payloadSize in 1..MAX_PAIRING_PAYLOAD) {
            "Invalid pairing payload size: $payloadSize"
        }
        return PairingPacketHeader(version, type, payloadSize)
    }

    @JvmStatic
    fun encodePeerInfo(
        adbPublicKeyWireBytes: ByteArray,
        type: Byte = PEER_INFO_TYPE_ADB_RSA_PUB_KEY,
    ): ByteArray {
        require(adbPublicKeyWireBytes.size <= PEER_INFO_BYTES - 1) {
            "PeerInfo payload exceeds ${PEER_INFO_BYTES - 1} bytes"
        }
        val out = ByteArray(PEER_INFO_BYTES)
        out[0] = type
        System.arraycopy(adbPublicKeyWireBytes, 0, out, 1, adbPublicKeyWireBytes.size)
        return out
    }
}
