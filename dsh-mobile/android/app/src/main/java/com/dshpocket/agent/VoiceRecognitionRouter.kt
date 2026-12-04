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
import kotlin.math.sqrt

/** One 16 kHz mono capture owner for pack and cloud turns. Stop finalizes, close discards. */
internal class PcmVoiceTurn {
    @Volatile var stopping = false
    @Volatile var closed = false
    fun record(level: (Float) -> Unit): ByteArray {
        val min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(min > 0)
        val recorder = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT, maxOf(4096, min))
        val audio = ByteArrayOutputStream(); val frame = ShortArray(320); val pre = ArrayDeque<ByteArray>()
        var speech = false; var quiet = 0; var frames = 0
        try {
            recorder.startRecording(); check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            while (!closed && !stopping && frames < 1500) {
                val n = recorder.read(frame, 0, frame.size); check(n > 0); frames++
                var sum = 0.0; val bytes = ByteArray(n * 2)
                for (i in 0 until n) { val v = frame[i].toInt(); sum += v.toDouble() * v; bytes[i*2] = v.toByte(); bytes[i*2+1] = (v shr 8).toByte() }
                val rms = sqrt(sum/n) / 32768; if (frames % 4 == 0) level((rms * 7).toFloat().coerceIn(0f, 1f))
                if (rms > 0.012) { speech = true; quiet = 0 } else quiet++
                if (speech) { while (pre.isNotEmpty()) audio.write(pre.removeFirst()); audio.write(bytes) }
                else { pre.addLast(bytes); if (pre.size > 12) pre.removeFirst() }
                if (speech && quiet >= 32 || !speech && frames >= 360) break
            }
        } finally { runCatching { recorder.stop() }; recorder.release() }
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
    private fun selection() = profiles.active()?.takeIf { it.profile.transcription.isNotEmpty() || it.profile.mode == "realtime" }
    private fun route() = VoiceAsrPolicy.resolve(profiles.policy, system.available() && (SystemClock.elapsedRealtime() >= systemRetry || !packs.available()),
        packs.available(), SystemClock.elapsedRealtime() >= cloudRetry && selection() != null)
    fun available() = route() != VoiceAsrRoute.INSTALL
    fun listen(level: (Float) -> Unit, transcript: (String, Boolean) -> Unit, error: (Int) -> Unit, recorded: ByteArray? = null) {
        close(); val id = serial
        val source = route()
        if (source == VoiceAsrRoute.INSTALL) { error(NEEDS_PACK); return }
        if (source == VoiceAsrRoute.SYSTEM) {
            fun failed(code: Int) {
                if (id != serial) return
                if (packs.available() && code !in setOf(SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS)) {
                    systemRetry = SystemClock.elapsedRealtime() + 60000; listen(level, transcript, error)
                } else error(code)
            }
            try { system.listen(level, transcript, ::failed) } catch (_: Exception) { failed(SpeechRecognizer.ERROR_CLIENT) }; return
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
    fun stop() { current?.let { it.stopping = true } ?: system.stop() }
    fun close() { serial++; current?.closed = true; current = null; request?.cancel(); request = null; system.close() }
    companion object { const val NEEDS_PACK = -25; const val INSTALL_MESSAGE = "请在语音与音色中安装离线语音包。" }
}
