package com.dshpocket.agent.core

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class ScheduleCalculatorTest {
    private fun ms(value: String) = Instant.parse(value).toEpochMilli()

    @Test fun onceUsesOnlyItsFutureWindow() {
        val at = ms("2026-12-03T01:00:00Z")
        assertEquals(at, ScheduleCalculator.nextAfter(TaskSchedule.Once(at), at - 1))
        assertNull(ScheduleCalculator.nextAfter(TaskSchedule.Once(at), at))
    }

    @Test fun dailyAdvancesAcrossDayBoundaryInItsZone() {
        val daily = TaskSchedule.Daily(LocalTime.of(9, 0), ZoneId.of("Asia/Taipei"))
        assertEquals(ms("2026-12-03T01:00:00Z"), ScheduleCalculator.nextAfter(daily, ms("2026-12-02T01:00:00Z")))
    }

    @Test fun weeklySelectsTheNextConfiguredDayIncludingAcrossWeeks() {
        val weekly = TaskSchedule.Weekly(LocalTime.NOON, ZoneId.of("UTC"), setOf(DayOfWeek.MONDAY, DayOfWeek.FRIDAY))
        assertEquals(ms("2026-12-04T12:00:00Z"), ScheduleCalculator.nextAfter(weekly, ms("2026-12-02T00:00:00Z")))
        assertEquals(ms("2026-12-07T12:00:00Z"), ScheduleCalculator.nextAfter(weekly, ms("2026-12-04T12:00:00Z")))
    }

    @Test fun daylightSavingGapAdvancesAndOverlapFiresOnce() {
        val zone = ZoneId.of("America/New_York")
        val gap = TaskSchedule.Daily(LocalTime.of(2, 30), zone)
        val overlap = TaskSchedule.Daily(LocalTime.of(1, 30), zone)
        assertEquals(ms("2026-03-08T07:30:00Z"), ScheduleCalculator.nextAfter(gap, ms("2026-03-08T00:00:00Z")))
        assertEquals(ms("2026-11-01T05:30:00Z"), ScheduleCalculator.nextAfter(overlap, ms("2026-11-01T00:00:00Z")))
        assertEquals(ms("2026-11-02T06:30:00Z"), ScheduleCalculator.nextAfter(overlap, ms("2026-11-01T05:30:00Z")))
    }

    @Test fun intervalKeepsItsAnchorAndSkipsOverdueWindows() {
        val anchor = ms("2026-12-02T00:00:00Z")
        val interval = TaskSchedule.Interval(15, anchor)
        assertEquals(anchor, ScheduleCalculator.nextAfter(interval, anchor - 1))
        assertEquals(ms("2026-12-03T05:30:00Z"), ScheduleCalculator.nextAfter(interval, ms("2026-12-03T05:16:00Z")))
        assertThrows(IllegalArgumentException::class.java) { TaskSchedule.Interval(14, anchor) }
        assertThrows(IllegalArgumentException::class.java) { TaskSchedule.Weekly(LocalTime.NOON, ZoneId.of("UTC"), emptySet()) }
    }
}
