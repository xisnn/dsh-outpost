package com.dshpocket.agent

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.dshpocket.agent.core.VoiceCallAudioRoute
import com.dshpocket.agent.core.VoiceCallAudioRoute.Device
import java.util.Locale

/** One utterance at a time. The controller owns segmentation and cancellation. */
internal interface CallVoice {
    fun speak(text: String, done: (Boolean) -> Unit)
    fun stop()
    fun close()
}

internal class SystemCallVoice(context: Context, ready: (String?) -> Unit) : CallVoice {
    private val main = Handler(Looper.getMainLooper())
    private var sequence = 0L
    private var completion: ((Boolean) -> Unit)? = null
    private val engine: TextToSpeech = TextToSpeech(context) { status -> main.post { initialize(status, ready) } }

    private fun initialize(status: Int, ready: (String?) -> Unit) {
        if (status != TextToSpeech.SUCCESS || engine.setLanguage(Locale.getDefault()) < TextToSpeech.LANG_AVAILABLE) {
            ready("系统朗读服务或当前语言的语音包不可用。请安装语音包后重试。")
            return
        }
        engine.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = Unit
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
        if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) finish(id, false)
    }
    override fun stop() { sequence++; completion = null; engine.stop() }
    override fun close() { stop(); engine.shutdown() }
}

@Suppress("DEPRECATION")
internal class CallAudioRoute(context: Context) {
    private val manager = context.getSystemService(AudioManager::class.java)
    private val modern = Build.VERSION.SDK_INT >= 31
    private val saved = VoiceCallAudioRoute.Saved(manager.mode, if (modern) manager.communicationDevice else null, manager.isSpeakerphoneOn)
    private val previousSco = !modern && manager.isBluetoothScoOn
    private var acquiredSco = false
    private var requestSpeaker = true
    private var opened = false
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) { if (opened) applyRoute() }
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) { if (opened) applyRoute() }
    }
    fun open() {
        manager.mode = AudioManager.MODE_IN_COMMUNICATION
        manager.registerAudioDeviceCallback(devices, Handler(Looper.getMainLooper()))
        opened = true
        applyRoute()
    }
    fun speaker(enabled: Boolean) { requestSpeaker = enabled; applyRoute() }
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
        opened = false
        manager.unregisterAudioDeviceCallback(devices)
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                val previous = saved.device
                if (previous == null || !manager.setCommunicationDevice(previous)) manager.clearCommunicationDevice()
            } else {
                if (acquiredSco) releaseSco()
                manager.isSpeakerphoneOn = saved.speaker
            }
        } finally { manager.mode = saved.mode }
    }
}
