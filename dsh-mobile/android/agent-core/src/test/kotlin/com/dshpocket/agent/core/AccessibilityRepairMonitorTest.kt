package com.dshpocket.agent.core

import com.dshpocket.agent.core.AccessibilityRepairMonitor.Observation
import com.dshpocket.agent.core.AccessibilityRepairMonitor.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AccessibilityRepairMonitorTest {
    private class Fixture {
        var time = 0L
        var observation = Observation.CONNECTED
        var reads = 0
        var recoveries = 0
        var pending: Pair<Runnable, Long>? = null
        val monitor = AccessibilityRepairMonitor(
            now = { time },
            schedule = { task, delay ->
                check(pending == null)
                pending = task to (time + delay)
            },
            cancel = { task -> if (pending?.first === task) pending = null },
            observe = { reads++; observation },
            recover = { recoveries++ },
        )

        fun signal(value: Observation) {
            observation = value
            monitor.recheck()
        }

        fun advance(ms: Long) {
            val until = time + ms
            while (true) {
                val (task, due) = pending ?: break
                if (due > until) break
                time = due
                pending = null
                task.run()
            }
            time = until
        }
    }

    @Test fun repeatedSettingsChangesKeepOneBoundedRecoveryEpisode() {
        val fixture = Fixture()
        fixture.monitor.setEnabled(true)
        repeat(8) { fixture.signal(Observation.AUTHORIZED) }
        fixture.advance(2_999)
        assertEquals(0, fixture.recoveries)
        fixture.advance(1)
        repeat(8) { fixture.signal(Observation.AUTHORIZED) }
        fixture.advance(2_000)
        fixture.advance(90_000)
        assertEquals(2, fixture.recoveries)
        assertEquals(State.GAVE_UP, fixture.monitor.status.state)
    }

    @Test fun periodicCheckFindsADropWithoutAnObserverEvent() {
        val fixture = Fixture()
        fixture.monitor.setEnabled(true)
        fixture.observation = Observation.AUTHORIZED
        fixture.advance(44_999)
        assertEquals(1, fixture.reads)
        fixture.advance(1)
        assertEquals(State.RECONNECT, fixture.monitor.status.state)
        fixture.advance(3_000)
        assertEquals(1, fixture.recoveries)
        fixture.signal(Observation.CONNECTED)
        fixture.advance(90_000)
        assertEquals(State.NONE, fixture.monitor.status.state)
        assertEquals(1, fixture.recoveries)
        fixture.signal(Observation.AUTHORIZED)
        fixture.advance(3_000)
        assertEquals(2, fixture.recoveries)
    }

    @Test fun revokedOrUnreadableGrantCancelsThePendingAttempt() {
        val fixture = Fixture()
        fixture.monitor.setEnabled(true)
        fixture.signal(Observation.AUTHORIZED)
        fixture.advance(2_999)
        fixture.observation = Observation.NEEDS_CONFIRMATION
        fixture.advance(1)
        assertEquals(State.USER_CONFIRMATION, fixture.monitor.status.state)
        fixture.advance(90_000)
        assertEquals(0, fixture.recoveries)
        fixture.signal(Observation.AUTHORIZED)
        fixture.advance(2_999)
        assertEquals(0, fixture.recoveries)
        fixture.advance(1)
        assertEquals(1, fixture.recoveries)
    }

    @Test fun disableStopsObserverAndTimerWorkUntilExplicitlyEnabledAgain() {
        val fixture = Fixture()
        fixture.monitor.setEnabled(true)
        fixture.signal(Observation.AUTHORIZED)
        fixture.monitor.setEnabled(false)
        val reads = fixture.reads
        fixture.signal(Observation.AUTHORIZED)
        fixture.advance(90_000)
        assertEquals(reads, fixture.reads)
        assertNull(fixture.pending)
        assertEquals(State.DISABLED, fixture.monitor.status.state)
        fixture.monitor.setEnabled(true)
        fixture.advance(3_000)
        assertEquals(1, fixture.recoveries)
    }

    @Test fun protectedScreensAndDisconnectedShellDeferRecovery() {
        val fixture = Fixture()
        fixture.monitor.setEnabled(true)
        fixture.signal(Observation.AUTHORIZED)
        fixture.signal(Observation.PROTECTED)
        fixture.advance(60_000)
        assertEquals(0, fixture.recoveries)
        assertEquals(State.PROTECTED, fixture.monitor.status.state)
        fixture.signal(Observation.SHELL_DISCONNECTED)
        fixture.advance(90_000)
        assertEquals(0, fixture.recoveries)
        assertEquals(State.SHELL_DISCONNECTED, fixture.monitor.status.state)
        fixture.signal(Observation.AUTHORIZED)
        assertEquals(1, fixture.recoveries)
    }
}
