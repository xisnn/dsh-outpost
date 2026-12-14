package com.dshpocket.adbpairing

import java.io.Closeable

/**
 * JNI wrapper over BoringSSL SPAKE2 + HKDF(SHA-256) + AES-128-GCM for
 * Android Wireless Debugging pairing (`adb pair`).
 */
class AdbPairingContext private constructor(
    private var nativePtr: Long,
) : Closeable {

    val msg: ByteArray
        get() {
            check(nativePtr != 0L) { "AdbPairingContext already closed" }
            return nativeMsg(nativePtr)
                ?: throw IllegalStateException("SPAKE2_generate_msg failed")
        }

    fun initCipher(theirMsg: ByteArray): Boolean {
        check(nativePtr != 0L) { "AdbPairingContext already closed" }
        return nativeInitCipher(nativePtr, theirMsg)
    }

    fun encrypt(plaintext: ByteArray): ByteArray {
        check(nativePtr != 0L) { "AdbPairingContext already closed" }
        return nativeEncrypt(nativePtr, plaintext)
            ?: throw IllegalStateException("AES-128-GCM seal failed")
    }

    fun decrypt(ciphertext: ByteArray): ByteArray {
        check(nativePtr != 0L) { "AdbPairingContext already closed" }
        return nativeDecrypt(nativePtr, ciphertext)
            ?: throw IllegalStateException("AES-128-GCM open failed")
    }

    override fun close() {
        val ptr = nativePtr
        if (ptr != 0L) {
            nativePtr = 0L
            nativeDestroy(ptr)
        }
    }

    companion object {
        @Volatile
        private var libraryLoaded = false

        @JvmStatic
        fun ensureLoaded() {
            if (!libraryLoaded) {
                synchronized(this) {
                    if (!libraryLoaded) {
                        System.loadLibrary("dsh-adb-pairing")
                        libraryLoaded = true
                    }
                }
            }
        }

        @JvmStatic
        fun createClient(password: ByteArray): AdbPairingContext {
            ensureLoaded()
            val ptr = nativeCreate(true, password)
            check(ptr != 0L) { "Failed to allocate native SPAKE2 pairing context" }
            return AdbPairingContext(ptr)
        }

        @JvmStatic
        fun createServerForTest(password: ByteArray): AdbPairingContext {
            ensureLoaded()
            val ptr = nativeCreate(false, password)
            check(ptr != 0L) { "Failed to allocate native SPAKE2 server context" }
            return AdbPairingContext(ptr)
        }

        @JvmStatic
        private external fun nativeCreate(isClient: Boolean, pswd: ByteArray): Long

        @JvmStatic
        private external fun nativeMsg(ptr: Long): ByteArray?

        @JvmStatic
        private external fun nativeInitCipher(ptr: Long, theirMsg: ByteArray): Boolean

        @JvmStatic
        private external fun nativeEncrypt(ptr: Long, input: ByteArray): ByteArray?

        @JvmStatic
        private external fun nativeDecrypt(ptr: Long, input: ByteArray): ByteArray?

        @JvmStatic
        private external fun nativeDestroy(ptr: Long)
    }
}
