package com.dshpocket.agent

import android.app.*
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.IBinder
import com.dshpocket.MainActivity

class VoiceCallService : Service() {
    companion object {
        private var promoted: VoiceCallService? = null
        private val main = android.os.Handler(android.os.Looper.getMainLooper())
        fun end(owner: Long) {
            val stop = Runnable { promoted?.takeIf { it.owner == owner }?.let { it.stopSelfResult(it.latestStart) } }
            if (android.os.Looper.myLooper() == main.looper) stop.run() else main.post(stop)
        }
    }
    private var owner = 0L
    private var latestStart = 0
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStart = startId
        val call = VoiceCallController.get(this)
        val requested = intent?.getLongExtra("owner", 0) ?: 0
        if (intent?.action == "hangup") {
            if (requested == call.id) call.finish()
            if (!call.active) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        owner = if (call.active) call.id else requested
        val channel = "rurea-voice-call"
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(channel, "语音通话", NotificationManager.IMPORTANCE_LOW))
            Notification.Builder(this, channel)
        } else @Suppress("DEPRECATION") Notification.Builder(this)
        val pendingFlags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val end = Intent(this, VoiceCallService::class.java).setAction("hangup").putExtra("owner", owner).setData(Uri.fromParts("rurea-call", owner.toString(), null))
        val notification = builder.setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Rurea 语音通话")
            .setContentText("正在通话").setOnlyAlertOnce(true).setOngoing(true).setUsesChronometer(true)
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), pendingFlags))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "挂断", PendingIntent.getService(this, 0, end, pendingFlags)).build()
        try { startForeground(4210, notification); promoted = this } catch (failure: RuntimeException) {
            if (owner == call.id) call.finish("麦克风前台服务未获授权，请回到应用重试。")
        }
        if (!call.active) stopSelfResult(startId)
        return START_NOT_STICKY
    }
    override fun onDestroy() {
        if (promoted === this) promoted = null
        val call = VoiceCallController.get(this)
        if (call.id == owner && call.active) call.finish()
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onTaskRemoved(rootIntent: Intent?) {
        val call = VoiceCallController.get(this)
        if (call.id == owner && call.active) call.finish()
        super.onTaskRemoved(rootIntent)
    }
}
