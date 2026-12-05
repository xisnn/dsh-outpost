package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

internal class CallRecognizer(private val context: Context) {
    private var recognizer: SpeechRecognizer? = null
    private var source: Array<ParcelFileDescriptor>? = null
    private fun provider(): android.content.ComponentName? {
        val configured = android.provider.Settings.Secure.getString(context.contentResolver, "voice_recognition_service")
        val preferred = configured?.let(android.content.ComponentName::unflattenFromString)
        val services = context.packageManager.queryIntentServices(Intent(android.speech.RecognitionService.SERVICE_INTERFACE), 0)
            .mapNotNull { it.serviceInfo }.filter { it.exported && it.packageName != context.packageName }
        return services.firstOrNull { it.packageName == preferred?.packageName && it.name == preferred.className }
            ?.let { android.content.ComponentName(it.packageName, it.name) } ?: services.firstOrNull { it.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_SYSTEM != 0 }
            ?.let { android.content.ComponentName(it.packageName, it.name) }
    }
    fun available() = onDevice() || provider() != null
    private fun onDevice() = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
    fun listen(level: (Float) -> Unit, transcript: (String, Boolean) -> Unit, error: (Int) -> Unit, pcm: ByteArray? = null) {
        close()
        val current = if (Build.VERSION.SDK_INT >= 31 && onDevice()) SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            else SpeechRecognizer.createSpeechRecognizer(context, requireNotNull(provider()))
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
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            if (pcm != null && Build.VERSION.SDK_INT >= 33) {
                val pipe = ParcelFileDescriptor.createPipe(); source = pipe
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16000)
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, android.media.AudioFormat.ENCODING_PCM_16BIT)
                Thread({ runCatching { ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { it.write(pcm) } } }, "call-asr-replay").start()
            }
        })
    }
    fun stop() { recognizer?.stopListening() }
    fun close() {
        source?.forEach { runCatching { it.close() } }; source = null
        val old = recognizer ?: return
        recognizer = null
        runCatching { old.cancel() }
        runCatching { old.destroy() }
    }
}
