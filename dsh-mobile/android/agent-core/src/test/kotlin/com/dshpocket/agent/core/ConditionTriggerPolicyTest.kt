package com.dshpocket.agent.core

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class ConditionTriggerPolicyTest {
    private val zone = ZoneId.of("UTC")
    private val now = Instant.parse("2026-12-02T12:00:00Z").toEpochMilli()

    private fun task(operator: ConditionOperator, operand: String = "") = ScheduledTask(
        "weather", "Check status", "Report status", "thread", TaskSchedule.Once(now), now - 60_000L,
        condition = ScheduledCondition("status.txt", operator, operand, cooldownMinutes = 10, maxNotificationsPerDay = 1),
    )

    @Test fun comparesStrictNumericThresholdAndRejectsMalformedInput() {
        val plan = task(ConditionOperator.ABOVE, "20")
        assertEquals(ScheduledOutcome.CONDITION_NOT_MET, ConditionTriggerPolicy.evaluate(plan, " 20 ", now, zone).outcome)
        assertTrue(ConditionTriggerPolicy.evaluate(plan, "20.01", now, zone).allowed)
        assertTrue(ConditionTriggerPolicy.evaluate(task(ConditionOperator.BELOW, "20"), "19", now, zone).allowed)
        assertThrows(IllegalArgumentException::class.java) { ConditionTriggerPolicy.evaluate(plan, "20 dollars", now, zone) }
    }

    @Test fun keywordAndChangedRulesRecordAnObservationEvenWhenQuiet() {
        val weather = task(ConditionOperator.CONTAINS, "rain")
        val quiet = ConditionTriggerPolicy.evaluate(weather, "sunny", now, zone)
        assertFalse(quiet.allowed)
        assertEquals("sunny", quiet.observedValue)
        assertTrue(ConditionTriggerPolicy.evaluate(weather, " Heavy\nRAIN ", now, zone).allowed)
        val changed = task(ConditionOperator.CHANGED)
        assertFalse(ConditionTriggerPolicy.evaluate(changed, "first", now, zone).allowed)
        assertFalse(ConditionTriggerPolicy.evaluate(changed.copy(lastObservedValue = "first"), " first ", now, zone).allowed)
        assertTrue(ConditionTriggerPolicy.evaluate(changed.copy(lastObservedValue = "first"), "second", now, zone).allowed)
    }

    @Test fun cooldownAndLocalDateLimitApplyIndependently() {
        val plan = task(ConditionOperator.CONTAINS, "rain").copy(lastNotifiedAt = now, notifiedTodayCount = 1)
        assertEquals(ScheduledOutcome.COOLDOWN, ConditionTriggerPolicy.evaluate(plan, "rain", now + 599_999, zone).outcome)
        assertEquals(ScheduledOutcome.DAILY_LIMIT, ConditionTriggerPolicy.evaluate(plan, "rain", now + 600_000, zone).outcome)
        assertTrue(ConditionTriggerPolicy.evaluate(plan, "rain", now + 86_400_000, zone).allowed)
        val midnight = Instant.parse("2026-12-02T16:00:00Z").toEpochMilli()
        val taipei = ZoneId.of("Asia/Taipei")
        val earlier = plan.copy(lastNotifiedAt = midnight - 600_000)
        assertEquals(0, ConditionTriggerPolicy.evaluate(earlier, "rain", midnight, taipei).todayCount)
    }
}
