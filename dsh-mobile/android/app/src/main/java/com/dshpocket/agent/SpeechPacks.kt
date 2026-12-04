package com.dshpocket.agent

import android.content.Context
import android.os.Build
import com.dshpocket.agent.core.*
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipFile
import org.json.JSONObject

internal object SpeechDecoder {
    init { System.loadLibrary("rurea-speech") }
    external fun open(binary: String, data: String): Boolean
    external fun recognize(pcm: ByteArray): ByteArray?
    external fun release()
}

internal class SpeechPacks private constructor(context: Context) {
    companion object {
        @Volatile private var instance: SpeechPacks? = null
        fun get(context: Context) = instance ?: synchronized(this) { instance ?: SpeechPacks(context.applicationContext).also { instance = it } }
        val preset = SpeechPackManifest("中文普通话 · 小型", "https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip", "3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba", 43898754)
        private const val runtimeUrl = "https://repo.maven.apache.org/maven2/com/alphacephei/vosk-android/0.3.75/vosk-android-0.3.75.aar"
        private val hashes = mapOf("arm64-v8a" to "06965ebb4e5eb3a9e4a815755e178d9553392e3fe8d3d368ac46952ad3694173",
            "armeabi-v7a" to "a89defe2b093be392c793fd9fe21c65dd0a86818de9e42eef51b76db92549181",
            "x86" to "ecc56ef0a441f2bab6ff34401f4b6935576fd58e9f41d207026efabd748b3982",
            "x86_64" to "139c42691fae9f5a65c390c0a1311fac1fc9119be662469f32e1af6cefbe496f")
    }
    private val store = OfflineSpeechPackStore(File(context.noBackupFilesDir, "speech-packs"))
    private val abi = Build.SUPPORTED_ABIS.first { it in hashes }
    private var modelDigest: String? = null
    private val busy = AtomicBoolean(false)
    @Volatile private var cancelled = false
    @Volatile private var connection: HttpURLConnection? = null
    @Volatile var progress = 0L; private set
    @Volatile var total = 0L; private set
    @Volatile private var installed = store.manifest()?.name.orEmpty()
    @Volatile private var size = store.diskBytes()
    fun state() = JSONObject().put("installed", installed).put("bytes", size).put("busy", busy.get()).put("progress", progress).put("total", total)
    fun available() = installed.isNotEmpty()
    @Synchronized fun reserve(): Boolean {
        if (!busy.compareAndSet(false, true)) return false
        cancelled = false; progress = 0; total = 0
        return true
    }
    fun finishInstall() { connection = null; busy.set(false) }
    fun cancel() { cancelled = true; connection?.disconnect() }
    private fun checkActive() { check(!cancelled) { "安装已取消" } }
    private fun <T> download(url: String, limit: Long, read: (InputStream) -> T): T {
        val http = URL(url).openConnection() as HttpURLConnection
        connection = http
        try {
            http.connectTimeout = 10000; http.readTimeout = 15000; http.instanceFollowRedirects = false
            checkActive(); require(http.responseCode == 200 && http.contentLengthLong <= limit) { "下载失败或超过大小上限" }
            return http.inputStream.use(read)
        } finally { http.disconnect(); if (connection === http) connection = null }
    }
    fun manifest(raw: String): SpeechPackManifest {
        val source = raw.trim()
        if (source.startsWith("{")) { require(source.length <= 8192); return SpeechPackManifest.parse(source) }
        val uri = java.net.URI(source); require(uri.scheme in setOf("http", "https") && uri.host != null && uri.userInfo == null)
        return download(source, 8192) { stream -> java.io.ByteArrayOutputStream().use { out ->
            SpeechPackIO.copy(stream, out, 8192); SpeechPackManifest.parse(out.toString("UTF-8"))
        } }
    }
    fun install(m: SpeechPackManifest, local: (() -> InputStream)?) {
        checkActive(); total = m.bytes
        run {
            val install: (InputStream) -> Unit = { input ->
                store.install(m, input, { n -> checkActive(); progress = maxOf(progress, n) }) { data ->
                    val lib = File(data, "runtime/$abi/libvosk.so")
                    if (!lib.exists()) {
                        lib.parentFile!!.mkdirs()
                        val archive = File(data.parentFile, "runtime.tmp")
                        total = m.bytes + 13472638
                        download(runtimeUrl, 13472638) { source -> SpeechPackIO.verified(source, archive, 13472638,
                            "ab2f8b91ac8051561aa325546b35fed9a68b36b8121bac5c6fb927525c4adfad") { n -> checkActive(); progress = m.bytes + n } }
                        ZipFile(archive).use { zip -> zip.getInputStream(zip.getEntry("jni/$abi/libvosk.so")).use { source ->
                            lib.outputStream().use { SpeechPackIO.copy(source, it, 12L * 1024 * 1024) { checkActive() } }
                        } }
                        check(archive.delete())
                    }
                    synchronized(this) {
                        try { load(data) } finally { SpeechDecoder.release(); modelDigest = null }
                    }
                }
            }
            if (local != null) local().use(install) else download(m.url, m.bytes, install)
            installed = m.name; size = store.diskBytes()
        }
    }
    private fun load(data: File) {
        val binary = File(data, "runtime/$abi/libvosk.so")
        require(binary.length() in 1..12582912)
        val digest = MessageDigest.getInstance("SHA-256").digest(binary.readBytes()).joinToString("") { "%02x".format(it) }
        require(digest == hashes[abi]) { "解码组件签名校验失败" }
        check(binary.setReadOnly())
        val model = data.walkTopDown().maxDepth(3).firstOrNull { it.isDirectory && File(it, "am/final.mdl").isFile && File(it, "conf/model.conf").isFile }
        require(model != null && SpeechDecoder.open(binary.absolutePath, model.absolutePath)) { "语音包模型不可用" }
    }
    @Synchronized fun decode(pcm: ByteArray): String {
        val digest = requireNotNull(store.manifest()).sha256
        if (modelDigest != digest) {
            load(File(requireNotNull(store.directory()), "data")); modelDigest = digest
        }
        return VoiceProfile.transcript(requireNotNull(SpeechDecoder.recognize(pcm)).toString(Charsets.UTF_8))
    }
    fun uninstall() {
        check(busy.compareAndSet(false, true)) { "请先取消安装" }
        try { synchronized(this) { if (modelDigest != null) SpeechDecoder.release(); modelDigest = null; store.uninstall(); installed = ""; size = 0 } }
        finally { busy.set(false) }
    }
}
