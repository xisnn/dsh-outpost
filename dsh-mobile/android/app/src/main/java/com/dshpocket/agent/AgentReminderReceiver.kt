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
        when (intent?.action) {
            ACTION_WAKE, ACTION_FIRE, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_MY_PACKAGE_REPLACED,
            android.app.AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED ->
                AgentScheduledTasks.get(context).startWakeJob()
        }
    }

    companion object {
        const val ACTION_WAKE = "com.dshpocket.agent.WAKE_SCHEDULES"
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
            buddyThread: String? = null,
        ): Boolean {
            return runCatching {
                val nm = context.getSystemService(NotificationManager::class.java) ?: return false
                if (!nm.areNotificationsEnabled()) return false
                if (Build.VERSION.SDK_INT >= 26) {
                    nm.createNotificationChannel(
                        NotificationChannel(CHANNEL_ID, "Rurea 定时提醒", NotificationManager.IMPORTANCE_HIGH),
                    )
                }
                if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID).importance == NotificationManager.IMPORTANCE_NONE) return false
                val tapIntent = Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .apply {
                        buddyThread?.let { putExtra("buddy_mainline", it) }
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
                true
            }.getOrDefault(false)
        }
    }
}
