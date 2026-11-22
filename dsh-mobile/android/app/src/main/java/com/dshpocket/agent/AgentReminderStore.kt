package com.dshpocket.agent

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import com.dshpocket.agent.core.ReminderSchedulePolicy
import com.dshpocket.agent.core.StorageMigrator
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Atomic persistent store + AlarmManager scheduler for offline mobile reminders.
 */
class AgentReminderStore(context: Context) {
    private val app = context.applicationContext
    private val file = File(app.filesDir, REMINDERS_FILE)

    @Synchronized
    fun list(nowMs: Long = System.currentTimeMillis()): JSONArray {
        val rows = loadNormalizedLocked(nowMs)
        val sorted = rows.sortedWith(
            compareBy<JSONObject> { it.optString("status") != STATUS_SCHEDULED }
                .thenBy { if (it.optString("status") == STATUS_SCHEDULED) it.optLong("triggerAt") else -it.optLong("createdAt") },
        )
        return JSONArray().apply {
            for (row in sorted) put(JSONObject(row.toString()))
        }
    }

    @Synchronized
    fun activeCount(nowMs: Long = System.currentTimeMillis()): Int =
        loadNormalizedLocked(nowMs).count { it.optString("status") == STATUS_SCHEDULED }

    @Synchronized
    fun schedule(
        title: String,
        body: String = "",
        delaySeconds: Long,
        nowMs: Long = System.currentTimeMillis(),
    ): JSONObject {
        val validated = ReminderSchedulePolicy.validate(title, body, delaySeconds, nowMs)
        val id = UUID.randomUUID().toString()
        val entry = JSONObject()
            .put("id", id)
            .put("title", validated.title)
            .put("body", validated.body)
            .put("delaySeconds", validated.delaySeconds)
            .put("createdAt", nowMs)
            .put("triggerAt", validated.triggerAtMs)
            .put("status", STATUS_SCHEDULED)
            .put("firedAt", JSONObject.NULL)

        val rows = loadNormalizedLocked(nowMs).toMutableList()
        rows += entry
        val bounded = trimLocked(rows)
        writeLocked(bounded)
        scheduleAlarmLocked(id, validated.title, validated.body, validated.triggerAtMs)
        return JSONObject(entry.toString())
    }

    @Synchronized
    fun cancel(id: String): Boolean {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return false
        val rows = loadNormalizedLocked().toMutableList()
        var changed = false
        for (i in rows.indices) {
            if (rows[i].optString("id") == cleanId) {
                rows[i] = JSONObject(rows[i].toString())
                    .put("status", STATUS_CANCELLED)
                changed = true
                break
            }
        }
        if (changed) {
            cancelAlarmLocked(cleanId)
            writeLocked(rows)
        }
        return changed
    }

    @Synchronized
    fun markFired(id: String, firedAtMs: Long = System.currentTimeMillis()): Boolean {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return false
        val rows = loadNormalizedLocked(firedAtMs).toMutableList()
        var changed = false
        for (i in rows.indices) {
            if (rows[i].optString("id") == cleanId) {
                rows[i] = JSONObject(rows[i].toString())
                    .put("status", STATUS_FIRED)
                    .put("firedAt", firedAtMs)
                changed = true
                break
            }
        }
        if (changed) writeLocked(rows)
        return changed
    }

    private fun scheduleAlarmLocked(id: String, title: String, body: String, triggerAtMs: Long) {
        runCatching {
            val am = app.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(app, AgentReminderReceiver::class.java)
                .setAction(AgentReminderReceiver.ACTION_FIRE)
                .putExtra(AgentReminderReceiver.EXTRA_ID, id)
                .putExtra(AgentReminderReceiver.EXTRA_TITLE, title)
                .putExtra(AgentReminderReceiver.EXTRA_BODY, body)
            val pi = PendingIntent.getBroadcast(
                app,
                id.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            if (Build.VERSION.SDK_INT >= 23) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
            } else {
                am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
            }
        }
    }

    private fun cancelAlarmLocked(id: String) {
        runCatching {
            val am = app.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(app, AgentReminderReceiver::class.java)
                .setAction(AgentReminderReceiver.ACTION_FIRE)
            val pi = PendingIntent.getBroadcast(
                app,
                id.hashCode(),
                intent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
            )
            if (pi != null) {
                am.cancel(pi)
                pi.cancel()
            }
        }
    }

    private fun loadNormalizedLocked(nowMs: Long = System.currentTimeMillis()): List<JSONObject> {
        val root = readRawLocked()
        val arr = root.optJSONArray("reminders") ?: return emptyList()
        val out = mutableListOf<JSONObject>()
        var dirty = false
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val id = item.optString("id").trim().takeIf { it.isNotEmpty() } ?: continue
            val title = item.optString("title").trim().takeIf { it.isNotEmpty() } ?: continue
            val body = item.optString("body")
            val delaySeconds = item.optLong("delaySeconds", 60L).coerceAtLeast(1L)
            val createdAt = item.optLong("createdAt", nowMs)
            val triggerAt = item.optLong("triggerAt", createdAt + delaySeconds * 1000L)
            var status = item.optString("status", STATUS_SCHEDULED)
            var firedAt = if (item.has("firedAt") && !item.isNull("firedAt")) item.optLong("firedAt") else null
            if (status == STATUS_SCHEDULED && triggerAt <= nowMs - 15_000L) {
                status = STATUS_FIRED
                if (firedAt == null) firedAt = triggerAt
                dirty = true
            }
            out += JSONObject()
                .put("id", id)
                .put("title", title)
                .put("body", body)
                .put("delaySeconds", delaySeconds)
                .put("createdAt", createdAt)
                .put("triggerAt", triggerAt)
                .put("status", status)
                .put("firedAt", firedAt ?: JSONObject.NULL)
        }
        if (dirty) writeLocked(out)
        return out
    }

    private fun trimLocked(rows: List<JSONObject>): List<JSONObject> {
        if (rows.size <= MAX_REMINDERS) return rows
        return rows.sortedWith(
            compareBy<JSONObject> { it.optString("status") == STATUS_SCHEDULED }
                .thenBy { it.optLong("createdAt") },
        ).takeLast(MAX_REMINDERS)
    }

    private fun readRawLocked(): JSONObject {
        if (!file.isFile) return JSONObject()
        return try {
            val parsed = JSONObject(file.readText(Charsets.UTF_8))
            val arr = parsed.opt("reminders")
            if (arr != null && arr !is JSONArray) {
                StorageMigrator.quarantineCorruptFile(file.toPath())
                return JSONObject()
            }
            parsed
        } catch (_: Exception) {
            StorageMigrator.quarantineCorruptFile(file.toPath())
            JSONObject()
        }
    }

    private fun writeLocked(rows: List<JSONObject>) {
        val payload = JSONObject()
            .put("version", 1)
            .put("reminders", JSONArray(rows))
        StorageMigrator.atomicWriteBytes(
            target = file.toPath(),
            bytes = payload.toString().toByteArray(Charsets.UTF_8),
            tempPrefix = ".agent-reminders-",
        )
    }

    companion object {
        private const val REMINDERS_FILE = "agent-reminders.json"
        private const val MAX_REMINDERS = 30
        const val STATUS_SCHEDULED = "scheduled"
        const val STATUS_FIRED = "fired"
        const val STATUS_CANCELLED = "cancelled"
    }
}
