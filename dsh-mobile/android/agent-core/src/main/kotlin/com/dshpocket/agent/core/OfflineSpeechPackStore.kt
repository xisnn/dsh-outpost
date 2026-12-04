package com.dshpocket.agent.core

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.zip.ZipFile
import kotlinx.serialization.json.*

class SpeechPackManifest(val name: String, val url: String, val sha256: String, val bytes: Long) {
    init {
        require(name.isNotBlank() && name.length <= 80 && sha256.matches(Regex("[0-9a-f]{64}"))) { "清单名称或 SHA-256 无效" }
        require(bytes in 1..MAX_ARCHIVE) { "语音包大小超出上限" }
        require(url.isEmpty() || java.net.URI(url).let { it.scheme in setOf("http", "https") && it.host != null && it.userInfo == null }) { "下载地址无效" }
    }
    fun json() = buildJsonObject { put("name", name); put("url", url); put("sha256", sha256); put("bytes", bytes) }.toString()
    companion object {
        const val MAX_ARCHIVE = 256L * 1024 * 1024
        fun parse(raw: String): SpeechPackManifest {
            val j = Json.parseToJsonElement(raw).jsonObject
            return SpeechPackManifest(j.getValue("name").jsonPrimitive.content, j["url"]?.jsonPrimitive?.content.orEmpty(),
                j.getValue("sha256").jsonPrimitive.content.lowercase(), j.getValue("bytes").jsonPrimitive.long)
        }
    }
}

object SpeechPackIO {
    fun copy(source: InputStream, output: OutputStream, limit: Long, progress: (Long) -> Unit = {}): Long {
        val buffer = ByteArray(65536)
        var count = 0L
        while (true) {
            val n = source.read(buffer)
            if (n < 0) return count
            count += n
            require(count <= limit) { "语音包超过大小上限" }
            progress(count)
            output.write(buffer, 0, n)
        }
    }
    fun verified(input: InputStream, target: File, bytes: Long, hash: String, progress: (Long) -> Unit = {}) {
        val digest = MessageDigest.getInstance("SHA-256")
        val n = target.outputStream().use { out -> copy(java.security.DigestInputStream(input, digest), out, bytes, progress) }
        require(n == bytes && digest.digest().joinToString("") { "%02x".format(it) } == hash) { "SHA-256 或文件大小校验失败" }
    }
    fun extract(zip: File, output: File, progress: () -> Unit) {
        var remaining = 512L * 1024 * 1024
        ZipFile(zip).use { archive ->
            require(archive.size() in 1..1024) { "语音包文件数超限" }
            for (entry in archive.entries()) {
                progress()
                val parts = entry.name.trimEnd('/').split('/')
                require(parts.all { it.matches(Regex("[A-Za-z0-9_.-]{1,150}")) && it != ".." && it != "." } && parts.size <= 12) { "包内路径无效" }
                val dest = File(output, entry.name)
                if (entry.isDirectory) continue
                require(entry.size in 0..remaining && !dest.exists()) { "包内文件无效或过大" }
                dest.parentFile.mkdirs()
                archive.getInputStream(entry).use { input -> dest.outputStream().use { remaining -= copy(input, it, remaining) { progress() } } }
            }
        }
    }
}

/** One replaceable slot. Staging and publication share a filesystem. Interrupted replacements recover at open. */
class OfflineSpeechPackStore(private val root: File) {
    private val active = File(root, "active")
    private val old = File(root, "previous")
    private val stage = File(root, "incoming")
    init {
        root.mkdirs()
        if (!active.exists() && old.exists()) check(old.renameTo(active))
        stage.deleteRecursively(); old.deleteRecursively()
    }
    fun manifest() = File(active, "manifest.json").takeIf { it.isFile }?.let { SpeechPackManifest.parse(it.readText()) }
    fun diskBytes() = active.walkTopDown().filter { it.isFile }.sumOf { it.length() }
    fun directory(): File? = active.takeIf { File(it, "manifest.json").isFile }
    @Synchronized fun install(m: SpeechPackManifest, stream: InputStream, progress: (Long) -> Unit, prepare: (File) -> Unit) {
        check(stage.mkdir())
        try {
            val archive = File(stage, "download.tmp")
            SpeechPackIO.verified(stream, archive, m.bytes, m.sha256, progress)
            val data = File(stage, "data").also { check(it.mkdir()) }
            SpeechPackIO.extract(archive, data) { progress(m.bytes) }
            check(archive.delete())
            prepare(data)
            File(stage, "manifest.json").writeText(m.json())
            progress(m.bytes)
            if (active.exists()) check(active.renameTo(old))
            if (!stage.renameTo(active)) { old.renameTo(active); error("无法启用语音包") }
            old.deleteRecursively()
        } finally { stage.deleteRecursively() }
    }
    @Synchronized fun uninstall() { check(active.deleteRecursively() && old.deleteRecursively()) { "语音包卸载失败" } }
}

enum class VoiceAsrRoute { SYSTEM, OFFLINE, CLOUD, INSTALL }
object VoiceAsrPolicy {
    fun resolve(mode: String, system: Boolean, pack: Boolean, cloud: Boolean): VoiceAsrRoute = when {
        mode == "auto" && cloud -> VoiceAsrRoute.CLOUD
        mode != "offline_pack" && system -> VoiceAsrRoute.SYSTEM
        pack -> VoiceAsrRoute.OFFLINE
        else -> VoiceAsrRoute.INSTALL
    }
}
