package com.dshpocket.agent.core

import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ScheduledTaskStoreTest {
    @get:Rule val temp = TemporaryFolder()
    private val at = 1_796_210_000_000L

    private fun task(id: String = "first", schedule: TaskSchedule = TaskSchedule.Once(at)) =
        ScheduledTask(id, "Check stock", "Read the stock file", "original-thread", schedule, at - 30_000L)

    @Test fun editsPauseAndResumeSurviveReopening() {
        val folder = temp.root.toPath()
        val store = ScheduledTaskStore(folder)
        store.create(task(), at - 30_000L)
        assertNull(store.setEnabled("first", false, at - 25_000L).nextRunAt)
        val condition = ScheduledCondition("stock.txt", ConditionOperator.BELOW, "5")
        store.edit("first", "Updated", "Check again", TaskSchedule.Once(at + 60_000L), condition, at - 20_000L)
        val reopened = ScheduledTaskStore(folder)
        assertEquals(condition, reopened.get("first")?.condition)
        assertEquals("original-thread", reopened.get("first")?.threadId)
        assertEquals("Check again", reopened.get("first")?.goal)
        assertEquals(at + 60_000L, reopened.setEnabled("first", true, at).nextRunAt)
        assertTrue(reopened.delete("first"))
        assertTrue(store.list().isEmpty())
    }

    @Test fun queuedWindowIsDurableAndLateIntervalsCoalesce() {
        val folder = temp.root.toPath()
        val store = ScheduledTaskStore(folder)
        val plan = task(schedule = TaskSchedule.Interval(15, at))
        store.create(plan, at - 30_000L)
        val now = at + 10 * 900_000L + 20
        val claimed = store.claimDue(now).single()
        val pending = requireNotNull(claimed.pending)
        val reopened = ScheduledTaskStore(folder)
        reopened.recoverInterrupted(now)
        assertEquals(claimed, reopened.get(plan.id))
        assertEquals(at, pending.dueAt)
        assertEquals(at + 11 * 900_000L, claimed.nextRunAt)
        assertTrue(reopened.claimDue(now).isEmpty())
        assertNotNull(reopened.start(plan.id, pending.id, now))
        assertNull(reopened.start(plan.id, pending.id, now))
        reopened.recoverInterrupted(now + 1)
        assertEquals(ScheduledOutcome.INTERRUPTED, reopened.get(plan.id)?.lastOutcome)
        assertNull(reopened.get(plan.id)?.pending)
    }

    @Test fun manualRunDoesNotConsumeAnUpcomingOnceWindow() {
        val store = ScheduledTaskStore(temp.root.toPath())
        val plan = task()
        store.create(plan, at - 30_000L)
        val manual = store.runNow(plan.id, at - 20_000L)
        val id = requireNotNull(manual.pending).id
        store.start(plan.id, id, at - 20_000L)
        store.finish(plan.id, id, at - 19_000L, ScheduledOutcome.COMPLETED, "Local result", true)
        assertEquals(at, store.get(plan.id)?.nextRunAt)
        assertEquals("Local result", store.get(plan.id)?.lastSummary)
        assertEquals(1, store.get(plan.id)?.notifiedTodayCount)
        val due = store.claimDue(at).single()
        assertFalse(due.enabled)
        assertNull(due.nextRunAt)
    }

    @Test fun aDamagedPlanIsQuarantinedWithoutAffectingTheRest() {
        val folder = temp.root.toPath()
        val store = ScheduledTaskStore(folder)
        store.create(task("first"), at - 30_000L)
        store.create(task("second"), at - 30_000L)
        Files.writeString(folder.resolve("first.json"), "{bad json")
        Files.writeString(folder.resolve("third.json"), "{}")
        assertEquals(listOf("second"), store.list().map { it.id })
        Files.list(folder).use { paths ->
            assertEquals(2L, paths.filter { ".corrupt." in it.fileName.toString() }.count())
        }
    }
}
