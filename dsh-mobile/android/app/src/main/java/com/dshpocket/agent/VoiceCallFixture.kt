package com.dshpocket.agent

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.dshpocket.BuildConfig
import java.io.File
import org.json.JSONObject
import android.os.SystemClock

/** Isolated emulator input. Both switches are private files in the acceptance package. */
internal class VoiceCallFixture private constructor(private val dir: File) {
    companion object {
        fun open(context: Context): VoiceCallFixture? {
            if (!BuildConfig.DEBUG || !BuildConfig.BUNDLED_TEST_ENTRY || context.packageName !in setOf("com.dshoutpost.p1.r2310", "com.dshoutpost.p1.r254", "com.dshoutpost.p1.r273") ||
                Build.HARDWARE !in setOf("ranchu", "goldfish")) return null
            val dir = File(context.filesDir, "voice-call-test")
            return if (dir.isDirectory) VoiceCallFixture(dir) else null
        }
    }
    val fakeVoice get() = File(dir, "timed-voice").isFile
    val holdsRecognizer get() = !File(dir, "live-local-asr").isFile
    private val captureFile = File(dir, "next-24k.pcm")
    private var injection = byteArrayOf()
    private var cursor = 0
    private var awaitingSound = false
    private var lastRoute = ""
    fun route(source: String) {
        if (source != lastRoute) { trace("local.asr", source); lastRoute = source }
    }
    fun replaceCapture(frame: ByteArray) {
        if (cursor >= injection.size && captureFile.isFile && captureFile.length() in 960..2_000_000) {
            injection = captureFile.readBytes(); cursor = 0; awaitingSound = true; check(captureFile.delete())
            trace("capture.inject", "bytes=" + injection.size)
        }
        frame.fill(0)
        val length = minOf(injection.size - cursor, frame.size)
        injection.copyInto(frame, 0, cursor, cursor + length); cursor += length
        if (awaitingSound && frame.any { it != 0.toByte() }) { awaitingSound = false; trace("capture.onset", "PCM16") }
    }
    @Synchronized fun trace(event: String, detail: String) {
        File(dir, "events.jsonl").appendText(JSONObject().put("ms", SystemClock.elapsedRealtime()).put("event", event)
            .put("detail", detail).toString() + "\n")
    }
    fun takePcm(): ByteArray? {
        val file = File(dir, "next.pcm")
        if (!file.isFile || file.length() !in 640..960000) return null
        return file.readBytes().takeIf { file.delete() }
    }
    fun takeInput(): Pair<String,String>? {
        val input = File(dir, "input")
        if (!input.isFile || input.length() !in 1..8192) return null
        val lines = input.readText().lines()
        if (!input.delete()) return null
        return lines.first() to lines.drop(1).joinToString("\n").trim()
    }
    fun voice(): CallVoice = object : CallVoice {
        private val handler = Handler(Looper.getMainLooper())
        override fun speak(text: String, done: (Boolean) -> Unit) { handler.postDelayed({ done(true) }, 6500) }
        override fun stop() { handler.removeCallbacksAndMessages(null) }
        override fun close() = stop()
    }
}
