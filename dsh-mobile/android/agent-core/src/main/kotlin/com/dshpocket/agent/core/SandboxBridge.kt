package com.dshpocket.agent.core

import java.io.Closeable
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

interface SandboxRunBridge : Closeable {
    val environment: Map<String, String>
    fun finishGuest() = close()
    fun registeredFiles(): List<String> = emptyList()
    fun publishChanged(relative: String): String? = null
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
    @Volatile private var acceptingGuest = true
    fun available() = !closed && active()
    private var pending: String? = null
    private var lastProgress: Long? = null
    private var messages = 0
    private val files = mutableMapOf<String, String>()

    private companion object {
        const val MAX_ARTIFACTS = 24
    }

    private fun bytes(count: Int) = ByteArray(count).also(random::nextBytes)
    private fun hex(input: ByteArray) = input.joinToString("") { "%02x".format(it) }
    @Synchronized fun challenge(): String {
        check(acceptingGuest && available())
        return hex(bytes(24)).also { pending = it }
    }
    @Synchronized fun registeredFiles(): List<String> = files.values.toList()

    private fun artifactPath(relative: String): String? {
        if (relative.length > 512 - "/workspace/".length || '\\' in relative || relative.any(Char::isISOControl)) return null
        return runCatching { SandboxPackPolicy.checkWorkspacePath(relative) }.getOrNull()
            ?.takeUnless { path -> path.split('/').any { it.startsWith('.') } }
    }

    @Synchronized fun publishChanged(relative: String): String? {
        if (!available() || artifact == null) return null
        val path = artifactPath(relative) ?: return null
        return files[path] ?: if (files.size < MAX_ARTIFACTS) artifact.invoke(path).also { files[path] = it } else null
    }

    @Synchronized fun request(challenge: String, action: String, value: String, proof: String): String {
        val expected = pending
        pending = null
        if (!acceptingGuest || !available() || expected != challenge || proof.length != 64) return "DENIED"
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
                if (artifact == null || !value.startsWith("/workspace/")) return "DENIED"
                val path = artifactPath(value.removePrefix("/workspace/")) ?: return "DENIED"
                if (path in files) return "ALREADY"
                if (files.size >= MAX_ARTIFACTS) return "LIMIT"
                files[path] = artifact.invoke(path)
                "OK"
            }
            else -> "DENIED"
        }
    }
    fun finishGuest() {
        acceptingGuest = false
        synchronized(this) { pending = null; key.fill(0) }
    }

    override fun close() {
        closed = true
        finishGuest()
    }
}
