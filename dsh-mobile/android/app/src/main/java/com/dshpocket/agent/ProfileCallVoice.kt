package com.dshpocket.agent

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import com.dshpocket.agent.core.VoicePlaybackPolicy
import com.dshpocket.agent.core.VoiceRetryWindow
import java.io.File
import java.util.concurrent.Executors

internal class ProfileCallVoice(private val app: Context, ready: (String?) -> Unit, private val notice: (String) -> Unit) : CallVoice {
    private val main = Handler(Looper.getMainLooper())
    private val profiles = VoiceProfileStore(app)
    private val worker = Executors.newSingleThreadExecutor()
    private var systemReady: Boolean? = null
    private var onSystemReady: (() -> Unit)? = null
    private var closed = false
    private var generation = 0L
    private var job: CloudSpeech? = null
    private var player: MediaPlayer? = null
    private var audio: File? = null
    private val cloudRetry = VoiceRetryWindow()
    private var playing = false
    var localOnly = false
    private val system = SystemCallVoice(app) { error ->
        systemReady = error == null
        val callback = onSystemReady; onSystemReady = null; callback?.invoke()
    }
    init { main.post { if (!closed) ready(null) } }
    override val playbackLevel get() = if (playing) 0.45f else system.playbackLevel
    override fun speak(text: String, done: (Boolean) -> Unit) {
        stop()
        val turn = generation
        val selection = if (localOnly) null else profiles.active()
        fun fallback(message: String) {
            releasePlayer(); job = null
            if (message.isNotEmpty()) notice(message)
            fun play() {
                if (closed || turn != generation) return
                if (systemReady != true) { notice("系统语音包不可用，已保留字幕"); done(false); return }
                var pending = true
                val timeout = Runnable { if (pending && generation == turn) { pending = false; system.stop(); notice("系统朗读超时，已保留字幕"); done(false) } }
                main.postDelayed(timeout, (text.length * 600L + 5000L).coerceIn(10000L, 90000L))
                system.speak(text) { ok -> if (pending && generation == turn) {
                    pending = false; main.removeCallbacks(timeout)
                    if (!ok) notice("系统朗读暂不可用，已保留字幕")
                    done(ok)
                } }
            }
            if (systemReady != null) play() else {
                onSystemReady = ::play
                main.postDelayed({ onSystemReady?.let { callback -> onSystemReady = null; callback() } }, 4000)
            }
        }
        if (!VoicePlaybackPolicy.cloud(selection?.profile, selection != null, selection != null) || !cloudRetry.available(android.os.SystemClock.elapsedRealtime())) {
            fallback(if (localOnly || profiles.selected == "system") "" else "此句使用系统朗读"); return
        }
        val request = CloudSpeech(requireNotNull(selection)); job = request
        fun failed() { cloudRetry.failed(android.os.SystemClock.elapsedRealtime()); fallback("云端音色暂不可用，已切换系统朗读") }
        worker.execute {
            val file = runCatching {
                val bytes = request.speech(text); require(bytes.isNotEmpty())
                File.createTempFile("voice-", ".audio", app.cacheDir).also { f -> try { f.writeBytes(bytes) } catch (e: Exception) { f.delete(); throw e } }
            }.getOrNull()
            main.post {
                if (closed || turn != generation) { file?.delete(); return@post }
                if (file == null) { failed(); return@post }
                try {
                    audio = file; job = null
                    val media = MediaPlayer(); player = media
                    media.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    media.setDataSource(file.absolutePath)
                    media.setOnErrorListener { _, _, _ -> if (player === media) failed(); true }
                    media.setOnCompletionListener { if (player === media) { releasePlayer(); done(true) } }
                    media.setOnPreparedListener { if (player === media) {
                        if (media.duration !in 1..120000) failed() else {
                            notice("正在使用「" + selection.profile.name + "」"); media.start(); playing = true
                            main.postDelayed({ if (player === media) failed() }, media.duration + 2000L)
                        }
                    } }
                    media.prepareAsync(); main.postDelayed({ if (player === media && !playing) failed() }, 3000)
                } catch (_: Exception) { failed() }
            }
        }
    }
    private fun releasePlayer() { playing = false; val previous = player; player = null; previous?.release(); audio?.delete(); audio = null }
    override fun stop() { generation++; onSystemReady = null; main.removeCallbacksAndMessages(null); job?.cancel(); job = null; releasePlayer(); system.stop() }
    override fun close() { closed = true; stop(); worker.shutdownNow(); system.close() }
}
