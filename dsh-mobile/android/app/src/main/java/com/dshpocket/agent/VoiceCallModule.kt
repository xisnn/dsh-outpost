package com.dshpocket.agent

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule

class VoiceCallModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react), LifecycleEventListener {
    override fun getName() = "RureaVoiceCall"
    private val main = Handler(Looper.getMainLooper())
    private var meterOwner = -1L
    private val meter = object : Runnable {
        override fun run() {
            val call = VoiceCallController.get(react)
            if (!call.active || meterOwner != call.id || !react.hasActiveReactInstance()) return
            val sample = Arguments.createMap().apply { putDouble("id", call.id.toDouble()); putDouble("level", call.meter.toDouble()) }
            react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("RureaCallLevel", sample)
            main.postDelayed(this, 80)
        }
    }
    init { react.addLifecycleEventListener(this) }
    @ReactMethod fun meter(owner: Double, enabled: Boolean) { main.post {
        if (enabled || meterOwner == owner.toLong()) {
            main.removeCallbacks(meter); meterOwner = if (enabled) owner.toLong() else -1
            if (enabled) main.post(meter)
        }
    } }
    override fun onHostResume() = Unit
    override fun onHostPause() { main.removeCallbacks(meter); VoiceCallController.get(react).finish() }
    override fun onHostDestroy() = onHostPause()
    override fun invalidate() { react.removeLifecycleEventListener(this); main.post { onHostPause() }; super.invalidate() }
    @ReactMethod fun command(action: String, owner: Double, promise: Promise) { main.post {
        try {
            val call = VoiceCallController.get(react)
            if (action == "start") call.start()
            else if (owner.toLong() == call.id) when (action) {
                "interrupt" -> call.interrupt()
                "mute" -> call.mute()
                "speaker" -> call.speaker()
                "end" -> call.finish()
            }
            promise.resolve(call.snapshot())
        } catch (failure: Exception) { promise.reject("VOICE_CALL", failure) }
    } }
}
