package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

internal class CallRecognizer(private val context: Context) {
    private var recognizer: SpeechRecognizer? = null
    fun available() = onDevice() || SpeechRecognizer.isRecognitionAvailable(context)
    private fun onDevice() = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
    fun listen(level: (Float) -> Unit, transcript: (String, Boolean) -> Unit, error: (Int) -> Unit) {
        close()
        val current = if (Build.VERSION.SDK_INT >= 31 && onDevice()) SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            else SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = current
        current.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onEndOfSpeech() = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
            override fun onRmsChanged(rmsdB: Float) { if (recognizer === current) level(((rmsdB + 2) / 14).coerceIn(0f, 1f)) }
            override fun onError(code: Int) { if (recognizer === current) error(code) }
            override fun onPartialResults(results: Bundle?) = deliver(results, false)
            override fun onResults(results: Bundle?) = deliver(results, true)
            private fun deliver(results: Bundle?, final: Boolean) {
                if (recognizer === current) transcript(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty(), final)
            }
        })
        current.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        })
    }
    fun close() {
        val old = recognizer ?: return
        recognizer = null
        runCatching { old.cancel() }
        runCatching { old.destroy() }
    }
}
