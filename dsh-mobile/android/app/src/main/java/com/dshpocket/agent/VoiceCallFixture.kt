package com.dshpocket.agent

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.dshpocket.BuildConfig
import java.io.File

/** Isolated emulator input. Both switches are private files in the acceptance package. */
internal class VoiceCallFixture private constructor(private val dir: File) {
    companion object {
        fun open(context: Context): VoiceCallFixture? {
            if (!BuildConfig.DEBUG || !BuildConfig.BUNDLED_TEST_ENTRY || context.packageName !in setOf("com.dshoutpost.p1.r2310", "com.dshoutpost.p1.r254") ||
                Build.HARDWARE !in setOf("ranchu", "goldfish")) return null
            val dir = File(context.filesDir, "voice-call-test")
            return if (dir.isDirectory) VoiceCallFixture(dir) else null
        }
    }
    val fakeVoice get() = File(dir, "timed-voice").isFile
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
