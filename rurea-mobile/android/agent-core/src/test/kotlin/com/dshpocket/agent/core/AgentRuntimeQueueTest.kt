package com.dshpocket.agent.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class AgentRuntimeQueueTest {
    @Test fun onlyPromotionWakesTheWaitingModelAndReusesTheOriginalRun() {
        val waiting = CountDownLatch(1)
        val cancelled = CountDownLatch(1)
        val inbox = RunSteerInbox(AgentMessage.User::text, cancelled::countDown)
        val requests = mutableListOf<ModelRequest>()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                requests += request
                if (requests.size == 1) {
                    waiting.countDown()
                    check(cancelled.await(5, TimeUnit.SECONDS))
                    throw IllegalStateException("model wait cancelled")
                }
                return ModelReply.Text("received")
            }
        }
        val control = object : RunControl {
            var revision = 0L
            override fun beforeStep() = true
            override fun directionChanged() = revision != inbox.revision
            override fun claimSteers(): List<AgentMessage.User> {
                revision = inbox.revision
                return inbox.drain()
            }
        }
        val loop = AgentLoop(model, ActionExecutor(ToolRegistry(emptyList()), ApprovalGate { error("approval") }),
            MemoryRunStore(), control = control)
        val run = FutureTask { loop.run(RunSpec("same-run", "first", maxSteps = 1)) }
        Thread(run).start()
        assertTrue(waiting.await(5, TimeUnit.SECONDS))
        val original = AgentMessage.User("queued")
        inbox.enqueue(original)
        assertSame(original, inbox.removeQueued("queued"))
        val edited = AgentMessage.User("edited", listOf(ModelImagePart("image/jpeg", "AQIDBA==")))
        inbox.enqueue(edited)
        assertEquals(1L, cancelled.count)
        assertSame(edited, inbox.promoteQueuedToSteer("edited"))
        assertEquals(RunPhase.COMPLETED, run.get(5, TimeUnit.SECONDS).phase)
        assertEquals(listOf(AgentMessage.User("first"), edited), requests.last().messages.filterIsInstance<AgentMessage.User>())
        assertEquals(2, requests.size)
        assertNull(inbox.nextQueued())
    }
}
