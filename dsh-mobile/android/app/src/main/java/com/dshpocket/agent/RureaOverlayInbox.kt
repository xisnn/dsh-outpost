package com.dshpocket.agent

import android.app.ActivityOptions
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.dshpocket.MainActivity
import com.dshpocket.runtime.RuntimeSupervisor
import org.json.JSONArray
import org.json.JSONObject

/** Only the in-process overlay may hand a draft to the composer. Staged files have one owner. */
internal object RureaOverlayInbox {
    const val EXTRA_OVERLAY_ROUTE = "rurea_overlay_route"
    private const val CHANNEL_ID = "rurea-overlay-handoff"
    private const val NOTIF_ID = 49_102
    private const val FOREGROUND_VERIFY_MS = 900L

    private val main = Handler(Looper.getMainLooper())
    private data class Item(
        val token: Any,
        val route: String,
        val text: String?,
        val attachments: JSONArray,
        val origin: String?,
        val finish: (Boolean) -> Unit,
        val assistantSource: String? = null,
        val onLaunchBlocked: (() -> Unit)? = null,
    )
    private var pending: Item? = null
    private var appContext: Context? = null
    private val timeout = Runnable { cancel() }
    private var verifyRunnable: Runnable? = null

    @Synchronized fun cancel() { finish(false) }

    private fun finish(accepted: Boolean) {
        main.removeCallbacks(timeout)
        verifyRunnable?.let(main::removeCallbacks)
        verifyRunnable = null
        appContext?.let(::cancelFallbackNotification)
        val item = pending
        pending = null
        if (item != null) main.post { item.finish(accepted) }
    }

    @Synchronized fun open(
        context: Context,
        route: String,
        value: String? = null,
        attachments: JSONArray = JSONArray(),
        origin: String? = null,
        completed: (Boolean) -> Unit = {},
        onLaunchBlocked: (() -> Unit)? = null,
    ) {
        val item = Item(Any(), route, value, attachments, origin, completed, onLaunchBlocked = onLaunchBlocked)
        launch(context, item, verifyForeground = true) {
            launchMainActivity(context, route)
        }
    }

    @Synchronized fun openAssistant(context: Context, summary: AssistantContext.Summary?, start: () -> Unit) {
        launch(context, Item(Any(), "assistant", summary?.text, JSONArray(), null, {}, summary?.source), verifyForeground = false, start = start)
    }

    private fun mainIntent(context: Context, route: String): Intent =
        Intent(context, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP,
            )
            putExtra(EXTRA_OVERLAY_ROUTE, route)
        }

    private fun launchMainActivity(context: Context, route: String) {
        val intent = mainIntent(context, route)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pi = PendingIntent.getActivity(
                context,
                NOTIF_ID,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val options = ActivityOptions.makeBasic().apply {
                setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
            }
            val sent = runCatching {
                pi.send(context, 0, null, null, null, null, options.toBundle())
            }.isSuccess
            if (!sent) {
                context.startActivity(intent, options.toBundle())
            }
        } else {
            context.startActivity(intent)
        }
    }

    private fun postFallbackNotification(context: Context, item: Item): Boolean {
        return runCatching {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return false
            if (!nm.areNotificationsEnabled()) return false
            if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "Rurea 悬浮球快捷直达", NotificationManager.IMPORTANCE_HIGH),
                )
                if (nm.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE) return false
            }
            val pi = PendingIntent.getActivity(
                context,
                NOTIF_ID + 1,
                mainIntent(context, item.route),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val title = when {
                item.route == "tray_draft" && item.attachments.length() > 0 ->
                    "已备好 ${item.attachments.length()} 张截屏，点此进入 Rurea"
                item.route == "teach" -> "点此打开 Rurea 开始示范教学"
                item.route == "voice_settings" -> "点此打开 Rurea 语音设置"
                else -> "点此打开 Rurea"
            }
            val body = "系统限制了后台拉起，点此直接进入；可在应用权限开启「后台弹出界面」"
            val builder = if (Build.VERSION.SDK_INT >= 26) {
                Notification.Builder(context, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(context)
            }
            val notif = builder
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            nm.notify(NOTIF_ID, notif)
            true
        }.getOrDefault(false)
    }

    private fun cancelFallbackNotification(context: Context) {
        runCatching {
            context.getSystemService(NotificationManager::class.java)?.cancel(NOTIF_ID)
        }
    }

    private fun launch(context: Context, item: Item, verifyForeground: Boolean, start: () -> Unit) {
        finish(false)
        appContext = context.applicationContext
        pending = item
        main.postDelayed(timeout, 120_000)
        try {
            start()
            PhoneBridge.notifyCapabilitiesChanged("r21_overlay_open")
            if (verifyForeground) {
                val app = context.applicationContext
                val check = Runnable {
                    val blocked = synchronized(this@RureaOverlayInbox) {
                        pending?.token === item.token && !RuntimeSupervisor.isAppForeground()
                    }
                    if (blocked) {
                        postFallbackNotification(app, item)
                        item.onLaunchBlocked?.invoke()
                    }
                }
                verifyRunnable = check
                main.postDelayed(check, FOREGROUND_VERIFY_MS)
            }
        } catch (_: Exception) {
            if (verifyForeground && postFallbackNotification(context.applicationContext, item)) {
                item.onLaunchBlocked?.invoke()
            } else {
                finish(false)
                android.widget.Toast.makeText(context, "无法打开 Rurea，请从桌面打开", android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }

    @Synchronized fun take(context: Context, room: Int, textRoom: Int): JSONObject? {
        val item = pending ?: return null
        try {
            if (item.route == "tray_draft") {
                check(item.origin != null && item.origin == AgentRuntime.get(context).threadId) { "对话已切换，素材已保留在胶囊中" }
                val blocked = AgentSettingsStore(context).blockedPackages()
                check((0 until item.attachments.length()).none { item.attachments.getJSONObject(it).optString("screenSourcePackage") in blocked }) {
                    "应用访问权限已变更，素材已保留在胶囊中"
                }
                check(item.attachments.length() <= room) { "草稿附件空间不足，素材已保留在胶囊中" }
                check(item.text.orEmpty().length <= textRoom || item.text.isNullOrEmpty()) { "草稿字数不足，素材已保留在胶囊中" }
            }
            val text = if (item.route == "assistant") item.text?.takeIf {
                item.assistantSource != null && AssistantContext.allowed(context, item.assistantSource)
            }?.take(textRoom.coerceAtLeast(0)) else item.text
            return JSONObject().put("route", item.route).put("text", text).put("attachments", item.attachments).put("sessionId", item.origin)
                .also { finish(true) }
        } catch (e: Exception) { finish(false); throw e }
    }
}
