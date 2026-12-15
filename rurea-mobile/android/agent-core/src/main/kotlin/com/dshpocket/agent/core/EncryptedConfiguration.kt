package com.dshpocket.agent.core

import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

object EncryptedConfiguration {
    // Covers the bounded skill library, its Base64 transport and legacy settings.
    const val MAX_BYTES = 16 * 1024 * 1024
    private val magic = "RUREA-BACKUP".toByteArray(Charsets.US_ASCII)
    private val headerSize = magic.size + 1 + 16 + 12
    private fun cipher(mode: Int, password: CharArray, header: ByteArray): Cipher {
        require(password.size in 1..512) { "请输入备份口令（最多 512 个字符）" }
        val start = magic.size + 1
        val spec = PBEKeySpec(password, header.copyOfRange(start, start + 16), 600_000, 256)
        val key = try { SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded } finally { spec.clearPassword() }
        return try { Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, header.copyOfRange(start + 16, headerSize)))
            updateAAD(header)
        } } finally { key.fill(0) }
    }
    fun encrypt(payload: ByteArray, password: CharArray): ByteArray {
        require(payload.size <= MAX_BYTES - headerSize - 16)
        val saltAndIv = ByteArray(28).also(SecureRandom()::nextBytes)
        val header = magic + byteArrayOf(1) + saltAndIv
        return header + cipher(Cipher.ENCRYPT_MODE, password, header).doFinal(payload)
    }
    fun decrypt(bytes: ByteArray, password: CharArray): ByteArray {
        require(bytes.size in (headerSize + 16)..MAX_BYTES && bytes.copyOfRange(0, magic.size).contentEquals(magic)) { "文件不是有效的 Rurea 备份" }
        require(bytes[magic.size] == 1.toByte()) { "暂不支持此备份版本" }
        return try { cipher(Cipher.DECRYPT_MODE, password, bytes.copyOf(headerSize)).doFinal(bytes, headerSize, bytes.size - headerSize) }
        catch (e: javax.crypto.BadPaddingException) { throw IllegalArgumentException("口令不正确，或备份文件已损坏", e) }
    }
}
