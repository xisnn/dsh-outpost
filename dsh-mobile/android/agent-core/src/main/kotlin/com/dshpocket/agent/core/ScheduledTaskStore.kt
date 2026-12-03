package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import java.nio.file.Files
import java.nio.file.Path
import java.time.DayOfWeek
import java.time.LocalTime
import java.time.ZoneId
import java.util.UUID

/** One atomic file per plan, including its outstanding window. Use one instance per directory. */
class ScheduledTaskStore(private val directory: Path) {
    @Synchronized
    fun list(): List<ScheduledTask> {
        if (!Files.isDirectory(directory)) return emptyList()
        return Files.newDirectoryStream(directory, "*.json").use { files ->
            files.mapNotNull(::read).sortedWith(compareBy<ScheduledTask> { it.nextRunAt ?: Long.MAX_VALUE }.thenBy { it.createdAt })
        }
    }

    @Synchronized
    fun get(id: String): ScheduledTask? = read(path(id))

    @Synchronized
    fun create(task: ScheduledTask, now: Long): ScheduledTask {
        require(get(task.id) == null) { "schedule already exists" }
        require(list().size < 100) { "at most 100 scheduled plans are supported" }
        val next = requireNotNull(ScheduleCalculator.nextAfter(task.schedule, now)) { "choose a future time" }
        return write(task.copy(nextRunAt = next.takeIf { task.enabled }))
    }

    @Synchronized
    fun replacePlans(plans: List<ScheduledTask>) {
        val ids = plans.mapTo(hashSetOf()) { it.id }
        plans.forEach { write(it) }; list().filterNot { it.id in ids }.forEach { delete(it.id) }
    }

    @Synchronized
    fun importLegacy(task: ScheduledTask) {
        if (get(task.id) == null) write(task)
    }

    @Synchronized
    fun edit(id: String, title: String, goal: String, schedule: TaskSchedule, condition: ScheduledCondition?, now: Long): ScheduledTask {
        val task = requireTask(id)
        require(task.pending == null) { "wait for this run to finish before editing" }
        val next = if (schedule == task.schedule) task.nextRunAt else {
            requireNotNull(ScheduleCalculator.nextAfter(schedule, now)) { "choose a future time" }
        }
        val enabled = task.enabled || (schedule != task.schedule && task.schedule is TaskSchedule.Once && task.lastRunAt != null)
        return write(task.copy(title = title, goal = goal, schedule = schedule, condition = condition,
            enabled = enabled, nextRunAt = next.takeIf { enabled },
            lastObservedValue = task.lastObservedValue.takeIf { condition == task.condition }))
    }

    @Synchronized
    fun setEnabled(id: String, enabled: Boolean, now: Long): ScheduledTask {
        val task = requireTask(id)
        if (task.enabled == enabled) return task
        val next = if (enabled) requireNotNull(ScheduleCalculator.nextAfter(task.schedule, now)) { "edit the time before resuming this plan" } else null
        return write(task.copy(enabled = enabled, nextRunAt = next))
    }

    @Synchronized
    fun delete(id: String): Boolean = Files.deleteIfExists(path(id))

    @Synchronized
    fun advancePastPause(now: Long) {
        for (task in list()) {
            if (!task.enabled || task.pending != null || (task.nextRunAt ?: continue) > now) continue
            val next = ScheduleCalculator.nextAfter(task.schedule, now)
            write(task.copy(nextRunAt = next, enabled = next != null))
        }
    }

    @Synchronized
    fun claimDue(now: Long, paused: Boolean = false): List<ScheduledTask> = if (paused) emptyList() else list().mapNotNull { task ->
        val dueAt = task.nextRunAt ?: return@mapNotNull null
        if (!task.enabled || task.pending != null || dueAt > now) return@mapNotNull null
        val next = ScheduleCalculator.nextAfter(task.schedule, now)
        write(queued(task, dueAt).copy(nextRunAt = next, enabled = next != null))
    }

    @Synchronized
    fun runNow(id: String, now: Long): ScheduledTask {
        val task = requireTask(id)
        require(task.pending == null) { "this plan already has a queued or running window" }
        return write(queued(task, now, userInitiated = true))
    }

    @Synchronized
    fun start(id: String, windowId: String, now: Long): ScheduledTask? {
        val task = get(id) ?: return null
        val pending = task.pending ?: return null
        if (pending.id != windowId || pending.startedAt != null) return null
        return write(task.copy(pending = pending.copy(startedAt = now), lastRunAt = now, lastOutcome = ScheduledOutcome.RUNNING))
    }

    @Synchronized
    fun observe(id: String, windowId: String, decision: ConditionTriggerPolicy.Decision): ScheduledTask? {
        val task = get(id)?.takeIf { it.pending?.id == windowId } ?: return null
        return write(task.copy(lastObservedValue = decision.observedValue, notifiedTodayCount = decision.todayCount))
    }

    @Synchronized
    fun finish(id: String, windowId: String, now: Long, outcome: ScheduledOutcome, summary: String?, notified: Boolean = false): ScheduledTask? {
        val task = get(id)?.takeIf { it.pending?.id == windowId } ?: return null
        val zone = when (val schedule = task.schedule) {
            is TaskSchedule.Daily -> schedule.zone
            is TaskSchedule.Weekly -> schedule.zone
            else -> ZoneId.systemDefault()
        }
        val next = task.nextRunAt?.let { due ->
            if (due <= now && task.schedule !is TaskSchedule.Once) ScheduleCalculator.nextAfter(task.schedule, now) else due
        }
        return write(task.copy(nextRunAt = next, pending = null, lastRunAt = task.pending?.startedAt ?: now,
            lastOutcome = outcome, lastSummary = summary?.take(1000),
            lastNotifiedAt = if (notified) now else task.lastNotifiedAt,
            notifiedTodayCount = ConditionTriggerPolicy.notificationCount(task, now, zone) + if (notified) 1 else 0))
    }

    @Synchronized
    fun recoverInterrupted(now: Long) {
        list().forEach { task ->
            val pending = task.pending ?: return@forEach
            if (pending.startedAt != null) {
                finish(task.id, pending.id, now, ScheduledOutcome.INTERRUPTED, "应用在执行期间关闭，未自动重跑")
            }
        }
    }

    private fun queued(task: ScheduledTask, dueAt: Long, userInitiated: Boolean = false) = task.copy(
        pending = ScheduledWindow(UUID.randomUUID().toString(), dueAt, userInitiated = userInitiated), lastOutcome = ScheduledOutcome.QUEUED, lastSummary = null,
    )

    private fun requireTask(id: String) = requireNotNull(get(id)) { "scheduled plan not found" }

    private fun path(id: String): Path {
        require(id.matches(ScheduledTask.ID_PATTERN)) { "invalid schedule id" }
        return directory.resolve("$id.json")
    }

    private fun read(file: Path): ScheduledTask? {
        if (!Files.isRegularFile(file)) return null
        val source = file.toFile().readText()
        return try {
            val task = ScheduledTaskJson.decode(Json.parseToJsonElement(source).jsonObject)
            require(file == path(task.id)) { "schedule file identity mismatch" }
            task
        } catch (_: RuntimeException) {
            StorageMigrator.quarantineCorruptFile(file)
            null
        }
    }

    private fun write(task: ScheduledTask): ScheduledTask {
        StorageMigrator.atomicWriteBytes(path(task.id), ScheduledTaskJson.encode(task).toString().toByteArray(),
            tempPrefix = ".scheduled-", requireAtomicMove = true)
        return task
    }
}

object ScheduledTaskJson {
    fun decodeSchedule(row: JsonObject, now: Long, defaultZone: ZoneId): TaskSchedule {
        fun time() = LocalTime.parse(row.string("time"))
        fun zone() = row.optionalString("zone")?.let(ZoneId::of) ?: defaultZone
        return when (row.string("type")) {
            "once" -> TaskSchedule.Once(row.number("at"))
            "daily" -> TaskSchedule.Daily(time(), zone())
            "weekly" -> TaskSchedule.Weekly(time(), zone(), row.getValue("weekdays").jsonArray.map {
                DayOfWeek.of(requireNotNull(it.jsonPrimitive.intOrNull) { "weekdays must use ISO numbers 1–7" })
            }.toSet())
            "interval" -> TaskSchedule.Interval(row.integer("intervalMinutes"), row.optionalNumber("anchorAt") ?: Math.addExact(now, row.integer("intervalMinutes") * 60_000L))
            else -> throw IllegalArgumentException("schedule type must be once, daily, weekly, or interval")
        }
    }

    fun encodeSchedule(schedule: TaskSchedule): JsonObject = buildJsonObject {
        when (schedule) {
            is TaskSchedule.Once -> { put("type", "once"); put("at", schedule.at) }
            is TaskSchedule.Daily -> {
                put("type", "daily")
                put("time", schedule.time.toString())
                put("zone", schedule.zone.id)
            }
            is TaskSchedule.Weekly -> {
                put("type", "weekly")
                put("time", schedule.time.toString())
                put("zone", schedule.zone.id)
                put("weekdays", JsonArray(schedule.days.sorted().map { JsonPrimitive(it.value) }))
            }
            is TaskSchedule.Interval -> {
                put("type", "interval")
                put("intervalMinutes", schedule.minutes)
                put("anchorAt", schedule.anchorAt)
            }
        }
    }

    fun decodeCondition(row: JsonObject): ScheduledCondition = ScheduledCondition(
        row.optionalString("workspacePath"), ConditionOperator.valueOf(row.string("operator").uppercase()),
        row.optionalString("operand") ?: "", row.optionalInteger("cooldownMinutes") ?: 60,
        row.optionalInteger("maxNotificationsPerDay") ?: 3,
        row.optionalString("publicUrl"), row.optionalString("jsonField"),
    )

    private fun encodeCondition(condition: ScheduledCondition) = buildJsonObject {
        put("workspacePath", condition.workspacePath)
        put("publicUrl", condition.publicUrl)
        put("jsonField", condition.jsonField)
        put("operator", condition.operator.name.lowercase())
        put("operand", condition.operand)
        put("cooldownMinutes", condition.cooldownMinutes)
        put("maxNotificationsPerDay", condition.maxNotificationsPerDay)
    }

    fun encode(task: ScheduledTask): JsonObject = buildJsonObject {
        put("id", task.id)
        put("title", task.title)
        put("goal", task.goal)
        put("threadId", task.threadId)
        put("schedule", encodeSchedule(task.schedule))
        put("createdAt", task.createdAt)
        put("kind", task.kind.name.lowercase())
        put("legacySkillSlug", task.legacySkillSlug)
        task.condition?.let { put("condition", encodeCondition(it)) }
        put("enabled", task.enabled)
        put("nextRunAt", task.nextRunAt)
        task.pending?.let { pending ->
            putJsonObject("pending") {
                put("id", pending.id)
                put("dueAt", pending.dueAt)
                put("startedAt", pending.startedAt)
                put("userInitiated", pending.userInitiated)
            }
        }
        put("lastRunAt", task.lastRunAt)
        put("lastOutcome", task.lastOutcome?.name?.lowercase())
        put("lastSummary", task.lastSummary)
        put("lastObservedValue", task.lastObservedValue)
        put("lastNotifiedAt", task.lastNotifiedAt)
        put("notifiedTodayCount", task.notifiedTodayCount)
    }

    fun decode(row: JsonObject): ScheduledTask = ScheduledTask(
        id = row.string("id"), title = row.string("title"), goal = row.string("goal"), threadId = row.optionalString("threadId"),
        schedule = decodeSchedule(row.getValue("schedule").jsonObject, row.number("createdAt"), ZoneId.systemDefault()),
        createdAt = row.number("createdAt"), kind = ScheduledTaskKind.valueOf(row.string("kind").uppercase()),
        legacySkillSlug = row.optionalString("legacySkillSlug"),
        condition = row["condition"]?.jsonObject?.let(::decodeCondition), enabled = row.getValue("enabled").jsonPrimitive.boolean,
        nextRunAt = row.optionalNumber("nextRunAt"), pending = row["pending"]?.jsonObject?.let {
            ScheduledWindow(it.string("id"), it.number("dueAt"), it.optionalNumber("startedAt"), it["userInitiated"]?.jsonPrimitive?.boolean ?: false)
        },
        lastRunAt = row.optionalNumber("lastRunAt"), lastOutcome = row.optionalString("lastOutcome")?.let { ScheduledOutcome.valueOf(it.uppercase()) },
        lastSummary = row.optionalString("lastSummary"), lastObservedValue = row.optionalString("lastObservedValue"),
        lastNotifiedAt = row.optionalNumber("lastNotifiedAt"), notifiedTodayCount = row.integer("notifiedTodayCount"),
    )

    private fun JsonObject.optionalString(key: String) = get(key)?.jsonPrimitive?.contentOrNull
    private fun JsonObject.string(key: String) = requireNotNull(optionalString(key)) { "$key is required" }
    private fun JsonObject.optionalNumber(key: String) = optionalString(key)?.toLong()
    private fun JsonObject.number(key: String) = string(key).toLong()
    private fun JsonObject.optionalInteger(key: String) = optionalString(key)?.toInt()
    private fun JsonObject.integer(key: String) = string(key).toInt()
}
