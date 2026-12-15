package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VirtualDisplayTakeoverTest {
    private class FakePort : VirtualDisplayTakeover.Port {
        /** taskId -> (package, display); insertion order approximates recency. */
        val tasks = LinkedHashMap<Int, Pair<String, Int>>()
        var moveResult = VirtualDisplayTakeover.Move.OK
        val moves = mutableListOf<Pair<Int, Int>>()

        override fun topTaskId(displayId: Int): Int =
            tasks.entries.lastOrNull { it.value.second == displayId }?.key ?: -1

        override fun packageOfTask(taskId: Int): String? = tasks[taskId]?.first

        override fun displayOfTask(taskId: Int): Int = tasks[taskId]?.second ?: -1

        override fun moveTaskToDisplay(taskId: Int, targetDisplayId: Int): VirtualDisplayTakeover.Move {
            moves.add(taskId to targetDisplayId)
            if (moveResult != VirtualDisplayTakeover.Move.OK) return moveResult
            val task = tasks[taskId] ?: return VirtualDisplayTakeover.Move.FAILED
            tasks[taskId] = task.first to targetDisplayId
            return VirtualDisplayTakeover.Move.OK
        }
    }

    private fun machine(port: FakePort, background: Int = 7) = VirtualDisplayTakeover(port, background)

    @Test
    fun beginCapturesTheTopBackgroundTask() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        val state = takeover.begin()
        assertEquals(VirtualDisplayTakeover.Stage.WAITING, state.stage)
        assertEquals(10, state.taskId)
        assertEquals("com.example.app", state.packageName)
        assertTrue(state.inBackgroundDisplay)
        assertTrue(state.moveSupported)
        assertNull(state.problem)
    }

    @Test
    fun beginOnAnEmptyDisplayKeepsWaitingWithoutATask() {
        val takeover = machine(FakePort())
        val state = takeover.begin()
        assertEquals(VirtualDisplayTakeover.Stage.WAITING, state.stage)
        assertEquals(-1, state.taskId)
        assertFalse(state.inBackgroundDisplay)
    }

    @Test
    fun handOverMovesTheTaskToMainAndEntersHandedOver() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        val state = takeover.handOver()
        assertEquals(VirtualDisplayTakeover.Stage.HANDED_OVER, state.stage)
        assertTrue(takeover.handedOver)
        assertEquals(listOf(10 to 0), port.moves)
        assertEquals(0, port.displayOfTask(10))
        assertFalse(state.inBackgroundDisplay)
        assertNull(state.problem)
    }

    @Test
    fun handOverUnsupportedStaysWaitingWithStructuredDegradeState() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        port.moveResult = VirtualDisplayTakeover.Move.UNSUPPORTED
        val takeover = machine(port)
        takeover.begin()
        val state = takeover.handOver()
        assertEquals(VirtualDisplayTakeover.Stage.WAITING, state.stage)
        assertFalse(state.moveSupported)
        assertEquals(VirtualDisplayTakeover.Problem.MOVE_TO_MAIN_UNSUPPORTED, state.problem)
        assertTrue(state.inBackgroundDisplay)
        assertEquals(7, port.displayOfTask(10))
    }

    @Test
    fun handOverFailedStaysWaitingButKeepsMoveSupported() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        port.moveResult = VirtualDisplayTakeover.Move.FAILED
        val takeover = machine(port)
        takeover.begin()
        val state = takeover.handOver()
        assertEquals(VirtualDisplayTakeover.Stage.WAITING, state.stage)
        assertTrue(state.moveSupported)
        assertEquals(VirtualDisplayTakeover.Problem.MOVE_TO_MAIN_FAILED, state.problem)
    }

    @Test
    fun handOverRecapturesTheTopTaskWhenTheCapturedOneIsGone() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        port.tasks.remove(10)
        port.tasks[11] = "com.example.next" to 7
        val state = takeover.handOver()
        assertEquals(VirtualDisplayTakeover.Stage.HANDED_OVER, state.stage)
        assertEquals(11, state.taskId)
        assertEquals("com.example.next", state.packageName)
    }

    @Test
    fun handOverWithoutAnyTaskReportsTaskGoneWithoutCrashing() {
        val takeover = machine(FakePort())
        takeover.begin()
        val state = takeover.handOver()
        assertEquals(VirtualDisplayTakeover.Stage.WAITING, state.stage)
        assertEquals(VirtualDisplayTakeover.Problem.TASK_GONE, state.problem)
        assertEquals(-1, state.taskId)
    }

    @Test
    fun handBackMovesTheTaskBackAndResumes() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        val state = takeover.handBack()
        assertEquals(VirtualDisplayTakeover.Stage.NONE, state.stage)
        assertEquals(VirtualDisplayTakeover.Outcome.HANDED_BACK, state.outcome)
        assertTrue(state.inBackgroundDisplay)
        assertEquals(7, port.displayOfTask(10))
        assertEquals(listOf(10 to 0, 10 to 7), port.moves)
        assertNull(state.problem)
    }

    @Test
    fun handBackWhenTheUserClosedTheTaskReportsHonestlyAndResumes() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        port.tasks.remove(10)
        val state = takeover.handBack()
        assertEquals(VirtualDisplayTakeover.Stage.NONE, state.stage)
        assertEquals(VirtualDisplayTakeover.Outcome.USER_FINISHED, state.outcome)
        assertEquals(VirtualDisplayTakeover.Problem.TASK_GONE, state.problem)
        assertFalse(state.inBackgroundDisplay)
        assertTrue(takeover.outcomeNote()!!.contains("关闭"))
    }

    @Test
    fun handBackWhenAlreadyBackSucceedsWithoutAnotherMove() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        port.tasks[10] = "com.example.app" to 7
        val state = takeover.handBack()
        assertEquals(VirtualDisplayTakeover.Outcome.HANDED_BACK, state.outcome)
        assertEquals(listOf(10 to 0), port.moves)
    }

    @Test
    fun handBackFailureStaysHandedOverAndIsRetryable() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        port.moveResult = VirtualDisplayTakeover.Move.FAILED
        val failed = takeover.handBack()
        assertEquals(VirtualDisplayTakeover.Stage.HANDED_OVER, failed.stage)
        assertEquals(VirtualDisplayTakeover.Problem.MOVE_BACK_FAILED, failed.problem)
        assertNull(failed.outcome)
        port.moveResult = VirtualDisplayTakeover.Move.OK
        val retried = takeover.handBack()
        assertEquals(VirtualDisplayTakeover.Outcome.HANDED_BACK, retried.outcome)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, retried.stage)
    }

    @Test
    fun handBackUnsupportedStaysHandedOverWithMoveBackFailed() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        port.moveResult = VirtualDisplayTakeover.Move.UNSUPPORTED
        val state = takeover.handBack()
        assertEquals(VirtualDisplayTakeover.Stage.HANDED_OVER, state.stage)
        assertEquals(VirtualDisplayTakeover.Problem.MOVE_BACK_FAILED, state.problem)
        assertFalse(state.moveSupported)
    }

    @Test
    fun finishedMyselfFromWaitingResumesWithoutMovingAnything() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        val state = takeover.finishedMyself()
        assertEquals(VirtualDisplayTakeover.Outcome.USER_FINISHED, state.outcome)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, state.stage)
        assertTrue(state.inBackgroundDisplay)
        assertTrue(port.moves.isEmpty())
    }

    @Test
    fun finishedMyselfFromHandedOverMovesBackBestEffort() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        val state = takeover.finishedMyself()
        assertEquals(VirtualDisplayTakeover.Outcome.USER_FINISHED, state.outcome)
        assertTrue(state.inBackgroundDisplay)
        assertEquals(7, port.displayOfTask(10))
    }

    @Test
    fun finishedMyselfStillResumesWhenMoveBackFails() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        port.moveResult = VirtualDisplayTakeover.Move.FAILED
        val state = takeover.finishedMyself()
        assertEquals(VirtualDisplayTakeover.Outcome.USER_FINISHED, state.outcome)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, state.stage)
        assertEquals(VirtualDisplayTakeover.Problem.MOVE_BACK_FAILED, state.problem)
        assertFalse(state.inBackgroundDisplay)
        assertTrue(takeover.outcomeNote()!!.contains("仍留在主屏"))
    }

    @Test
    fun skipFromHandedOverMovesBackFirst() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        val state = takeover.skip()
        assertEquals(VirtualDisplayTakeover.Outcome.SKIPPED, state.outcome)
        assertTrue(state.inBackgroundDisplay)
        assertEquals(7, port.displayOfTask(10))
    }

    @Test
    fun skipFromWaitingKeepsTheTaskOnTheBackgroundDisplay() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        val state = takeover.skip()
        assertEquals(VirtualDisplayTakeover.Outcome.SKIPPED, state.outcome)
        assertTrue(state.inBackgroundDisplay)
        assertTrue(port.moves.isEmpty())
    }

    @Test
    fun resetDisplayClearsTheTaskAndMarksTheOutcome() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        val state = takeover.resetDisplay()
        assertEquals(VirtualDisplayTakeover.Outcome.DISPLAY_RESET, state.outcome)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, state.stage)
        assertEquals(-1, state.taskId)
        assertTrue(port.moves.isEmpty())
    }

    @Test
    fun cancelLeavesAHandedOverTaskOnMainWithoutPullingItBack() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        takeover.begin()
        takeover.handOver()
        val state = takeover.cancel()
        assertEquals(VirtualDisplayTakeover.Outcome.CANCELLED, state.outcome)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, state.stage)
        assertEquals(0, port.displayOfTask(10))
        assertEquals(listOf(10 to 0), port.moves)
    }

    @Test
    fun transitionsAreIdempotentOutsideTheirStage() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, takeover.handOver().stage)
        assertEquals(VirtualDisplayTakeover.Stage.NONE, takeover.handBack().stage)
        takeover.begin()
        assertEquals(VirtualDisplayTakeover.Stage.WAITING, takeover.handBack().stage)
        takeover.handOver()
        assertEquals(VirtualDisplayTakeover.Stage.HANDED_OVER, takeover.handOver().stage)
        assertEquals(listOf(10 to 0), port.moves)
    }

    @Test
    fun outcomeNotesDescribeEveryTerminalPath() {
        val port = FakePort()
        port.tasks[10] = "com.example.app" to 7
        val takeover = machine(port)
        assertNull(takeover.outcomeNote())
        takeover.begin()
        takeover.handOver()
        takeover.handBack()
        assertTrue(takeover.outcomeNote()!!.contains("搬回副屏"))
        takeover.begin()
        takeover.skip()
        assertTrue(takeover.outcomeNote()!!.contains("跳过"))
        takeover.begin()
        takeover.resetDisplay()
        assertTrue(takeover.outcomeNote()!!.contains("重置"))
        takeover.begin()
        takeover.cancel()
        assertTrue(takeover.outcomeNote()!!.contains("取消"))
    }
}
