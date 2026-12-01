package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.AudioMuteLedger
import java.io.File

object BackgroundAudioController {
    private var ledger: AudioMuteLedger? = null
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
            }).also { ledger = it }
        }
    }
    @Synchronized fun restoreAll(context: Context): Boolean {
        val remote = BackgroundDisplayController.get(context)
        return ledger(context).restoreAll { pkg, mode -> remote.setAudioMode(pkg, mode) }
    }
    @Synchronized fun hasPending(context: Context): Boolean = ledger(context).snapshot().isNotEmpty()
    @Synchronized fun status(context: Context): String = ledger(context).snapshot().toString()
    @Synchronized fun restore(context: Context, packageName: String): Boolean {
        return ledger(context).restore(packageName) { pkg, mode -> BackgroundDisplayController.get(context).setAudioMode(pkg, mode) }
    }
    @Synchronized fun mute(context: Context, packageName: String, mainForeground: String?): String {
        if (!AgentSettingsStore(context).backgroundAutoMuteEnabled()) return "DISABLED"
        if (mainForeground == null || packageName == context.packageName || packageName == mainForeground || packageName.startsWith("com.android.")) return "SKIPPED"
        if (packageName in PhoneBridge.collectionInfrastructurePackages(context)) return "SKIPPED"
        val remote = BackgroundDisplayController.get(context)
        val output = remote.audioMode(packageName) ?: return "UNAVAILABLE"
        if (output.startsWith("FAILED") || output == "REJECTED") return "UNAVAILABLE"
        val mode = AudioMuteLedger.parseSetMode(output) ?: return "UNAVAILABLE"
        if (packageName !in ledger(context).snapshot() && !ledger(context).beforeMute(packageName, mode)) return "UNAVAILABLE"
        return if (remote.setAudioMode(packageName, "ignore")) "OK" else "FAILED"
    }
}
