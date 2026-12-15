package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

class PhoneSeatSchedulerTest {
    private fun PhoneSeatScheduler.waitFor(run: String, holder: String) {
        val limit = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
        while (holderThread(run) != holder && System.nanoTime() < limit) Thread.yield()
        assertEquals(holder, holderThread(run))
    }

    private fun asyncSeat(block: () -> Boolean) = FutureTask(block).also { Thread(it).apply { isDaemon = true }.start() }

    @Test fun chatRunsAreIndependentUntilTheFirstPhoneCall() {
        val scheduler = PhoneSeatScheduler(maxRuns = 2)
        assertEquals(PhoneSeatScheduler.Admission.STARTED, scheduler.start("A", "1"))
        assertEquals(PhoneSeatScheduler.Admission.SAME_THREAD, scheduler.start("A", "2"))
        assertEquals(PhoneSeatScheduler.Admission.STARTED, scheduler.start("B", "3"))
        assertEquals(PhoneSeatScheduler.Admission.FULL, scheduler.start("C", "4"))
        assertFalse(scheduler.owns("1")); assertTrue(scheduler.acquire("3")); assertNull(scheduler.holderThread("3"))
        scheduler.finish("1"); assertTrue(scheduler.owns("3"))
        assertEquals(PhoneSeatScheduler.Admission.STARTED, scheduler.start("A", "2"))
    }

    @Test fun waitersAcquireInArrivalOrderAfterTerminalRelease() {
        val scheduler = PhoneSeatScheduler()
        for (id in listOf("A", "B", "C")) scheduler.start(id, id)
        scheduler.acquire("A")
        val second = asyncSeat { scheduler.acquire("B") }; scheduler.waitFor("B", "A")
        val third = asyncSeat { scheduler.acquire("C") }; scheduler.waitFor("C", "A")
        scheduler.finish("A"); assertTrue(second.get(3, TimeUnit.SECONDS)); scheduler.waitFor("C", "B")
        scheduler.finish("B"); assertTrue(third.get(3, TimeUnit.SECONDS)); assertTrue(scheduler.owns("C"))
    }

    @Test fun cancellingWaiterDoesNotReleaseHolderOrBlockNext() {
        val scheduler = PhoneSeatScheduler()
        for (id in listOf("A", "B", "C")) scheduler.start(id, id)
        scheduler.acquire("A")
        val second = asyncSeat { scheduler.acquire("B") }; scheduler.waitFor("B", "A")
        scheduler.cancel("B"); assertFalse(second.get(3, TimeUnit.SECONDS)); assertFalse(scheduler.acquire("B"))
        scheduler.cancel("A"); assertTrue(scheduler.owns("A"))
        assertFalse(scheduler.acquire("C", timeoutMs = 1)); scheduler.finish("A"); assertTrue(scheduler.acquire("C"))
    }

    @Test fun independentScreensRequireIndependentPackages() {
        val scheduler = PhoneSeatScheduler(seats = 2)
        for (id in listOf("A", "B", "C")) scheduler.start(id, id)
        assertTrue(scheduler.acquire("A", "main", "calendar")); assertTrue(scheduler.acquire("A", "main", "calendar"))
        assertFalse(scheduler.acquire("B", "second", "calendar", 0)); assertFalse(scheduler.acquire("B", "main", "mail", 0))
        assertFalse(scheduler.acquire("B", "second", null, 0)); assertTrue(scheduler.acquire("B", "second", "mail"))
        assertFalse(scheduler.acquire("C", "third", "notes", 0)); assertFalse(scheduler.acquire("A", "main", "mail"))
        scheduler.finish("A"); scheduler.finish("B"); assertTrue(scheduler.acquire("C", "third"))
    }

    @Test fun steerWakesQueuedWorkWithoutDroppingItsAdmission() {
        val scheduler = PhoneSeatScheduler(seats = 2)
        for (id in listOf("A", "B", "C")) scheduler.start(id, id)
        assertTrue(scheduler.acquire("A", "main", "clock"))
        val steer = java.util.concurrent.atomic.AtomicBoolean()
        val second = asyncSeat { scheduler.acquire("B", "second", "clock", superseded = steer::get) }
        scheduler.waitFor("B", "A")
        val third = asyncSeat { scheduler.acquire("C", "third", "notes") }; scheduler.waitFor("C", "A")
        steer.set(true); scheduler.directionChanged(); assertFalse(second.get(3, TimeUnit.SECONDS))
        assertTrue(third.get(3, TimeUnit.SECONDS)); assertTrue(scheduler.owns("A"))
        scheduler.finish("A"); scheduler.finish("C")
        assertTrue(scheduler.acquire("B")); scheduler.start("D", "D")
        assertFalse(scheduler.acquire("D", "other", "mail", 0))
        assertEquals(4, scheduler.maxRuns)
    }

    @Test fun failedWorkReleasesInFinally() {
        val scheduler = PhoneSeatScheduler(); scheduler.start("A", "1"); scheduler.start("B", "2")
        assertThrows(IllegalStateException::class.java) {
            try { assertTrue(scheduler.acquire("1")); error("tool failure") } finally { scheduler.finish("1") }
        }
        assertFalse(scheduler.acquire("1")); assertTrue(scheduler.acquire("2"))
    }

    @Test fun invalidCapacityAndDuplicateRunAreRejected() {
        assertThrows(IllegalArgumentException::class.java) { PhoneSeatScheduler(seats = 0) }
        assertThrows(IllegalArgumentException::class.java) { PhoneSeatScheduler(maxRuns = 0) }
        val scheduler = PhoneSeatScheduler(); scheduler.start("A", "1")
        assertThrows(IllegalArgumentException::class.java) { scheduler.start("B", "1") }
        scheduler.cancel("unknown"); scheduler.finish("unknown"); assertNull(scheduler.holderThread("unknown"))
    }
}
