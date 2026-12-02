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
    }
    private val runtime by lazy { AgentRuntime.get(this) }
    private val manager by lazy { getSystemService(NotificationManager::class.java) }
    private var overlay: AgentOverlayController? = null
    private val handler = Handler(Looper.getMainLooper())
    private var lastNotification: Pair<String?, String>? = null
    private var latestStart = 0
    private var lastAttention: String? = null
    private var powerRuns = emptySet<String>()
    private var wakeLock: PowerManager.WakeLock? = null

    private fun setPowerRuns(ids: Set<String>) {
        if (ids == powerRuns) return
        powerRuns = ids
        if (ids.isEmpty()) {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        } else {
            val lease = wakeLock ?: getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Rurea:Run").apply { setReferenceCounted(false) }.also { wakeLock = it }
            lease.acquire(BackgroundKeepAlivePolicy.WAKE_TIMEOUT_MS)
        }
    }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_OFF) runtime.onScreenOff()
        }
    }
    private val tick = object : Runnable {
        override fun run() {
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
            val current = run to progress
            if (lastNotification != current) {
                lastNotification = current
                runCatching { manager.notify(NOTIFICATION_ID, notification(progress, run)) }
            }
            val attention = when {
                handoff != null -> "$run/handoff"
                approval != null -> run + "/" + approval.optString("callId")
                else -> null
            }
            if (attention != lastAttention) {
                lastAttention = attention
                if (attention == null) manager.cancel(ATTENTION_ID)
                else runCatching { manager.notify(ATTENTION_ID, notification(text, run, true)) }
            }
            handler.postDelayed(this, 500)
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Rurea 任务进度", NotificationManager.IMPORTANCE_LOW))
            manager.createNotificationChannel(NotificationChannel(ATTENTION, "Rurea 审批与接管", NotificationManager.IMPORTANCE_HIGH))
        }
        startForeground(NOTIFICATION_ID, notification("正在准备任务", null))
        RunWindowPower.observe(::setPowerRuns)
        runtime.setOnFinished { if (latestStart != 0 && !runtime.anyActive()) stopSelfResult(latestStart) }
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
        latestStart = startId
        if (intent?.action == ACTION_RUN && !runtime.anyActive()) stopSelfResult(startId)
        if (intent?.action == ACTION_STOP) {
            val intended = intent.getStringExtra("runId")
            if (!runtime.anyActive()) stopSelf(startId)
            else runtime.stopById(intended)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(tick)
        RunWindowPower.observe(null)
        setPowerRuns(emptySet())
        manager.cancel(ATTENTION_ID)
        unregisterReceiver(receiver)
        overlay?.destroy()
        runtime.setOnFinished(null)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun notification(text: String, run: String?, attention: Boolean = false): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val content = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), flags)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, if (attention) ATTENTION else CHANNEL)
            else @Suppress("DEPRECATION") Notification.Builder(this)
        if (run != null) {
            val stop = Intent(this, AgentService::class.java).setAction(ACTION_STOP).putExtra("runId", run)
                .setData(Uri.fromParts("rurea-stop", run, null))
            builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", PendingIntent.getService(this, 0, stop, flags))
        }
        return builder.setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle("Rurea").setContentText(text)
            .setContentIntent(content).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(!attention).setOngoing(!attention).build()
    }
}
