package com.dshpocket.agent

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.dshpocket.agent.core.VoiceCallAudioRoute
import com.dshpocket.agent.core.VoiceCallAudioRoute.Device
import java.util.Locale

/** One utterance at a time. The controller owns segmentation and cancellation. */
internal interface CallVoice {
    val playbackLevel: Float get() = 0f
    fun speak(text: String, done: (Boolean) -> Unit)
    fun stop()
    fun close()
}

internal class SystemCallVoice(context: Context, ready: (String?) -> Unit) : CallVoice {
    private val main = Handler(Looper.getMainLooper())
    private var closed = false
    private var sequence = 0L
    private val envelope = SpeechEnvelope()
    override val playbackLevel get() = envelope.current()
    private var completion: ((Boolean) -> Unit)? = null
    private val engine: TextToSpeech = TextToSpeech(context) { status -> main.post { initialize(status, ready) } }

    private fun initialize(status: Int, ready: (String?) -> Unit) {
        if (closed) return
        if (status != TextToSpeech.SUCCESS || engine.setLanguage(Locale.getDefault()) < TextToSpeech.LANG_AVAILABLE) {
            ready("系统朗读服务或当前语言的语音包不可用。请安装语音包后重试。")
            return
        }
        engine.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = envelope.started(id)
            override fun onBeginSynthesis(id: String, rate: Int, format: Int, channels: Int) = envelope.format(id, rate, format, channels)
            override fun onAudioAvailable(id: String, audio: ByteArray) = envelope.append(id, audio)
            override fun onDone(id: String) = finish(id, true)
            @Deprecated("Platform callback") override fun onError(id: String) = finish(id, false)
        })
        ready(null)
    }
    private fun finish(id: String, success: Boolean) { main.post {
        if (id == sequence.toString()) completion?.also { completion = null }?.invoke(success)
    } }
    override fun speak(text: String, done: (Boolean) -> Unit) {
        completion = done
        val id = (++sequence).toString()
        envelope.reset(id)
        if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) finish(id, false)
    }
    override fun stop() { sequence++; completion = null; envelope.reset(""); engine.stop() }
    override fun close() { closed = true; try { stop() } finally { engine.shutdown() } }
}

/** Synthesis can run ahead of playback. Keep one RMS value per 50 ms, then sample at playback time. */
private class SpeechEnvelope {
    private var utterance = ""
    private var startedAt = -1L
    private var format = 0
    private var window = 0
    private var sum = 0.0
    private var count = 0
    private val levels = ArrayList<Float>()

    @Synchronized fun reset(id: String) {
        utterance = id; startedAt = -1L; window = 0; levels.clear(); sum = 0.0; count = 0
    }
    @Synchronized fun started(id: String) { if (id == utterance) startedAt = SystemClock.elapsedRealtime() }
    @Synchronized fun format(id: String, rate: Int, encoding: Int, channels: Int) {
        if (id != utterance) return
        window = rate * channels / 20; format = encoding
    }
    @Synchronized fun append(id: String, audio: ByteArray) {
        if (id != utterance || window <= 0) return
        val buffer = java.nio.ByteBuffer.wrap(audio).order(java.nio.ByteOrder.nativeOrder())
        val bytes = when (format) {
            AudioFormat.ENCODING_PCM_8BIT -> 1
            AudioFormat.ENCODING_PCM_16BIT -> 2
            AudioFormat.ENCODING_PCM_FLOAT -> 4
            else -> return
        }
        while (buffer.remaining() >= bytes) {
            val sample = when (bytes) {
                1 -> ((buffer.get().toInt() and 255) - 128) / 128.0
                2 -> buffer.short / 32768.0
                else -> buffer.float.toDouble()
            }
            sum += sample * sample
            if (++count >= window) {
                levels.add((kotlin.math.sqrt(sum / count) * 4).coerceIn(0.0, 1.0).toFloat())
                sum = 0.0; count = 0
            }
        }
    }
    @Synchronized fun current(): Float {
        if (startedAt < 0) return 0f
        return levels.getOrNull(((SystemClock.elapsedRealtime() - startedAt) / 50).toInt()) ?: 0f
    }
}

@Suppress("DEPRECATION")
internal class CallAudioRoute(context: Context, private val interrupted: () -> Unit) {
    private val manager = context.getSystemService(AudioManager::class.java)
    private val modern = Build.VERSION.SDK_INT >= 31
    private val saved = VoiceCallAudioRoute.Saved(manager.mode, if (modern) manager.communicationDevice else null, manager.isSpeakerphoneOn)
    private val previousSco = !modern && manager.isBluetoothScoOn
    private var acquiredSco = false
    private var requestSpeaker = true
    private var opened = false
    private var registered = false
    private var hasFocus = false
    private val main = Handler(Looper.getMainLooper())
    private val focusChange = AudioManager.OnAudioFocusChangeListener { change ->
        if (opened && change < 0) interrupted()
    }
    private val focus = if (Build.VERSION.SDK_INT >= 26) AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener(focusChange, main).build() else null
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) { if (opened) guardedRoute() }
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) { if (opened) guardedRoute() }
    }
    fun open() {
        val result = if (Build.VERSION.SDK_INT >= 26) manager.requestAudioFocus(requireNotNull(focus))
            else manager.requestAudioFocus(focusChange, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        check(result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "系统音频正由其他通话使用" }
        hasFocus = true
        opened = true
        manager.mode = AudioManager.MODE_IN_COMMUNICATION
        manager.registerAudioDeviceCallback(devices, main)
        registered = true
        applyRoute()
    }
    fun speaker(enabled: Boolean) { requestSpeaker = enabled; guardedRoute() }
    private fun guardedRoute() { try { applyRoute() } catch (_: RuntimeException) { interrupted() } }
    private fun applyRoute() {
        if (Build.VERSION.SDK_INT >= 31) {
            val options = manager.availableCommunicationDevices.mapNotNull { info ->
                val kind = when (info.type) {
                    AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID -> Device.Bluetooth
                    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> Device.Speaker
                    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> Device.Earpiece
                    else -> return@mapNotNull null
                }
                kind to info
            }.toMap()
            options[VoiceCallAudioRoute.select(requestSpeaker, options.keys)]?.let(manager::setCommunicationDevice)
        } else {
            val bluetooth = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
            if (bluetooth && !previousSco && !acquiredSco) {
                manager.startBluetoothSco(); manager.isBluetoothScoOn = true; acquiredSco = true
            } else if (!bluetooth && acquiredSco) releaseSco()
            if (!bluetooth) manager.isSpeakerphoneOn = requestSpeaker
        }
    }
    private fun releaseSco() {
        manager.stopBluetoothSco(); manager.isBluetoothScoOn = previousSco; acquiredSco = false
    }
    fun close() {
        if (!opened) return
        opened = false
        if (registered) runCatching { manager.unregisterAudioDeviceCallback(devices) }
        registered = false
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                val previous = saved.device
                if (previous == null || !manager.setCommunicationDevice(previous)) manager.clearCommunicationDevice()
            } else {
                if (acquiredSco) releaseSco()
                manager.isSpeakerphoneOn = saved.speaker
            }
        } finally {
            try { manager.mode = saved.mode } finally {
                if (hasFocus) {
                    hasFocus = false
                    if (Build.VERSION.SDK_INT >= 26) manager.abandonAudioFocusRequest(requireNotNull(focus))
                    else manager.abandonAudioFocus(focusChange)
                }
            }
        }
    }
}
