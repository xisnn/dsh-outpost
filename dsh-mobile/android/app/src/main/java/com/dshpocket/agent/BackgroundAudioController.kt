package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.AudioMuteLedger
import java.io.File

object BackgroundAudioController {
    private var ledger: AudioMuteLedger? = null
    @Volatile var trackingMutedApps = false
        private set
    @Synchronized private fun ledger(context: Context): AudioMuteLedger {
        return ledger ?: run {
            val file = android.util.AtomicFile(File(context.filesDir, "r18-audio-mute-ledger.txt"))
            AudioMuteLedger({
                try { file.openRead().bufferedReader().use { it.readText() } }
                catch (_: java.io.FileNotFoundException) { "" }
            }, { text ->
                val stream = file.startWrite()
                try {
                    stream.write(text.toByteArray(Charsets.UTF_8))
                    file.finishWrite(stream)
                } catch (failure: Throwable) {
                    file.failWrite(stream)
                    throw failure
                }
            }).also { ledger = it; trackingMutedApps = it.snapshot().isNotEmpty() }
        }
    }
    @Synchronized fun restoreAll(context: Context): Boolean {
        val remote = BackgroundDisplayController.get(context)
        return try {
            val records = ledger(context)
            records.restoreAll { pkg, mode -> remote.setAudioMode(pkg, mode) }.also {
                trackingMutedApps = records.snapshot().isNotEmpty()
            }
        } catch (error: Exception) {
            android.util.Log.w("RureaAudio", "Could not load original audio modes", error)
            false
        }
    }
    @Synchronized fun hasPending(context: Context): Boolean = ledger(context).snapshot().isNotEmpty()
    @Synchronized fun isMuted(context: Context, packageName: String): Boolean = packageName in ledger(context).snapshot()
    @Synchronized fun status(context: Context): String = ledger(context).snapshot().toString()
    @Synchronized fun restore(context: Context, packageName: String): Boolean {
        val records = ledger(context)
        return records.restore(packageName) { pkg, mode -> BackgroundDisplayController.get(context).setAudioMode(pkg, mode) }.also {
            trackingMutedApps = records.snapshot().isNotEmpty()
        }
    }
    @Synchronized fun restoreVisible(context: Context) {
        val records = ledger(context)
        val visible = OutpostAccessibilityService.instance?.visibleMainAppPackages()
        val remote = BackgroundDisplayController.get(context)
        records.restoreVisible(visible) { pkg, mode -> remote.setAudioMode(pkg, mode) }
        trackingMutedApps = records.snapshot().isNotEmpty()
    }

    @Synchronized fun mute(context: Context, packageName: String, mainForeground: String?): String {
        if (!AgentSettingsStore(context).backgroundAutoMuteEnabled()) return "DISABLED"
        if (mainForeground == null || packageName == context.packageName || packageName.startsWith("com.android.")) return "SKIPPED"
        if (packageName in PhoneBridge.collectionInfrastructurePackages(context)) return "SKIPPED"
        if (packageName == mainForeground) {
            restore(context, packageName)
            return "SKIPPED"
        }
        val remote = BackgroundDisplayController.get(context)
        val output = remote.audioMode(packageName) ?: return "UNAVAILABLE"
        if (output.startsWith("FAILED") || output == "REJECTED") return "UNAVAILABLE"
        val mode = AudioMuteLedger.parseSetMode(output) ?: return "UNAVAILABLE"
        val visible = OutpostAccessibilityService.instance?.visibleMainAppPackages()
        if (visible == null) {
            if (com.dshpocket.BuildConfig.DEBUG) android.util.Log.d("RureaAudio", "Main window visibility unavailable")
            return "SKIPPED"
        }
        if (packageName in visible) {
            restore(context, packageName)
            return "SKIPPED"
        }
        if (packageName !in ledger(context).snapshot() && !ledger(context).beforeMute(packageName, mode)) return "UNAVAILABLE"
        trackingMutedApps = true
        return if (remote.setAudioMode(packageName, "ignore")) "OK" else "FAILED"
    }
}
