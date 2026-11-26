package com.dshpocket.agent

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import com.dshpocket.agent.core.ReminderSchedulePolicy
import com.dshpocket.agent.core.SkillRoutineSchedulePolicy
import com.dshpocket.agent.core.SkillSlugPolicy
import com.dshpocket.agent.core.StorageMigrator
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Atomic persistent store + AlarmManager scheduler for offline mobile reminders
 * and scheduled/daily `/` skill routine triggers.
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
        val entry = buildEntry(
            id = id,
            title = validated.title,
            body = validated.body,
            delaySeconds = validated.delaySeconds,
            createdAt = nowMs,
            triggerAt = validated.triggerAtMs,
            status = STATUS_SCHEDULED,
            firedAt = null,
            skillSlug = null,
            skillPrompt = null,
            repeatDaily = false,
            dailyHour = null,
            dailyMinute = null,
        )

        val rows = loadNormalizedLocked(nowMs).toMutableList()
        rows += entry
        writeLocked(trimLocked(rows))
        scheduleAlarmLocked(entry)
        return JSONObject(entry.toString())
    }

    @Synchronized
    fun scheduleSkillRoutine(
        skillSlug: String,
        title: String,
        prompt: String,
        delaySeconds: Long?,
        repeatDaily: Boolean,
        dailyHour: Int?,
        dailyMinute: Int?,
        nowMs: Long = System.currentTimeMillis(),
    ): JSONObject {
        val cleanSlug = SkillSlugPolicy.normalize(skillSlug)
        val cleanTitle = title.trim().ifEmpty { "/$cleanSlug" }.take(ReminderSchedulePolicy.MAX_TITLE_CHARS)
        val cleanPrompt = prompt.trim()
        require(cleanPrompt.isNotEmpty() && cleanPrompt.length <= 2000) {
            "skill routine prompt must be 1-2000 characters"
        }

        val triggerAtMs: Long
        val storedDelay: Long
        if (repeatDaily) {
            val h = dailyHour ?: throw IllegalArgumentException("dailyHour required for daily routine")
            val m = dailyMinute ?: throw IllegalArgumentException("dailyMinute required for daily routine")
            triggerAtMs = SkillRoutineSchedulePolicy.computeNextDailyTriggerMs(h, m, nowMs)
            storedDelay = ((triggerAtMs - nowMs) / 1000L).coerceAtLeast(1L)
        } else {
            val validated = ReminderSchedulePolicy.validate(
                cleanTitle,
                "/$cleanSlug",
                delaySeconds ?: 10L,
                nowMs,
            )
            triggerAtMs = validated.triggerAtMs
            storedDelay = validated.delaySeconds
        }

        val id = UUID.randomUUID().toString()
        val entry = buildEntry(
            id = id,
            title = cleanTitle,
            body = "/$cleanSlug 定时技能提醒",
            delaySeconds = storedDelay,
            createdAt = nowMs,
            triggerAt = triggerAtMs,
            status = STATUS_SCHEDULED,
            firedAt = null,
            skillSlug = cleanSlug,
            skillPrompt = cleanPrompt,
            repeatDaily = repeatDaily,
            dailyHour = if (repeatDaily) dailyHour else null,
            dailyMinute = if (repeatDaily) dailyMinute else null,
        )

        val rows = loadNormalizedLocked(nowMs).toMutableList()
        rows += entry
        writeLocked(trimLocked(rows))
        scheduleAlarmLocked(entry)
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

    @Synchronized
    fun rescheduleDailyIfNeeded(id: String, nowMs: Long = System.currentTimeMillis()): Boolean {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return false
        val rows = loadNormalizedLocked(nowMs).toMutableList()
        val idx = rows.indexOfFirst { it.optString("id") == cleanId }
        if (idx < 0) return false
        val row = rows[idx]
        if (row.optString("status") != STATUS_SCHEDULED || !row.optBoolean("repeatDaily", false)) {
            return markFired(cleanId, nowMs)
        }
        val hour = row.optInt("dailyHour", -1)
        val minute = row.optInt("dailyMinute", -1)
        if (hour !in 0..23 || minute !in 0..59) {
            return markFired(cleanId, nowMs)
        }
        val nextTrigger = SkillRoutineSchedulePolicy.computeNextDailyTriggerMs(hour, minute, nowMs)
        val updated = JSONObject(row.toString())
            .put("triggerAt", nextTrigger)
            .put("firedAt", nowMs)
        rows[idx] = updated
        writeLocked(rows)
        scheduleAlarmLocked(updated)
        return true
    }

    private fun scheduleAlarmLocked(entry: JSONObject) {
        val id = entry.optString("id")
        val title = entry.optString("title")
        val body = entry.optString("body")
        val triggerAtMs = entry.optLong("triggerAt")
        val skillSlug = entry.optString("skillSlug").takeIf { it.isNotBlank() }
        val skillPrompt = entry.optString("skillPrompt").takeIf { it.isNotBlank() }
        val repeatDaily = entry.optBoolean("repeatDaily", false)
        runCatching {
            val am = app.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(app, AgentReminderReceiver::class.java)
                .setAction(AgentReminderReceiver.ACTION_FIRE)
                .putExtra(AgentReminderReceiver.EXTRA_ID, id)
                .putExtra(AgentReminderReceiver.EXTRA_TITLE, title)
                .putExtra(AgentReminderReceiver.EXTRA_BODY, body)
                .putExtra(AgentReminderReceiver.EXTRA_REPEAT_DAILY, repeatDaily)
                .apply {
                    if (skillSlug != null) putExtra(AgentReminderReceiver.EXTRA_SKILL_SLUG, skillSlug)
                    if (skillPrompt != null) putExtra(AgentReminderReceiver.EXTRA_SKILL_PROMPT, skillPrompt)
                }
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

    private fun buildEntry(
        id: String,
        title: String,
        body: String,
        delaySeconds: Long,
        createdAt: Long,
        triggerAt: Long,
        status: String,
        firedAt: Long?,
        skillSlug: String?,
        skillPrompt: String?,
        repeatDaily: Boolean,
        dailyHour: Int?,
        dailyMinute: Int?,
    ): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("body", body)
        .put("delaySeconds", delaySeconds)
        .put("createdAt", createdAt)
        .put("triggerAt", triggerAt)
        .put("status", status)
        .put("firedAt", firedAt ?: JSONObject.NULL)
        .put("skillSlug", skillSlug ?: JSONObject.NULL)
        .put("skillPrompt", skillPrompt ?: JSONObject.NULL)
        .put("repeatDaily", repeatDaily)
        .put("dailyHour", dailyHour ?: JSONObject.NULL)
        .put("dailyMinute", dailyMinute ?: JSONObject.NULL)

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
            var triggerAt = item.optLong("triggerAt", createdAt + delaySeconds * 1000L)
            var status = item.optString("status", STATUS_SCHEDULED)
            var firedAt = if (item.has("firedAt") && !item.isNull("firedAt")) item.optLong("firedAt") else null
            val skillSlug = if (item.has("skillSlug") && !item.isNull("skillSlug")) item.optString("skillSlug").takeIf { it.isNotBlank() } else null
            val skillPrompt = if (item.has("skillPrompt") && !item.isNull("skillPrompt")) item.optString("skillPrompt").takeIf { it.isNotBlank() } else null
            val repeatDaily = item.optBoolean("repeatDaily", false)
            val dailyHour = if (item.has("dailyHour") && !item.isNull("dailyHour")) item.optInt("dailyHour") else null
            val dailyMinute = if (item.has("dailyMinute") && !item.isNull("dailyMinute")) item.optInt("dailyMinute") else null

            if (status == STATUS_SCHEDULED && triggerAt <= nowMs - 15_000L) {
                if (repeatDaily && dailyHour in 0..23 && dailyMinute in 0..59) {
                    triggerAt = SkillRoutineSchedulePolicy.computeNextDailyTriggerMs(dailyHour!!, dailyMinute!!, nowMs)
                    dirty = true
                } else {
                    status = STATUS_FIRED
                    if (firedAt == null) firedAt = triggerAt
                    dirty = true
                }
            }
            out += buildEntry(
                id = id,
                title = title,
                body = body,
                delaySeconds = delaySeconds,
                createdAt = createdAt,
                triggerAt = triggerAt,
                status = status,
                firedAt = firedAt,
                skillSlug = skillSlug,
                skillPrompt = skillPrompt,
                repeatDaily = repeatDaily,
                dailyHour = dailyHour,
                dailyMinute = dailyMinute,
            )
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
