package com.dshpocket.agent

import android.content.ComponentName
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** Delegate explicit speech requests to an installed system recognizer. */
class AssistantRecognitionService : RecognitionService() {
    private var active: SpeechRecognizer? = null

    override fun onStartListening(request: Intent, callback: Callback) {
        val provider = packageManager.queryIntentServices(Intent(SERVICE_INTERFACE), 0)
            .mapNotNull { it.serviceInfo }
            .firstOrNull { it.packageName != packageName && it.exported &&
                it.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0 }
        if (provider == null) { callback.error(SpeechRecognizer.ERROR_CLIENT); return }
        try {
            val recognizer = SpeechRecognizer.createSpeechRecognizer(this, ComponentName(provider.packageName, provider.name))
            active = recognizer
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) { callback.readyForSpeech(params ?: Bundle()) }
                override fun onBeginningOfSpeech() = callback.beginningOfSpeech()
                override fun onRmsChanged(rmsdB: Float) = callback.rmsChanged(rmsdB)
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = callback.endOfSpeech()
                override fun onError(error: Int) { release(); callback.error(error) }
                override fun onResults(results: Bundle?) { release(); callback.results(results ?: Bundle()) }
                override fun onPartialResults(results: Bundle?) { callback.partialResults(results ?: Bundle()) }
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            })
            recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                request.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE)?.let { putExtra(RecognizerIntent.EXTRA_LANGUAGE, it) }
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, request.getBooleanExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false))
            })
        } catch (_: Exception) { release(); callback.error(SpeechRecognizer.ERROR_CLIENT) }
    }

    override fun onStopListening(callback: Callback) { active?.stopListening() }
    override fun onCancel(callback: Callback) = release()
    override fun onDestroy() { release(); super.onDestroy() }
    private fun release() { active?.destroy(); active = null }
}
