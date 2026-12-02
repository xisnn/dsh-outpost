package com.dshpocket.agent

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.dshpocket.BuildConfig
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.Locale

/** One explicit microphone gesture, owned by the main looper. */
internal class VoiceRecognition(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var recognition: SpeechRecognizer? = null
    private var token: Any? = null
    private var result = ""
    private var finish: ((String) -> Unit)? = null
    private var deadline: Runnable? = null

    fun start(partial: (String) -> Unit, failed: (String) -> Unit) {
        cancel()
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            failed("需要麦克风权限。请在 Rurea 内授权后再按住说话。")
            return
        }
        val session = Any()
        token = session
        // The fixture is only readable by this isolated, debuggable emulator build.
        if (BuildConfig.DEBUG && BuildConfig.BUNDLED_TEST_ENTRY && context.packageName == "com.dshoutpost.p1.r21" &&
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
            val recognizer = when {
                Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context) ->
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                SpeechRecognizer.isRecognitionAvailable(context) -> SpeechRecognizer.createSpeechRecognizer(context)
                else -> {
                    cancel()
                    failed("设备未提供语音识别服务，可以继续键入消息。")
                    return
                }
            }
            recognition = recognizer
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
                override fun onPartialResults(results: Bundle?) {
                    if (token !== session) return
                    transcript(results)?.let { result = it; partial(it) }
                }
                override fun onResults(results: Bundle?) {
                    if (token !== session) return
                    transcript(results)?.let { result = it; partial(it) }
                    if (finish != null) complete() else releaseRecognizer()
                }
                override fun onError(error: Int) {
                    if (token !== session) return
                    if (result.isNotBlank()) {
                        if (finish != null) complete() else releaseRecognizer()
                        return
                    }
                    cancel()
                    failed(when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "麦克风当前不可用，请回到 Rurea 后重试。"
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "没有听清，请再按住说一次。"
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "语音服务未安装当前语言，可以继续键入。"
                        else -> "语音识别暂不可用，可以继续键入。"
                    })
                }
            })
            recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            })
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
        if (token == null || recognition == null) {
            val value = result
            cancel()
            done(value)
            return
        }
        finish = done
        deadline?.let(main::removeCallbacks)
        deadline = Runnable { complete() }.also { main.postDelayed(it, 1100) }
        runCatching { recognition?.stopListening() }.onFailure { complete() }
    }

    private fun transcript(bundle: Bundle?): String? = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
        ?.firstOrNull()?.trim()?.take(4000)?.takeIf { it.isNotEmpty() }

    private fun releaseRecognizer() {
        val active = recognition
        recognition = null
        runCatching { active?.destroy() }
    }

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
        runCatching { recognition?.cancel() }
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
            voice.start({ emit(id, "partial", it) }, { emit(id, "error", it) })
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
