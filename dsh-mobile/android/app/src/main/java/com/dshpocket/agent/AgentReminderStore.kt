package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.ReminderSchedulePolicy
import com.dshpocket.agent.core.ScheduledTask
import com.dshpocket.agent.core.ScheduledTaskJson
import com.dshpocket.agent.core.ScheduledTaskKind
import com.dshpocket.agent.core.SkillSlugPolicy
import com.dshpocket.agent.core.TaskSchedule
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalTime
import java.time.ZoneId
import java.util.UUID

/** Compatibility entry points for the existing reminder tool and skill cards. */
class AgentReminderStore(context: Context) {
    private val scheduler = AgentScheduledTasks.get(context)

    fun list(): JSONArray {
        scheduler.initialize()
        return JSONArray(scheduler.store.list().map(::wire))
    }

    fun activeCount(): Int {
        scheduler.initialize()
        return scheduler.store.list().count { it.enabled }
    }

    fun schedule(title: String, body: String, delaySeconds: Long): JSONObject {
        val now = System.currentTimeMillis()
        val reminder = ReminderSchedulePolicy.validate(title, body, delaySeconds, now)
        return create(ScheduledTask(UUID.randomUUID().toString(), reminder.title, reminder.body, null,
            TaskSchedule.Once(reminder.triggerAtMs), now, ScheduledTaskKind.REMINDER), now)
    }

    fun scheduleSkillRoutine(skillSlug: String, title: String, prompt: String, delaySeconds: Long?,
        repeatDaily: Boolean, dailyHour: Int?, dailyMinute: Int?, threadId: String): JSONObject {
        val slug = SkillSlugPolicy.normalize(skillSlug)
        val now = System.currentTimeMillis()
        val name = title.trim().ifEmpty { "/$slug" }
        val schedule = if (repeatDaily) {
            TaskSchedule.Daily(LocalTime.of(requireNotNull(dailyHour), requireNotNull(dailyMinute)), ZoneId.systemDefault())
        } else {
            TaskSchedule.Once(ReminderSchedulePolicy.validate(name, "", delaySeconds ?: 10L, now).triggerAtMs)
        }
        return create(ScheduledTask(UUID.randomUUID().toString(), name, prompt.trim(), threadId, schedule, now), now)
    }

    fun cancel(id: String): Boolean {
        scheduler.initialize()
        return scheduler.store.delete(id).also { scheduler.rearm() }
    }

    private fun create(task: ScheduledTask, now: Long): JSONObject {
        scheduler.initialize()
        return wire(scheduler.store.create(task, now)).also { scheduler.rearm() }
    }

    private fun wire(task: ScheduledTask) = JSONObject(ScheduledTaskJson.encode(task).toString())
        .put("body", task.goal)
        .put("triggerAt", task.nextRunAt ?: task.pending?.dueAt ?: task.lastRunAt ?: task.createdAt)
        .put("status", when {
            task.enabled || task.pending != null -> "scheduled"
            task.lastRunAt != null -> "fired"
            else -> "cancelled"
        })
        .put("firedAt", task.lastRunAt ?: JSONObject.NULL)
        .put("repeatDaily", task.schedule is TaskSchedule.Daily)
        .put("skillSlug", task.legacySkillSlug ?: JSONObject.NULL)
}
