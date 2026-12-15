package com.dshpocket.agent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.dshpocket.MainActivity
import com.dshpocket.agent.core.BackgroundKeepAlivePolicy

class AgentService : Service() {
    companion object {
        internal fun launchCloud(context: android.content.Context, goal: String, attachments: String?, steerRunId: String? = null,
            voiceOrigin: String? = null, firstVoiceMarker: String? = null, threadId: String? = null) =
            AgentRuntime.get(context, voiceOrigin ?: threadId).startCloudWithAttachments(goal, attachments, steerRunId, voiceOrigin, firstVoiceMarker) {
                keepAlive(context)
            }

        internal fun keepAlive(context: Context) {
            val intent = Intent(context, AgentService::class.java).setAction(ACTION_RUN)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        }

        const val ACTION_RUN = "com.dshpocket.agent.RUN"
        const val ACTION_STOP = "com.dshpocket.agent.STOP"
        private const val CHANNEL = "outpost-agent"
        private const val ATTENTION = "rurea-run-attention"
        private const val NOTIFICATION_ID = 4201
        private const val ATTENTION_ID = 4202
        private const val DISPLAY_NAME_PREFS = "brand-identity"
        private const val DISPLAY_NAME_KEY = "display-name"

        /**
         * 记录前台常驻通知标题所用的软件显示名（用户自定义名或品牌默认名）。
         * 落盘后重启仍生效；通知标题在每次刷新时读取它。
         */
        internal fun setDisplayName(context: Context, name: String) {
            check(context.getSharedPreferences(DISPLAY_NAME_PREFS, 0).edit().putString(DISPLAY_NAME_KEY, name).commit()) {
                "无法保存显示名"
            }
        }

        /**
         * 当前生效的软件显示名（用户自定义名或品牌默认名）。
         * 供前台常驻通知与系统顶部悬浮状态胶囊共用，保证两处名字一致。
         */
        internal fun displayName(context: Context): String =
            context.getSharedPreferences(DISPLAY_NAME_PREFS, 0).getString(DISPLAY_NAME_KEY, null)?.takeIf { it.isNotBlank() } ?: "Rurea"
    }
    private val runtime by lazy { AgentRuntime.get(this) }
    private val manager by lazy { getSystemService(NotificationManager::class.java) }
    private var overlay: AgentOverlayController? = null
    private val handler = Handler(Looper.getMainLooper())
    private var lastNotification: Triple<String?, String, String>? = null
    private var latestStart = 0
    private var attentionNotices = emptyMap<String, Pair<String, String>>()
    private var observing = false
    private var renewedAt = 0L
    private var powerRuns = emptySet<String>()
    private var wakeLock: PowerManager.WakeLock? = null

    private fun setPowerRuns(ids: Set<String>) {
        val now = android.os.SystemClock.elapsedRealtime()
        if (!BackgroundKeepAlivePolicy.renewLease(ids == powerRuns, ids.isNotEmpty(), wakeLock?.isHeld == true, now - renewedAt)) return
        powerRuns = ids
        if (ids.isEmpty()) {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        } else {
            val lease = wakeLock ?: getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Rurea:Run").apply { setReferenceCounted(false) }.also { wakeLock = it }
            lease.acquire(BackgroundKeepAlivePolicy.WAKE_TIMEOUT_MS)
            renewedAt = now
        }
    }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_OFF) runtime.onScreenOff()
        }
    }
    private val tick = object : Runnable {
        override fun run() {
            if (!runtime.hasServiceRuns()) {
                if (latestStart != 0) stopSelfResult(latestStart)
                handler.postDelayed(this, 500)
                return
            }
            setPowerRuns(powerRuns)
            val state = runtime.attentionRun().overlaySnapshot()
            val run = state.optString("runId").takeUnless { it.isBlank() || it == "null" }
            val approval = state.optJSONObject("pendingApproval")
            val handoff = state.optJSONObject("pendingHandoff")
            val text = when {
                handoff != null -> "需要你接管手机"
                approval != null -> "等待确认 · " + approval.optString("toolName")
                state.optBoolean("paused") -> "任务已暂停"
                state.optString("phase") == "stopping" -> "任务停止中"
                state.optBoolean("active") -> "第 " + state.optInt("step").coerceAtLeast(1) + " 步 · " + state.optString("actionLabel")
                else -> "正在准备任务"
            }
            val progress = if (powerRuns.size > 1) "${powerRuns.size} 个任务 · $text" else text
            val current = Triple(run, progress, displayName(this@AgentService))
            val nameChanged = lastNotification?.third != current.third
            if (lastNotification != current) {
                lastNotification = current
                runCatching { manager.notify(NOTIFICATION_ID, notification(progress, run)) }
            }
            val notices = runtime.pendingNotices()
            for (id in attentionNotices.keys - notices.keys) manager.cancel(id, ATTENTION_ID)
            for ((id, notice) in notices) if (nameChanged || attentionNotices[id] != notice) {
                runCatching { manager.notify(id, ATTENTION_ID, notification(notice.second, id, true)) }
            }
            attentionNotices = notices
            handler.postDelayed(this, 500)
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Rurea 任务进度", NotificationManager.IMPORTANCE_LOW))
            manager.createNotificationChannel(NotificationChannel(ATTENTION, "Rurea 审批与接管", NotificationManager.IMPORTANCE_HIGH))
        }
        try { startForeground(NOTIFICATION_ID, notification("正在准备任务", null)) }
        catch (_: IllegalStateException) { stopSelf(); return }
        catch (_: SecurityException) { stopSelf(); return }
        observing = true
        RunWindowPower.observe(::setPowerRuns)
        runtime.setOnFinished { if (latestStart != 0 && !runtime.hasServiceRuns()) stopSelfResult(latestStart) }
        overlay = AgentOverlayController(this, runtime).also { it.start() }
        val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else @Suppress("DEPRECATION") registerReceiver(receiver, filter)
        handler.post(tick)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        runtime.stopAll("fgs-system-timeout")
        stopSelf(startId)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!observing) { stopSelf(startId); return START_NOT_STICKY }
        latestStart = startId
        if (intent?.action == ACTION_RUN && !runtime.hasServiceRuns()) stopSelfResult(startId)
        if (intent?.action == ACTION_STOP) {
            val intended = intent.getStringExtra("runId")
            if (!runtime.hasServiceRuns()) stopSelf(startId)
            else runtime.stopById(intended)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (!observing) { super.onDestroy(); return }
        handler.removeCallbacks(tick)
        RunWindowPower.observe(null)
        setPowerRuns(emptySet())
        stopForeground(STOP_FOREGROUND_REMOVE)
        manager.cancel(NOTIFICATION_ID)
        for (id in attentionNotices.keys) manager.cancel(id, ATTENTION_ID)
        unregisterReceiver(receiver)
        overlay?.destroy()
        runtime.setOnFinished(null)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun notification(text: String, run: String?, attention: Boolean = false): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val open = Intent(this, MainActivity::class.java)
        if (attention && run != null) open.setData(Uri.fromParts("rurea-attention", run, null))
        val content = PendingIntent.getActivity(this, 0, open, flags)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, if (attention) ATTENTION else CHANNEL)
            else @Suppress("DEPRECATION") Notification.Builder(this)
        if (run != null) {
            val stop = Intent(this, AgentService::class.java).setAction(ACTION_STOP).putExtra("runId", run)
                .setData(Uri.fromParts("rurea-stop", run, null))
            builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", PendingIntent.getService(this, 0, stop, flags))
        }
        return builder.setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle(displayName(this)).setContentText(text)
            .setContentIntent(content).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(!attention).setOngoing(!attention).build()
    }
}
