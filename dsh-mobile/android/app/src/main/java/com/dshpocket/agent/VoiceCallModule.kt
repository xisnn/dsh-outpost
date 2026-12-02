package com.dshpocket.agent

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.*

class VoiceCallModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    override fun getName() = "RureaVoiceCall"
    private val main = Handler(Looper.getMainLooper())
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
