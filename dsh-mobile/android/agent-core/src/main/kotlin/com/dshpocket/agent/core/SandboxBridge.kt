package com.dshpocket.agent.core

import java.io.Closeable
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

interface SandboxRunBridge : Closeable {
    val environment: Map<String, String>
    fun registered(relative: String): String?
}

/** Challenges are single use. Only the child environment receives the per-command secret. */
class SandboxBridgeGrant(
    private val active: () -> Boolean,
    private val progress: ((String) -> Unit)?,
    private val artifact: ((String) -> String)?,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
) : Closeable {
    private val random = SecureRandom()
    private val key = bytes(32)
    val socketName = "rurea-" + hex(bytes(16))
    val environment get() = mapOf("RUREA_BRIDGE_SOCKET" to socketName, "RUREA_BRIDGE_TOKEN" to hex(key))
    @Volatile private var closed = false
    fun available() = !closed && active()
    private var pending: String? = null
    private var lastProgress: Long? = null
    private var messages = 0
    private val files = mutableMapOf<String, String>()

    private fun bytes(count: Int) = ByteArray(count).also(random::nextBytes)
    private fun hex(input: ByteArray) = input.joinToString("") { "%02x".format(it) }
    @Synchronized fun challenge(): String {
        check(!closed && active())
        return hex(bytes(24)).also { pending = it }
    }
    @Synchronized fun registered(relative: String) = files[relative]

    @Synchronized fun request(challenge: String, action: String, value: String, proof: String): String {
        val expected = pending
        pending = null
        if (closed || !active() || expected != challenge || proof.length != 64) return "DENIED"
        val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }
        val signed = hex(mac.doFinal("$challenge\n$action\n$value".toByteArray(Charsets.UTF_8)))
        if (!MessageDigest.isEqual(signed.toByteArray(), proof.toByteArray())) return "DENIED"
        return when (action) {
            "progress" -> {
                val text = value.filterNot(Char::isISOControl).trim().take(160)
                if (progress == null || text.isEmpty()) return "DENIED"
                val time = now()
                if (messages >= 60 || lastProgress?.let { time - it < 750 } == true) return "LIMIT"
                progress.invoke(text)
                messages++
                lastProgress = time
                "OK"
            }
            "artifact" -> {
                if (artifact == null || !value.startsWith("/workspace/") || value.length > 512 || '\\' in value || value.any(Char::isISOControl)) return "DENIED"
                val path = runCatching { SandboxPackPolicy.checkWorkspacePath(value.removePrefix("/workspace/")) }.getOrNull() ?: return "DENIED"
                if (path.split('/').any { it.startsWith('.') }) return "DENIED"
                if (path in files) return "ALREADY"
                if (files.size >= 24) return "LIMIT"
                files[path] = artifact.invoke(path)
                "OK"
            }
            else -> "DENIED"
        }
    }
    override fun close() {
        closed = true
        synchronized(this) { pending = null; key.fill(0) }
    }
}
