package com.dshpocket.agent.core

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId

object ScheduleCalculator {
    /** Returns the first strictly future occurrence. Late alarms claim one slot and use this to skip the rest. */
    fun nextAfter(schedule: TaskSchedule, after: Long): Long? = when (schedule) {
        is TaskSchedule.Once -> schedule.at.takeIf { it > after }
        is TaskSchedule.Daily -> nextCalendar(after, schedule.zone, schedule.time, DayOfWeek.values().toSet())
        is TaskSchedule.Weekly -> nextCalendar(after, schedule.zone, schedule.time, schedule.days)
        is TaskSchedule.Interval -> {
            val period = schedule.minutes * 60_000L
            if (after < schedule.anchorAt) schedule.anchorAt
            else Math.addExact(after, period - (after - schedule.anchorAt) % period)
        }
    }

    private fun nextCalendar(after: Long, zone: ZoneId, time: LocalTime, days: Set<DayOfWeek>): Long {
        val date = Instant.ofEpochMilli(after).atZone(zone).toLocalDate()
        // atZone advances through a spring gap and uses the earlier offset in a fall overlap.
        return (0L..7L).asSequence()
            .map(date::plusDays)
            .filter { it.dayOfWeek in days }
            .map { it.atTime(time).atZone(zone).toInstant().toEpochMilli() }
            .first { it > after }
    }
}
