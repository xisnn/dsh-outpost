package com.dshpocket.agent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import com.dshpocket.BuildConfig
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/** One explicit microphone gesture, owned by the main looper. */
internal class VoiceRecognition(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val router = VoiceRecognitionRouter(context)
    private var listening = false
    private var token: Any? = null
    private var result = ""
    private var finish: ((String) -> Unit)? = null
    private var deadline: Runnable? = null

    fun start(partial: (String) -> Unit, failed: (String) -> Unit, notice: (String) -> Unit = {}) {
        cancel()
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            failed("需要麦克风权限。请在 Rurea 内授权后再按住说话。")
            return
        }
        router.notice = notice
        val session = Any()
        token = session
        // The fixture is only readable by this isolated, debuggable emulator build.
        if (BuildConfig.DEBUG && BuildConfig.BUNDLED_TEST_ENTRY && context.packageName.startsWith("com.dshoutpost.p1.") &&
            (Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish")
        ) {
            val fixture = context.filesDir.resolve("r21-voice-fixture.txt")
            val text = runCatching { fixture.takeIf { it.length() in 1..2048 }?.readText()?.trim() }.getOrNull()
            if (!text.isNullOrEmpty()) {
                main.postDelayed({ if (token === session) { result = text; partial(text) } }, 260)
                return
            }
        }
        try {
            listening = true
            router.listen({}, { text, final ->
                if (token === session) {
                    if (text.isNotBlank()) { result = text.trim().take(4000); partial(result) }
                    if (final) { if (finish != null) complete() else releaseRecognizer() }
                }
            }, { code ->
                if (token === session) {
                    if (result.isNotBlank()) { if (finish != null) complete() else releaseRecognizer() }
                    else {
                        val message = when (code) {
                            VoiceRecognitionRouter.NEEDS_PACK -> VoiceRecognitionRouter.INSTALL_MESSAGE
                            SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_NO_MATCH -> "没有听清，请再按住说一次。"
                            else -> "语音识别暂不可用，请检查麦克风与语音设置。"
                        }
                        cancel(); failed(message)
                    }
                }
            })
            if (token !== session) return
            deadline = Runnable {
                if (token === session) {
                    cancel()
                    failed("这次语音已超时，请松开后重试。")
                }
            }.also { main.postDelayed(it, 45_000) }
        } catch (_: Exception) {
            cancel()
            failed("语音识别暂不可用，可以继续键入。")
        }
    }

    fun stop(done: (String) -> Unit) {
        if (token == null || !listening) {
            val value = result
            cancel()
            done(value)
            return
        }
        finish = done
        deadline?.let(main::removeCallbacks)
        deadline = Runnable { complete() }.also { main.postDelayed(it, 12000) }
        runCatching { router.stop() }.onFailure { complete() }
    }

    private fun releaseRecognizer() { listening = false; router.close() }

    private fun complete() {
        val callback = finish
        val value = result
        finish = null
        cancel()
        callback?.invoke(value)
    }

    fun cancel() {
        token = null
        deadline?.let(main::removeCallbacks)
        deadline = null
        releaseRecognizer()
        result = ""
        val callback = finish
        finish = null
        callback?.invoke("")
    }
}

class VoiceInputModule(private val react: ReactApplicationContext) :
    ReactContextBaseJavaModule(react), LifecycleEventListener {
    private val main = Handler(Looper.getMainLooper())
    private val voice = VoiceRecognition(react)
    private var currentId: String? = null

    init { react.addLifecycleEventListener(this) }
    override fun getName() = "RureaVoiceInput"

    private fun emit(id: String, type: String, value: String) {
        if (!react.hasActiveReactInstance()) return
        react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("rureaVoiceInput", Arguments.createMap().apply {
            putString("id", id)
            putString("type", type)
            putString("value", value)
        })
    }

    @ReactMethod fun start(id: String) {
        main.post {
            currentId = id
            voice.start({ emit(id, "partial", it) }, { emit(id, "error", it) }, { emit(id, "notice", it) })
        }
    }

    @ReactMethod fun stop(id: String, promise: Promise) {
        main.post {
            if (currentId != id) promise.resolve("") else voice.stop { promise.resolve(it) }
        }
    }

    @ReactMethod fun cancel(id: String) {
        main.post { if (currentId == id) reset() }
    }

    private fun reset() { currentId = null; voice.cancel() }
    override fun onHostResume() = Unit
    override fun onHostPause() = reset()
    override fun onHostDestroy() = reset()
    override fun invalidate() {
        react.removeLifecycleEventListener(this)
        main.post { reset() }
        super.invalidate()
    }
}
