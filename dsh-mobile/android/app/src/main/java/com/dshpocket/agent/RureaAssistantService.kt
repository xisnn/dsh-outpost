package com.dshpocket.agent

import android.app.Activity
import android.app.assist.AssistContent
import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import com.dshpocket.MainActivity
import java.util.concurrent.Executors

class RureaAssistantService : VoiceInteractionService() {
    override fun onReady() {
        super.onReady()
        setDisabledShowContext(VoiceInteractionSession.SHOW_WITH_SCREENSHOT)
    }
}

class RureaAssistantSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?) = RureaAssistantSession(this)
}

class RureaAssistantSession(context: Context) : VoiceInteractionSession(context) {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private var generation = 0
    private var waiting = false
    private val fallback = Runnable { deliver(null) }

    override fun onPrepareShow(args: Bundle?, showFlags: Int) {
        super.onPrepareShow(args, showFlags)
        if (Build.VERSION.SDK_INT >= 26) setUiEnabled(false)
    }

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        generation++
        waiting = true
        main.removeCallbacks(fallback)
        main.postDelayed(fallback, if (showFlags and SHOW_WITH_ASSIST != 0) 2500L else 0L)
    }

    @Deprecated("Used by the framework for the focused activity across supported Android releases")
    override fun onHandleAssist(data: Bundle?, structure: AssistStructure?, content: AssistContent?) {
        if (!waiting) return
        val ticket = generation
        worker.execute {
            val summary = runCatching { AssistantContext.read(context, structure, content?.webUri?.toString()) }.getOrNull()
            main.post { if (ticket == generation) deliver(summary) }
        }
    }

    private fun deliver(summary: AssistantContext.Summary?) {
        if (!waiting) return
        waiting = false
        main.removeCallbacks(fallback)
        RureaOverlayInbox.openAssistant(context, summary) {
            if (Build.VERSION.SDK_INT >= 26) {
                startAssistantActivity(Intent(context, RureaAssistActivity::class.java).setAction(Intent.ACTION_MAIN))
            } else {
                context.startActivity(conversationIntent(context))
            }
        }
        finish()
    }

    override fun onHide() {
        waiting = false
        generation++
        main.removeCallbacks(fallback)
        super.onHide()
    }

    override fun onDestroy() {
        waiting = false
        main.removeCallbacks(fallback)
        worker.shutdownNow()
        super.onDestroy()
    }
}

private fun conversationIntent(context: Context) = Intent(context, MainActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

/** Keep the conversation in its normal task so only one composer can consume the pending draft. */
class RureaAssistActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        when (intent.action) {
            Intent.ACTION_ASSIST -> RureaOverlayInbox.openAssistant(this, null) { startActivity(conversationIntent(this)) }
            Intent.ACTION_MAIN -> startActivity(conversationIntent(this))
        }
        finish()
    }
}
