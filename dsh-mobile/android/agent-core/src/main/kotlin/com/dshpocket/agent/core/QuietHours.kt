package com.dshpocket.agent.core

import java.time.LocalTime

data class QuietHours(val enabled: Boolean = false, val start: LocalTime = LocalTime.of(23, 0), val end: LocalTime = LocalTime.of(7, 0)) {
    /** Half-open local-time interval. Equal endpoints cover the whole day. */
    fun silenceScheduledResult(now: LocalTime, userInitiated: Boolean): Boolean {
        if (!enabled || userInitiated) return false
        return if (start < end) now >= start && now < end else now >= start || now < end
    }
}
