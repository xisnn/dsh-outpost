package com.dshpocket.agent.core

import java.time.Instant
import java.time.ZoneId

enum class ConditionOperator { ABOVE, BELOW, CONTAINS, CHANGED }

data class ScheduledCondition(
    val workspacePath: String?,
    val operator: ConditionOperator,
    val operand: String = "",
    val cooldownMinutes: Int = 60,
    val maxNotificationsPerDay: Int = 3,
    val publicUrl: String? = null,
    val jsonField: String? = null,
) {
    init {
        require((workspacePath == null) != (publicUrl == null)) { "condition requires one workspace file or public HTTPS endpoint" }
        require(workspacePath == null || workspacePath.isNotBlank() && workspacePath.length <= 240) { "invalid workspace file path" }
        require(publicUrl == null || publicUrl.startsWith("https://") && publicUrl.length <= 2048) { "condition URL must use HTTPS" }
        require(jsonField == null || publicUrl != null && jsonField.length <= 128 &&
            jsonField.split('.').all { it.matches(Regex("[A-Za-z0-9_-]+")) }) { "invalid JSON field path" }
        require(operand.length <= 240) { "condition value is too long" }
        when (operator) {
            ConditionOperator.ABOVE, ConditionOperator.BELOW ->
                require(operand.toBigDecimalOrNull() != null) { "condition requires a numeric threshold" }
            ConditionOperator.CONTAINS -> require(operand.isNotBlank()) { "condition requires a keyword" }
            ConditionOperator.CHANGED -> Unit
        }
        require(cooldownMinutes in 0..10_080) { "cooldownMinutes must be between 0 and 10080" }
        require(maxNotificationsPerDay in 1..24) { "maxNotificationsPerDay must be between 1 and 24" }
    }
}

object ConditionTriggerPolicy {
    data class Decision(val allowed: Boolean, val outcome: ScheduledOutcome?, val observedValue: String, val todayCount: Int)

    fun evaluate(task: ScheduledTask, rawValue: String, now: Long, zone: ZoneId): Decision {
        val condition = requireNotNull(task.condition)
        val value = rawValue.trim().replace(Regex("""\s+"""), " ")
        require(value.length <= 4096) { "observe a short value or select a JSON field" }
        val count = notificationCount(task, now, zone)
        val met = when (condition.operator) {
            ConditionOperator.ABOVE -> numeric(value) > condition.operand.toBigDecimal()
            ConditionOperator.BELOW -> numeric(value) < condition.operand.toBigDecimal()
            ConditionOperator.CONTAINS -> value.contains(condition.operand, ignoreCase = true)
            ConditionOperator.CHANGED -> task.lastObservedValue != null && value != task.lastObservedValue
        }
        val outcome = when {
            !met -> ScheduledOutcome.CONDITION_NOT_MET
            task.lastNotifiedAt != null && now - task.lastNotifiedAt < condition.cooldownMinutes * 60_000L -> ScheduledOutcome.COOLDOWN
            count >= condition.maxNotificationsPerDay -> ScheduledOutcome.DAILY_LIMIT
            else -> null
        }
        return Decision(outcome == null, outcome, value, count)
    }

    fun notificationCount(task: ScheduledTask, now: Long, zone: ZoneId): Int {
        val last = task.lastNotifiedAt ?: return 0
        return if (Instant.ofEpochMilli(last).atZone(zone).toLocalDate() == Instant.ofEpochMilli(now).atZone(zone).toLocalDate()) {
            task.notifiedTodayCount
        } else 0
    }

    private fun numeric(value: String) = requireNotNull(value.toBigDecimalOrNull()) { "observed file does not contain a single number" }
}
