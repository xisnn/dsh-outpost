package com.dshpocket.agent

import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.SpeechRecognizer
import com.dshpocket.agent.core.*
import java.io.ByteArrayOutputStream

/** One 16 kHz mono capture owner for pack and cloud turns. Stop finalizes, close discards. */
internal class PcmVoiceTurn {
    @Volatile var stopping = false
        private set
    @Volatile var closed = false
        private set
    private var activeRecorder: AudioRecord? = null

    @Synchronized fun stop(discard: Boolean = false) {
        stopping = true
        if (discard) closed = true
        activeRecorder?.let { runCatching { it.stop() } }
        activeRecorder = null
    }
    fun record(level: (Float) -> Unit): ByteArray {
        val recorder = synchronized(this) {
            if (stopping) return byteArrayOf()
            val min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            check(min > 0)
            val input = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(4096, min))
            try {
                input.startRecording()
                check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                activeRecorder = input
                input
            } catch (error: Exception) {
                input.release()
                throw error
            }
        }
        val audio = ByteArrayOutputStream(); val vad = PcmVoiceDetector(16000)
        var frames = 0
        try {
            while (!closed && !stopping && frames < 1500) {
                val bytes = ByteArray(vad.frameBytes)
                var at = 0
                while (at < bytes.size && !closed && !stopping) {
                    val n = recorder.read(bytes, at, bytes.size - at)
                    if (stopping) break
                    check(n > 0); at += n
                }
                if (at < bytes.size) break
                val result = vad.push(bytes); frames++
                if (frames % 4 == 0) level(result.level)
                result.audio.forEach(audio::write)
                if (result.ended || audio.size() == 0 && frames >= 360) break
            }
        } finally {
            synchronized(this) {
                if (activeRecorder === recorder) {
                    activeRecorder = null
                    runCatching { recorder.stop() }
                }
                recorder.release()
            }
        }
        return if (closed) byteArrayOf() else audio.toByteArray()
    }
}

internal class VoiceRecognitionRouter(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val system = CallRecognizer(context)
    private val packs = SpeechPacks.get(context)
    private val profiles = VoiceProfileStore(context)
    private var current: PcmVoiceTurn? = null
    private var serial = 0L
    @Volatile private var request: CloudSpeech? = null
    private var cloudRetry = 0L
    private var systemRetry = 0L
    var notice: (String) -> Unit = {}
    var localOnly = false
    var lastRoute = VoiceAsrRoute.INSTALL; private set
    private fun selection() = if (localOnly) null else profiles.active()?.takeIf { it.profile.transcription.isNotEmpty() || it.profile.mode == "realtime" }
    private fun route() = VoiceAsrPolicy.resolve(profiles.policy, system.available() && (SystemClock.elapsedRealtime() >= systemRetry || !packs.available()),
        packs.available(), SystemClock.elapsedRealtime() >= cloudRetry && selection() != null)
    fun available() = route() != VoiceAsrRoute.INSTALL
    fun listen(level: (Float) -> Unit, transcript: (String, Boolean) -> Unit, error: (Int) -> Unit, recorded: ByteArray? = null) {
        close(); val id = serial
        val source = if (localOnly && recorded != null && packs.available()) VoiceAsrRoute.OFFLINE else route()
        lastRoute = source
        if (source == VoiceAsrRoute.INSTALL) { error(NEEDS_PACK); return }
        if (source == VoiceAsrRoute.SYSTEM) {
            fun failed(code: Int) {
                if (id != serial) return
                val hasFallback = packs.available() || (SystemClock.elapsedRealtime() >= cloudRetry && selection() != null)
                val nonSpeechError = code !in setOf(
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                    SpeechRecognizer.ERROR_NO_MATCH,
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS,
                )
                if (hasFallback && nonSpeechError) {
                    systemRetry = SystemClock.elapsedRealtime() + 60000
                    listen(level, transcript, error)
                } else if (!hasFallback && code in setOf(
                        SpeechRecognizer.ERROR_CLIENT,
                        SpeechRecognizer.ERROR_NETWORK,
                        SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
                        SpeechRecognizer.ERROR_SERVER,
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
                    )
                ) {
                    // 国产 ROM 缺少可用系统语音识别服务且未装离线语音包时，引导安装离线语音包而非死胡同报错
                    error(NEEDS_PACK)
                } else error(code)
            }
            try { system.listen(level, transcript, ::failed, recorded) } catch (_: Exception) { failed(SpeechRecognizer.ERROR_CLIENT) }; return
        }
        val turn = PcmVoiceTurn(); current = turn
        val cloud = if (source == VoiceAsrRoute.CLOUD) selection()?.let(::CloudSpeech) else null; request = cloud
        if (cloud == null) notice("正在使用离线语音包")
        Thread({
            try {
                val pcm = recorded ?: turn.record { value -> main.post { if (serial == id) level(value) } }
                if (turn.closed) return@Thread
                val result = when {
                    pcm.isEmpty() -> ""
                    cloud == null -> packs.decode(pcm)
                    else -> try { cloud.transcribe(pcm) } catch (e: Exception) {
                        if (turn.closed) return@Thread
                        main.post { if (serial == id) { cloudRetry = SystemClock.elapsedRealtime() + 30000; notice("云端转写暂不可用，已切换本机识别") } }
                        if (packs.available()) packs.decode(pcm) else throw e
                    }
                }
                main.post { if (serial == id) { if (result.isBlank()) error(SpeechRecognizer.ERROR_NO_MATCH) else transcript(result, true) } }
            } catch (_: Exception) { main.post { if (serial == id) {
                when {
                    cloud != null && cloudRetry > SystemClock.elapsedRealtime() && system.available() && !turn.stopping -> listen(level, transcript, error)
                    cloud != null && !packs.available() && !system.available() -> error(NEEDS_PACK)
                    else -> error(SpeechRecognizer.ERROR_CLIENT)
                }
            } } }
        }, "voice-pcm").start()
    }
    fun stop() { current?.let { it.stop() } ?: system.stop() }
    fun close() { serial++; current?.stop(discard = true); current = null; request?.cancel(); request = null; system.close() }
    companion object { const val NEEDS_PACK = -25; const val INSTALL_MESSAGE = "请在语音与通话中安装离线语音包。" }
}
