package com.dshpocket.agent.background

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import com.dshpocket.MainActivity
import com.dshpocket.agent.OutpostAccessibilityService

/**
 * Interactive notification-shade helper for standalone (zero-PC) Android 11+ Wireless Debugging
 * 6-digit pairing.
 *
 * Switching away from System Settings immediately closes Android's "Pair device with pairing code"
 * dialog and invalidates the pairing port. Posting a persistent notification with [RemoteInput]
 * lets the user type the 6-digit code directly in the notification shade while keeping the Settings
 * pairing dialog open underneath.
 */
object BackgroundPairingNotification {
    const val CHANNEL_ID = "rurea-bg-pairing"
    const val NOTIFICATION_ID = 4408
    const val KEY_PAIR_CODE = "rurea_wireless_pair_code"
    const val ACTION_SUBMIT_PAIR_CODE = "com.dshpocket.agent.background.ACTION_SUBMIT_PAIR_CODE"
    const val ACTION_EXPAND_OVERLAY = "com.dshpocket.agent.background.ACTION_EXPAND_OVERLAY"
    const val ACTION_CANCEL_PAIRING = "com.dshpocket.agent.background.ACTION_CANCEL_PAIRING"
    const val ACTION_OPEN_PAIRING_SETTINGS = "com.dshpocket.agent.background.ACTION_OPEN_PAIRING_SETTINGS"

    private fun ensureChannel(nm: NotificationManager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Rurea 副屏免电脑配对",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "在系统无线调试页面下拉通知栏直接输入 6 位配对码，无需连接电脑或切换应用"
                enableVibration(true)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun newBuilder(context: Context): Notification.Builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }

    private fun contentTapIntent(context: Context, openPairingSettings: Boolean = false): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            if (openPairingSettings) action = ACTION_OPEN_PAIRING_SETTINGS
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP,
            )
        }
        return PendingIntent.getActivity(
            context,
            NOTIFICATION_ID,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun inputIntent(context: Context): PendingIntent {
        // Android 12+ Settings hides TYPE_APPLICATION_OVERLAY via HIDE_NON_SYSTEM_OVERLAY_WINDOWS,
        // so only expand the overlay directly when TYPE_ACCESSIBILITY_OVERLAY is active (or pre-API 31).
        val canVisibleOverlay = OutpostAccessibilityService.activeOverlayContext() != null ||
            (Build.VERSION.SDK_INT in 26..30 && Settings.canDrawOverlays(context))
        if (canVisibleOverlay) {
            val expandIntent = Intent(context, BackgroundPairingReceiver::class.java).apply {
                action = ACTION_EXPAND_OVERLAY
            }
            return PendingIntent.getBroadcast(
                context,
                NOTIFICATION_ID + 4,
                expandIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        return PendingIntent.getActivity(
            context, NOTIFICATION_ID + 3,
            Intent(context, BackgroundPairingInputActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    // Launch directly from the user's notification tap, never via a broadcast trampoline.
    // Always keep RemoteInput available so users without overlay permission can still type
    // directly in the notification shade without pausing System Settings.
    private fun Notification.Builder.inputActions(context: Context) = apply {
        val input = inputIntent(context)
        setContentIntent(input)
        addAction(remoteInputAction(context))
        addAction(Notification.Action.Builder(null, "手填配对码", input).build())
    }

    private fun cancelAction(context: Context): Notification.Action {
        val cancelIntent = Intent(context, BackgroundPairingReceiver::class.java).apply {
            action = ACTION_CANCEL_PAIRING
        }
        val cancelPending = PendingIntent.getBroadcast(
            context,
            NOTIFICATION_ID + 1,
            cancelIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        @Suppress("DEPRECATION")
        return Notification.Action.Builder(
            android.R.drawable.ic_menu_close_clear_cancel,
            "取消",
            cancelPending,
        ).build()
    }

    private fun remoteInputAction(context: Context): Notification.Action {
        val remoteInput = RemoteInput.Builder(KEY_PAIR_CODE)
            .setLabel("输入 6 位码（无端口时加空格写端口）")
            .build()
        val submitIntent = Intent(context, BackgroundPairingReceiver::class.java).apply {
            action = ACTION_SUBMIT_PAIR_CODE
        }
        val mutableFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val submitPending = PendingIntent.getBroadcast(
            context,
            NOTIFICATION_ID + 2,
            submitIntent,
            mutableFlags,
        )
        @Suppress("DEPRECATION")
        return Notification.Action.Builder(
            android.R.drawable.ic_menu_send,
            "填入 6 位配对码",
            submitPending,
        )
            .addRemoteInput(remoteInput)
            .build()
    }

    fun showWaitingForDialog(context: Context, wifiConnected: Boolean) {
        runCatching {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            ensureChannel(nm)
            val title = if (wifiConnected) {
                "正在等待「使用配对码配对设备」弹窗…"
            } else {
                "请先连接 Wi-Fi 再开启「无线调试」"
            }
            val body = if (wifiConnected) {
                "保留系统弹窗，点此通知手填配对码。未发现端口时，填写地址冒号后的数字。"
            } else {
                "首次配对需要连接 Wi-Fi。"
            }
            val notification = newBuilder(context)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_PROGRESS)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .apply {
                    if (wifiConnected) inputActions(context)
                    else setContentIntent(contentTapIntent(context, openPairingSettings = true))
                }
                .addAction(cancelAction(context))
                .build()
            nm.notify(NOTIFICATION_ID, notification)
        }
    }

    fun showPortReadyForInput(context: Context, port: Int, errorHint: String? = null) {
        runCatching {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            ensureChannel(nm)
            val title = if (errorHint.isNullOrBlank()) {
                if (port > 0) "已找到这台手机，填入 6 位配对码" else "点此手填配对码和端口"
            } else {
                "点此手填配对码和端口"
            }
            val body = errorHint?.takeIf { it.isNotBlank() }
                ?: "保留系统弹窗，点此通知手填配对码，无需切回 Rurea。"
            val notification = newBuilder(context)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(false)
                .setCategory(Notification.CATEGORY_STATUS)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .inputActions(context)
                .addAction(cancelAction(context))
                .build()
            nm.notify(NOTIFICATION_ID, notification)
        }
    }

    fun showSubmitting(context: Context) {
        runCatching {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            ensureChannel(nm)
            val title = "正在验证配对码并启动后台副屏…"
            val body = "保持系统配对弹窗开启，请稍候…"
            val notification = newBuilder(context)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setProgress(0, 0, true)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_PROGRESS)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(contentTapIntent(context))
                .build()
            nm.notify(NOTIFICATION_ID, notification)
        }
    }

    fun showSuccess(context: Context, tcpKeepaliveActive: Boolean) {
        runCatching {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            ensureChannel(nm)
            val title = "✓ 后台副屏免电脑激活成功"
            val body = if (tcpKeepaliveActive) {
                "配对已完成，切换到移动数据也能使用副屏。点击返回 Rurea。"
            } else {
                "已保存配对，点击返回 Rurea 查看后台副屏。"
            }
            val notification = newBuilder(context)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setOngoing(false)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false)
                .setCategory(Notification.CATEGORY_STATUS)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(contentTapIntent(context))
                .build()
            nm.notify(NOTIFICATION_ID, notification)
        }
    }

    fun dismiss(context: Context) {
        runCatching {
            context.getSystemService(NotificationManager::class.java)?.cancel(NOTIFICATION_ID)
        }
    }
}

/**
 * Receives the 6-digit Wireless Debugging pairing code submitted directly from the notification
 * shade [RemoteInput] while System Settings stays open in the foreground.
 */
class BackgroundPairingReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            BackgroundPairingNotification.ACTION_CANCEL_PAIRING -> {
                BackgroundDisplayController.get(context).stopPairingGuide()
            }

            BackgroundPairingNotification.ACTION_EXPAND_OVERLAY -> {
                val guide = BackgroundDisplayController.activePairingGuide()
                    ?: BackgroundDisplayController.get(context).also { it.startPairingGuide() }
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    guide.openPairingInput(expand = true)
                }
            }

            BackgroundPairingNotification.ACTION_SUBMIT_PAIR_CODE -> {
                val results = runCatching { RemoteInput.getResultsFromIntent(intent) }.getOrNull()
                val rawCode = results
                    ?.getCharSequence(BackgroundPairingNotification.KEY_PAIR_CODE)
                    ?.toString()
                    .orEmpty()
                val guide = BackgroundDisplayController.activePairingGuide() ?: return
                if (rawCode.isBlank()) {
                    if (!guide.openPairingInput()) BackgroundPairingNotification.showPortReadyForInput(
                        context, -1, "通知栏没有传回配对码，点此通知打开输入卡",
                    )
                    return
                }
                val pending = goAsync()
                guide.submitNotificationPairCode(rawCode) {
                    runCatching { pending.finish() }
                }
            }
        }
    }
}
