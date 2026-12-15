package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class DemonstrationRecorderTest {
    private val pkg = "org.example.reader"
    private val own = "com.dshpocket"
    private val blocked = mutableSetOf("org.example.blocked")
    private val recorder = DemonstrationRecorder(own) { it !in blocked }

    private fun event(action: DemonstrationAction, at: Long, target: String = "Favorites", packageName: String = pkg) =
        DemonstrationEvent(action, packageName, target, at)

    @Test fun mergesOnlyConsecutiveSameTargetAndBalancesDistinctActions() {
        recorder.record(event(DemonstrationAction.SCROLL, 0, "List"))
        recorder.record(event(DemonstrationAction.SCROLL, 500, "List"))
        recorder.record(event(DemonstrationAction.INPUT, 600, "Search").copy(targetId = "search"))
        recorder.record(event(DemonstrationAction.INPUT, 900, "Find").copy(targetId = "search"))
        recorder.record(event(DemonstrationAction.CLICK, 1000))
        recorder.record(event(DemonstrationAction.CLICK, 1020))
        recorder.record(event(DemonstrationAction.CLICK, 1421))
        recorder.record(event(DemonstrationAction.LONG_CLICK, 1440))
        recorder.record(event(DemonstrationAction.LONG_CLICK, 1500))
        assertEquals(listOf("List", "Search", "Favorites", "Favorites", "Favorites", "Favorites"), recorder.finish().map { it.target })
        assertTrue(recorder.finish().isEmpty())
    }

    @Test fun rejectsOwnPaymentBlockedPasswordSecretAndCoordinateEvents() {
        val event = event(DemonstrationAction.CLICK, 100)
        listOf(event.copy(packageName = own), event.copy(packageName = "org.example.blocked"),
            event.copy(packageName = "com.eg.android.AlipayGphone"), event.copy(isPassword = true),
            event.copy(sensitive = true), event.copy(target = "Verify 758291"), event.copy(target = "4111 1111 1111 1111"),
            event.copy(target = "tap (100, 200)"), event.copy(targetId = "password_field"),
        ).forEach(recorder::record)
        assertTrue(recorder.finish().isEmpty())
    }

    @Test fun pauseAndLiveAppAccessPreventStorage() {
        recorder.record(event(DemonstrationAction.CLICK, 100))
        recorder.pause(true)
        recorder.record(event(DemonstrationAction.CLICK, 150, "Ignored"))
        recorder.pause(false)
        recorder.record(event(DemonstrationAction.CLICK, 160))
        assertEquals(2, recorder.finish().size)
        recorder.record(event(DemonstrationAction.OPEN, 200))
        blocked.add(pkg)
        assertTrue(recorder.finish().isEmpty())
    }

    @Test fun abortClearsTrajectoryAndRecordingIsBounded() {
        repeat(100) { recorder.record(event(DemonstrationAction.CLICK, it * 500L)) }
        assertEquals(DemonstrationRecorder.MAX_STEPS, recorder.finish().size)
        recorder.record(event(DemonstrationAction.CLICK, 20))
        recorder.clear()
        assertTrue(recorder.finish().isEmpty())
    }
}
