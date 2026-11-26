package com.dshpocket.agent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import com.dshpocket.MainActivity

/**
 * Fires local scheduled reminders and daily skill routine notifications created
 * offline or via `phone_remind` without requiring cloud push or a paired PC.
 */
class AgentReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION_FIRE) return
        val id = intent.getStringExtra(EXTRA_ID)?.takeIf { it.isNotBlank() } ?: return
        val title = intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "Rurea 提醒"
        val body = intent.getStringExtra(EXTRA_BODY).orEmpty()
        val skillSlug = intent.getStringExtra(EXTRA_SKILL_SLUG)?.takeIf { it.isNotBlank() }
        val skillPrompt = intent.getStringExtra(EXTRA_SKILL_PROMPT)?.takeIf { it.isNotBlank() }
        val repeatDaily = intent.getBooleanExtra(EXTRA_REPEAT_DAILY, false)

        val displayTitle = if (skillSlug != null) "定时技能 · /$skillSlug" else title
        val displayBody = if (skillSlug != null) {
            "点击打开 Rurea 填入并执行「$title」"
        } else {
            body.ifBlank { "提醒时间到了，打开 Rurea 查看" }
        }
        postNotification(context, id, displayTitle, displayBody, skillSlug, skillPrompt)
        runCatching {
            val store = AgentReminderStore(context)
            if (repeatDaily) {
                store.rescheduleDailyIfNeeded(id)
            } else {
                store.markFired(id)
            }
        }
    }

    companion object {
        const val ACTION_FIRE = "com.dshpocket.agent.FIRE_REMINDER"
        const val CHANNEL_ID = "outpost-agent-reminders"
        const val EXTRA_ID = "reminder_id"
        const val EXTRA_TITLE = "reminder_title"
        const val EXTRA_BODY = "reminder_body"
        const val EXTRA_SKILL_SLUG = "reminder_skill_slug"
        const val EXTRA_SKILL_PROMPT = "reminder_skill_prompt"
        const val EXTRA_REPEAT_DAILY = "reminder_repeat_daily"

        fun postNotification(
            context: Context,
            id: String,
            title: String,
            body: String,
            skillSlug: String? = null,
            skillPrompt: String? = null,
        ) {
            runCatching {
                val nm = context.getSystemService(NotificationManager::class.java) ?: return
                if (Build.VERSION.SDK_INT >= 26) {
                    nm.createNotificationChannel(
                        NotificationChannel(CHANNEL_ID, "Rurea 定时提醒", NotificationManager.IMPORTANCE_HIGH),
                    )
                }
                val tapIntent = Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .apply {
                        if (!skillPrompt.isNullOrBlank()) {
                            putExtra(EXTRA_SKILL_SLUG, skillSlug ?: "")
                            putExtra(EXTRA_SKILL_PROMPT, skillPrompt)
                        }
                    }
                val contentIntent = PendingIntent.getActivity(
                    context,
                    id.hashCode(),
                    tapIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                val builder = if (Build.VERSION.SDK_INT >= 26) {
                    Notification.Builder(context, CHANNEL_ID)
                } else {
                    @Suppress("DEPRECATION")
                    Notification.Builder(context)
                }
                val notification = builder
                    .setSmallIcon(android.R.drawable.ic_popup_reminder)
                    .setContentTitle(title)
                    .setContentText(body.ifBlank { "提醒时间到了，打开 Rurea 查看" })
                    .setAutoCancel(true)
                    .setContentIntent(contentIntent)
                    .build()
                val notifId = (id.hashCode() and 0x7fffffff).coerceAtLeast(5000)
                nm.notify(notifId, notification)
            }
        }
    }
}
