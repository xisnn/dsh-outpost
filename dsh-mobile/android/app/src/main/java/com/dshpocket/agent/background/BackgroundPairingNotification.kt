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
import com.dshpocket.MainActivity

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
    const val ACTION_CANCEL_PAIRING = "com.dshpocket.agent.background.ACTION_CANCEL_PAIRING"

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

    private fun contentTapIntent(context: Context): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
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
            .setLabel("输入弹窗上的 6 位数字配对码")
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
                "请在系统「开发者选项 → 无线调试」开启开关并点「使用配对码配对设备」。发现端口后本通知会自动出现输入框（切勿关闭系统弹窗）。"
            } else {
                "首次免电脑配对需连接任意 Wi-Fi；完成一次配对并自动激活 5555 保活后，切回 5G 流量也能继续使用副屏。"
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
                .setContentIntent(contentTapIntent(context))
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
                "已发现配对端口 $port · 点下方填入 6 位配对码"
            } else {
                "配对未成功 · 请重输端口 $port 的 6 位配对码"
            }
            val body = errorHint?.takeIf { it.isNotBlank() }
                ?: "请保持下方系统「无线调试配对码」弹窗开启，点「填入 6 位配对码」直接发送，无需切回 Rurea。"
            val notification = newBuilder(context)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(false)
                .setCategory(Notification.CATEGORY_STATUS)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(contentTapIntent(context))
                .addAction(remoteInputAction(context))
                .addAction(cancelAction(context))
                .build()
            nm.notify(NOTIFICATION_ID, notification)
        }
    }

    fun showSubmitting(context: Context, port: Int) {
        runCatching {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            ensureChannel(nm)
            val title = "正在验证配对码并启动后台副屏…"
            val body = "正在连接本地端口 $port 并自动开启 5G 离线保活（127.0.0.1:5555），请稍候…"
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
                "本机 5555 保活已自动开启，现在关闭 Wi-Fi 用 5G 流量也能随时启动副屏（点击返回 Rurea）。"
            } else {
                "内置免 Shizuku 副屏通道已连接就绪，点击返回 Rurea 查看。"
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

            BackgroundPairingNotification.ACTION_SUBMIT_PAIR_CODE -> {
                val results = RemoteInput.getResultsFromIntent(intent)
                val rawCode = results
                    ?.getCharSequence(BackgroundPairingNotification.KEY_PAIR_CODE)
                    ?.toString()
                    .orEmpty()
                val pending = goAsync()
                BackgroundDisplayController.get(context).submitNotificationPairCode(rawCode) {
                    runCatching { pending.finish() }
                }
            }
        }
    }
}
