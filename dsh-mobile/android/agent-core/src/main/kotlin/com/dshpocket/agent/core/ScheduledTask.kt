package com.dshpocket.agent.core

import java.time.DayOfWeek
import java.time.LocalTime
import java.time.ZoneId

sealed interface TaskSchedule {
    data class Once(val at: Long) : TaskSchedule {
        init { require(at > 0) { "at must be an epoch timestamp in milliseconds" } }
    }

    data class Daily(val time: LocalTime, val zone: ZoneId) : TaskSchedule

    data class Weekly(val time: LocalTime, val zone: ZoneId, val days: Set<DayOfWeek>) : TaskSchedule {
        init { require(days.isNotEmpty()) { "weekly requires at least one weekday" } }
    }

    data class Interval(val minutes: Int, val anchorAt: Long) : TaskSchedule {
        init {
            require(minutes in MIN_INTERVAL_MINUTES..MAX_INTERVAL_MINUTES) {
                "intervalMinutes must be between $MIN_INTERVAL_MINUTES and $MAX_INTERVAL_MINUTES"
            }
            require(anchorAt > 0) { "interval anchor must be a positive timestamp" }
        }
    }

    companion object {
        const val MIN_INTERVAL_MINUTES = 15
        const val MAX_INTERVAL_MINUTES = 525_600
    }
}

enum class ScheduledTaskKind { TASK, REMINDER }

enum class ScheduledOutcome {
    QUEUED, RUNNING, COMPLETED, FAILED, INTERRUPTED, CONDITION_NOT_MET, COOLDOWN, DAILY_LIMIT,
}

data class ScheduledWindow(val id: String, val dueAt: Long, val startedAt: Long? = null, val userInitiated: Boolean = false)

data class ScheduledTask(
    val id: String,
    val title: String,
    val goal: String,
    val threadId: String?,
    val schedule: TaskSchedule,
    val createdAt: Long,
    val kind: ScheduledTaskKind = ScheduledTaskKind.TASK,
    val legacySkillSlug: String? = null,
    val condition: ScheduledCondition? = null,
    val enabled: Boolean = true,
    val nextRunAt: Long? = null,
    val pending: ScheduledWindow? = null,
    val lastRunAt: Long? = null,
    val lastOutcome: ScheduledOutcome? = null,
    val lastSummary: String? = null,
    val lastObservedValue: String? = null,
    val lastNotifiedAt: Long? = null,
    val notifiedTodayCount: Int = 0,
) {
    init {
        require(id.matches(ID_PATTERN)) { "invalid schedule id" }
        require(title.isNotBlank() && title.length <= 120) { "title must be 1–120 characters" }
        require(goal.length <= 4000 && (goal.isNotBlank() || kind == ScheduledTaskKind.REMINDER)) {
            "goal must be 1–4000 characters for a task"
        }
        require(kind != ScheduledTaskKind.TASK || !threadId.isNullOrBlank()) { "task requires a conversation" }
        require(kind != ScheduledTaskKind.REMINDER || condition == null) { "fixed reminders cannot have conditions" }
    }

    companion object {
        internal val ID_PATTERN = Regex("[A-Za-z0-9_-]{1,80}")
    }
}
