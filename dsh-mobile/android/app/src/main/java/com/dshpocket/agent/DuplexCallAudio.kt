package com.dshpocket.agent

import android.media.*
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import com.dshpocket.agent.core.PcmVoiceDetector
import com.dshpocket.agent.core.PlaybackEchoReference
import kotlin.math.sqrt

/** One communication input, one streaming output. Nonblocking native I/O makes flush and release synchronous. */
internal class DuplexCallAudio(
    private val fixture: VoiceCallFixture?,
    private val onSpeech: (PcmVoiceDetector.Frame) -> Unit,
    private val onFailure: () -> Unit,
) : AutoCloseable {
    companion object { const val RATE = 24000 }
    private val main = Handler(Looper.getMainLooper())
    private val vad = PcmVoiceDetector(RATE)
    private val reference = PlaybackEchoReference()
    private val output = ArrayDeque<ByteArray>()
    private var record: AudioRecord? = null
    private var track: AudioTrack? = null
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null
    private var muted = false
    private var epoch = 0L
    private var closed = false
    private var frame = ByteArray(vad.frameBytes)
    private var filled = 0
    private var offset = 0
    private var queued = 0
    private var written = 0L
    private var headAtStart = 0L
    private var lastWrite = -1000L
    private var drained: (() -> Unit)? = null
    @Volatile var inputLevel = 0f; private set
    @Volatile var outputLevel = 0f; private set

    @Synchronized fun open(startMuted: Boolean) {
        try {
            val encoding = AudioFormat.ENCODING_PCM_16BIT
            val inMin = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, encoding)
            val outMin = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, encoding)
            check(inMin > 0 && outMin > 0)
            val source = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO,
                encoding, maxOf(inMin, vad.frameBytes * 3))
            record = source; check(source.state == AudioRecord.STATE_INITIALIZED)
            val session = source.audioSessionId
            if (AcousticEchoCanceler.isAvailable()) aec = runCatching { AcousticEchoCanceler.create(session) }.getOrNull()
            if (NoiseSuppressor.isAvailable()) ns = runCatching { NoiseSuppressor.create(session) }.getOrNull()
            val hardware = enable(aec); val noise = enable(ns)
            val builder = AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()).setAudioFormat(AudioFormat.Builder().setEncoding(encoding)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setSampleRate(RATE).build())
                .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(maxOf(outMin, vad.frameBytes * 3))
            if (Build.VERSION.SDK_INT >= 26) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
            track = builder.build(); check(track!!.state == AudioTrack.STATE_INITIALIZED)
            muted = startMuted
            if (!muted) startMic(source)
            fixture?.trace("audio.open", "session=" + session + " aec=" + hardware + " ns=" + noise)
            Thread(::pump, "call-duplex-pcm").start()
        } catch (e: Exception) { close(); throw e }
    }
    private fun enable(effect: AudioEffect?) = effect != null && runCatching {
        effect.setEnabled(true) == AudioEffect.SUCCESS && effect.enabled
    }.getOrDefault(false)
    private fun startMic(source: AudioRecord) { source.startRecording(); check(source.recordingState == AudioRecord.RECORDSTATE_RECORDING) }

    @Synchronized fun mute(value: Boolean) {
        if (closed || muted == value) return
        muted = value; epoch++; filled = 0; vad.reset(); inputLevel = 0f
        record?.let { if (value) it.stop() else startMic(it) }
    }
    @Synchronized fun enqueue(bytes: ByteArray) {
        require(bytes.isNotEmpty() && bytes.size % 2 == 0 && queued + bytes.size <= RATE * 2 * 45)
        val sink = checkNotNull(track)
        if (sink.playState != AudioTrack.PLAYSTATE_PLAYING) {
            headAtStart = sink.playbackHeadPosition.toLong() and 0xffffffffL
            written = 0; sink.play()
        }
        output.addLast(bytes); queued += bytes.size
    }
    @Synchronized fun drain(done: () -> Unit) { drained = done }
    @Synchronized fun flush() {
        val discarded = queued
        drained = null; output.clear(); queued = 0; offset = 0; outputLevel = 0f
        track?.let { if (it.playState == AudioTrack.PLAYSTATE_PLAYING) { it.pause(); it.flush() } }
        fixture?.trace("audio.flush", "queuedBytes=" + discarded + " writtenFrames=" + written)
        written = 0
    }
    private fun write(sink: AudioTrack) {
        val chunk = output.firstOrNull()
        if (chunk != null) {
            val n = sink.write(chunk, offset, minOf(vad.frameBytes, chunk.size - offset), AudioTrack.WRITE_NON_BLOCKING)
            check(n >= 0 && n % 2 == 0)
            if (n == 0) return
            var power = 0.0
            for (i in offset until offset + n step 2) {
                val value = (chunk[i + 1].toInt() shl 8) or (chunk[i].toInt() and 255)
                power += value.toDouble() * value
            }
            outputLevel += ((sqrt(power / (n / 2)) / 4096).coerceIn(0.0, 1.0).toFloat() - outputLevel) * 0.5f
            reference.played(chunk, offset, n)
            if (written == 0L) fixture?.trace("audio.firstWrite", "bytes=" + n)
            offset += n; written += n / 2; queued -= n; lastWrite = SystemClock.elapsedRealtime()
            if (offset == chunk.size) { output.removeFirst(); offset = 0 }
        } else if (drained != null) {
            val played = (sink.playbackHeadPosition.toLong() - headAtStart) and 0xffffffffL
            if (played >= written) {
                val done = drained; drained = null; outputLevel = 0f
                fixture?.trace("audio.drained", "writtenFrames=" + written + " played=" + played)
                sink.pause(); sink.flush()
                main.post { done?.invoke() }
            }
        }
    }
    private fun read(source: AudioRecord) {
        val n = source.read(frame, filled, frame.size - filled, AudioRecord.READ_NON_BLOCKING)
        check(n >= 0); filled += n
        if (filled != frame.size) return
        val pcm = frame; filled = 0; frame = ByteArray(vad.frameBytes)
        fixture?.replaceCapture(pcm)
        val recentPlayback = SystemClock.elapsedRealtime() - lastWrite < 360
        val detected = vad.push(pcm, recentPlayback && reference.matches(pcm))
        inputLevel = detected.level
        if (detected.audio.isNotEmpty()) {
            val owner = epoch
            main.post { if (synchronized(this) { !closed && owner == epoch }) onSpeech(detected) }
        }
    }
    private fun pump() {
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            while (true) {
                synchronized(this) {
                    if (closed) return
                    write(checkNotNull(track))
                    if (!muted) read(checkNotNull(record))
                }
                Thread.sleep(5)
            }
        } catch (_: Exception) { main.post { if (!closed) onFailure() } }
    }
    @Synchronized override fun close() {
        if (closed) return
        closed = true; epoch++
        try { runCatching { flush() }; runCatching { record?.stop() }; runCatching { track?.stop() } }
        finally {
            runCatching { aec?.release() }; aec = null
            runCatching { ns?.release() }; ns = null
            runCatching { record?.release() }; record = null
            runCatching { track?.release() }; track = null
            main.removeCallbacksAndMessages(null); inputLevel = 0f
            fixture?.trace("audio.close", "record=0 track=0 effects=0")
        }
    }
}
