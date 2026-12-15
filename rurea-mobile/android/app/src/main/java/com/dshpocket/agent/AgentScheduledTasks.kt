package com.dshpocket.agent

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.dshpocket.agent.core.ScheduledOutcome
import com.dshpocket.agent.core.ScheduledTask
import com.dshpocket.agent.core.ScheduledTaskKind
import com.dshpocket.agent.core.ScheduledTaskStore
import com.dshpocket.agent.core.StorageMigrator
import com.dshpocket.agent.core.TaskSchedule
import org.json.JSONObject
import java.io.File
import java.time.LocalTime
import java.time.ZoneId
import java.util.concurrent.Executors

internal class AgentScheduledTasks private constructor(private val app: Context) {
    val store = ScheduledTaskStore(File(app.filesDir, "agent-schedules").toPath())
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val maintenance = Executors.newFixedThreadPool(2)
    private val maintenanceCount = java.util.concurrent.atomic.AtomicInteger()
    fun maintaining() = maintenanceCount.get() != 0
    private val alarmCallback = Runnable { startWakeJob() }
    private var initialized = false

    @Synchronized
    fun initialize() {
        if (initialized) return
        migrateReminders()
        store.recoverInterrupted(System.currentTimeMillis())
        initialized = true
    }

    private val settings = AgentSettingsStore(app)
    @Synchronized fun setPaused(value: Boolean) {
        if (value == settings.paused()) return
        if (!value) store.advancePastPause(System.currentTimeMillis())
        settings.setPaused(value)
        if (value) BuddyTimers.get(app).cancelAll()
        rearm()
        OutpostAccessibilityService.instance?.refreshCapsule()
        if (!value) dispatch()
    }

    @Synchronized fun startIfEnabled(taskId: String, window: String): ScheduledTask? =
        if (settings.paused()) null else store.start(taskId, window, System.currentTimeMillis())

    fun dispatch() = worker.execute {
        runCatching {
            initialize()
            val now = System.currentTimeMillis()
            synchronized(this) {
                if (settings.paused()) return@runCatching
                store.claimDue(now, settings.paused())
            }
            val runtime = AgentRuntime.get(app)
            if (runtime.isStorageDowngradeBlocked()) return@runCatching
            val clocks = BuddyTimers.get(app)
            for (clock in clocks.deadlines()) if (clocks.claim(clock, now)) {
                maintenanceCount.incrementAndGet()
                maintenance.execute {
                    try { runtime.maintenance(clock) }
                    catch (e: Exception) { Log.w(TAG, "Local companion maintenance deferred", e) }
                    finally { maintenanceCount.decrementAndGet() }
                }
            }
            store.list().filter { it.pending?.startedAt == null && it.pending != null }
                .sortedBy { it.pending?.dueAt }.forEach { task ->
                    if (task.kind == ScheduledTaskKind.REMINDER) fireReminder(task)
                    else AgentRuntime.get(app, task.threadId).enqueueScheduled(task)
                }
        }.onFailure { Log.e(TAG, "Scheduled dispatch failed", it) }
        runCatching { rearm() }.onFailure { Log.e(TAG, "Scheduled wakeup could not be armed", it) }
    }

    @Synchronized
    fun rearm() {
        val now = System.currentTimeMillis()
        val next = (store.list().filter { it.enabled && it.pending == null }.mapNotNull { it.nextRunAt } + BuddyTimers.get(app).deadlines().map { it.at }).minOrNull()
        val alarm = app.getSystemService(AlarmManager::class.java)
        val pending = PendingIntent.getBroadcast(app, JOB_ID,
            Intent(app, AgentReminderReceiver::class.java).setAction(AgentReminderReceiver.ACTION_WAKE),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        main.removeCallbacks(alarmCallback)
        val scheduler = app.getSystemService(JobScheduler::class.java)
        if (settings.paused() || next == null) {
            if (settings.paused()) scheduler.cancel(JOB_ID)
            alarm.cancel(pending)
            scheduler.cancel(TIMER_JOB_ID)
            return
        }
        val whenAt = maxOf(now + 1_000L, next)
        main.postDelayed(alarmCallback, whenAt - now)
        try {
            if (Build.VERSION.SDK_INT < 31 || alarm.canScheduleExactAlarms()) {
                alarm.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, whenAt, pending)
            } else {
                alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, whenAt, pending)
            }
        } catch (_: SecurityException) {
            alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, whenAt, pending)
        }
        // Some devices skip alarm broadcasts to cached processes. Arm an independent system wakeup.
        val delay = whenAt - now
        val timer = JobInfo.Builder(TIMER_JOB_ID, ComponentName(app, AgentScheduledWakeJob::class.java))
            .setMinimumLatency(delay)
            .setOverrideDeadline(delay)
            .build()
        if (scheduler.schedule(timer) != JobScheduler.RESULT_SUCCESS) Log.w(TAG, "Could not register scheduled wake job")
    }

    fun startWakeJob() {
        if (settings.paused()) return
        val scheduler = app.getSystemService(JobScheduler::class.java)
        if (scheduler.getPendingJob(JOB_ID) != null) {
            dispatch()
            return
        }
        val job = JobInfo.Builder(JOB_ID, ComponentName(app, AgentScheduledWakeJob::class.java))
            .setOverrideDeadline(0L)
            .build()
        if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) dispatch()
    }

    private val quietPrefs = app.getSharedPreferences("scheduled-quiet-hours", Context.MODE_PRIVATE)

    fun quietNow() = quietHours().silenceScheduledResult(LocalTime.now(), false)

    private fun quietHours() = com.dshpocket.agent.core.QuietHours(
        quietPrefs.getBoolean("enabled", false), LocalTime.parse(quietPrefs.getString("start", "23:00")),
        LocalTime.parse(quietPrefs.getString("end", "07:00")))

    @Synchronized
    fun quietSettings(input: JSONObject? = null): JSONObject {
        if (input != null) {
            val start = LocalTime.parse(input.getString("start"), java.time.format.DateTimeFormatter.ofPattern("HH:mm").withResolverStyle(java.time.format.ResolverStyle.STRICT))
            val end = LocalTime.parse(input.getString("end"), java.time.format.DateTimeFormatter.ofPattern("HH:mm").withResolverStyle(java.time.format.ResolverStyle.STRICT))
            check(quietPrefs.edit().putBoolean("enabled", input.getBoolean("enabled")).putString("start", start.toString())
                .putString("end", end.toString()).commit()) { "无法保存安静时段" }
        }
        if (input != null && quietNow()) BuddyTimers.get(app).cancelAll()
        val hours = quietHours()
        return JSONObject().put("enabled", hours.enabled).put("start", hours.start.toString()).put("end", hours.end.toString())
    }

    @Synchronized fun finish(task: ScheduledTask, outcome: ScheduledOutcome, summary: String, notify: Boolean, delivered: Boolean = false) {
        val id = task.pending?.id ?: return
        val silenced = notify && quietHours().silenceScheduledResult(LocalTime.now(), task.pending?.userInitiated == true)
        val notified = notify && !settings.paused() && !silenced && store.get(task.id)?.pending?.id == id &&
            AgentReminderReceiver.postNotification(app, id, task.title, summary.take(350))
        store.finish(task.id, id, System.currentTimeMillis(), outcome, if (silenced) "安静时段 · 已静默写入原对话\n$summary" else summary, notified || delivered)
        rearm()
    }

    @Synchronized private fun fireReminder(task: ScheduledTask) {
        if (settings.paused()) return
        val id = task.pending?.id ?: return
        store.start(task.id, id, System.currentTimeMillis()) ?: return
        val isLegacySkill = task.legacySkillSlug != null
        val body = if (isLegacySkill) "点击打开 Rurea 执行「${task.title}」"
            else task.goal.ifBlank { "提醒时间到了" }
        val sent = AgentReminderReceiver.postNotification(app, id, task.title, body,
            task.legacySkillSlug, task.goal.takeIf { isLegacySkill })
        finish(task, if (sent) ScheduledOutcome.COMPLETED else ScheduledOutcome.FAILED,
            if (sent) body else "系统通知不可用，请检查通知权限", notify = false, delivered = sent)
    }

    private fun migrateReminders() {
        val legacy = File(app.filesDir, "agent-reminders.json")
        if (!legacy.isFile) return
        val source = legacy.readText()
        val rows = try {
            JSONObject(source).getJSONArray("reminders")
        } catch (_: org.json.JSONException) {
            StorageMigrator.quarantineCorruptFile(legacy.toPath())
            return
        }
        val now = System.currentTimeMillis()
        for (index in 0 until rows.length()) {
            val row = rows.optJSONObject(index) ?: continue
            val task = runCatching {
                val at = row.getLong("triggerAt")
                val enabled = row.optString("status", "scheduled") == "scheduled"
                val rule = if (row.optBoolean("repeatDaily")) TaskSchedule.Daily(
                    LocalTime.of(row.getInt("dailyHour"), row.getInt("dailyMinute")), ZoneId.systemDefault(),
                ) else TaskSchedule.Once(at)
                val slug = row.optString("skillSlug").takeUnless { it.isBlank() || it == "null" }
                val firedAt = row.optLong("firedAt").takeIf { it > 0 }
                ScheduledTask(row.getString("id"), row.getString("title"),
                    if (slug == null) row.optString("body") else row.optString("skillPrompt"),
                    null, rule, row.optLong("createdAt", now), ScheduledTaskKind.REMINDER,
                    legacySkillSlug = slug, enabled = enabled, nextRunAt = at.takeIf { enabled },
                    lastRunAt = firedAt, lastOutcome = firedAt?.let { ScheduledOutcome.COMPLETED })
            }.onFailure { Log.w(TAG, "Skipping malformed legacy reminder at row $index", it) }.getOrNull()
            if (task != null) store.importLegacy(task)
        }
        java.nio.file.Files.move(legacy.toPath(), File(app.filesDir, "agent-reminders.migrated").toPath(),
            java.nio.file.StandardCopyOption.ATOMIC_MOVE, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
    }

    companion object {
        private const val JOB_ID = 2201
        internal const val TIMER_JOB_ID = 2202
        private const val TAG = "RureaScheduledTasks"
        @Volatile private var instance: AgentScheduledTasks? = null

        fun get(context: Context): AgentScheduledTasks = instance ?: synchronized(this) {
            instance ?: AgentScheduledTasks(context.applicationContext).also { instance = it }
        }
    }
}

/** Holds the scheduler wakeup while the existing serial agent queue drains. */
class AgentScheduledWakeJob : JobService() {
    private val main = Handler(Looper.getMainLooper())
    private var check: Runnable? = null

    override fun onStartJob(params: JobParameters): Boolean {
        if (AgentSettingsStore(this).paused()) return false
        val tasks = AgentScheduledTasks.get(this)
        if (params.jobId == AgentScheduledTasks.TIMER_JOB_ID) {
            // The execution job can keep its wake lease while rearm replaces or cancels the timer.
            tasks.startWakeJob()
            return false
        }
        tasks.dispatch()
        check = object : Runnable {
            override fun run() {
                val pending = runCatching { tasks.store.list().any { it.pending != null } }.getOrDefault(false)
                if (pending || tasks.maintaining()) main.postDelayed(this, 2_000L) else jobFinished(params, false)
            }
        }.also { main.postDelayed(it, 2_000L) }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        if (params.jobId == AgentScheduledTasks.TIMER_JOB_ID) return false
        BuddyTimers.get(this).cancelAll()
        check?.let(main::removeCallbacks)
        check = null
        return !AgentSettingsStore(this).paused()
    }
}
