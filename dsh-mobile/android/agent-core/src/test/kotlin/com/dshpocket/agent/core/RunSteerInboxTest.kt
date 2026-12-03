package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class RunSteerInboxTest {
    private data class Message(val id: String, val text: String)
    @Test fun claimIsOrderedAndRecallExpiresAtClaim() {
        val inbox = RunSteerInbox(Message::id); listOf("a","b","c").forEach { inbox.offer(Message(it,it)) }
        assertTrue(inbox.withdraw("b")); assertEquals(listOf("a","c"), inbox.drain().map { it.id }); assertFalse(inbox.withdraw("c")); assertEquals(3L,inbox.revision)
    }
    @Test fun onlyUnclaimedMessagesRollForwardUnlessStopped() {
        val inbox = RunSteerInbox(Message::id); val m = Message("id","继续"); inbox.offer(m)
        inbox.finish(false); assertEquals(m, inbox.nextQueued())
        inbox.offer(m); inbox.finish(true); assertNull(inbox.nextQueued()); assertTrue(inbox.pending().isEmpty())
    }
    @Test fun queuePreservesOrderAndDoesNotInterruptTheModel() {
        val inbox = RunSteerInbox(Message::id)
        inbox.enqueue(Message("first", "do later"))
        assertEquals(0L, inbox.revision)
        inbox.offer(Message("steer", "adjust"))
        inbox.finish(userStopped = false)
        assertEquals(listOf("first", "steer"), inbox.queued().map { it.id })
        assertEquals("first", inbox.nextQueued()?.id)
        assertEquals("steer", inbox.nextQueued()?.id)
        assertEquals(0, inbox.size())
    }
    @Test fun interruptedModelAndOldSiblingCallsCannotPerformActions() {
        val inbox = RunSteerInbox(Message::id)
        var revision = 0L
        val control = object : RunControl {
            override fun beforeStep() = true
            override fun claimSteers(): List<AgentMessage.User> {
                revision = inbox.revision
                return inbox.drain().map { AgentMessage.User(it.text) }
            }
            override fun directionChanged() = revision != inbox.revision
        }
        val tool = object : AgentTool {
            override val spec = ToolSpec("fixture_action", "")
            override val risk = ToolRisk.READ
            override fun execute(call: ToolCall): ToolOutput {
                assertEquals("first", call.id)
                inbox.offer(Message("b", "after action"))
                return ToolOutput(ToolStatus.OK, "action receipt")
            }
        }
        val requests = mutableListOf<ModelRequest>()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                requests += request
                return when (requests.size) {
                    1 -> {
                        inbox.enqueue(Message("a", "new direction"))
                        assertNotNull(inbox.promoteQueuedToSteer("a"))
                        ModelReply.Calls(listOf(ToolCall("stale", tool.spec.name)))
                    }
                    2 -> ModelReply.Calls(listOf(ToolCall("first", tool.spec.name), ToolCall("sibling", tool.spec.name)))
                    else -> ModelReply.Text("done")
                }
            }
        }
        val result = AgentLoop(model, ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate { error("unexpected approval") }),
            MemoryRunStore(), control = control).run(RunSpec("r", "original", maxSteps = 2))
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(listOf("first", "sibling"), result.toolResults.map { it.callId })
        assertEquals("skipped_for_new_message", result.toolResults.last().content)
        assertEquals(listOf("original", "new direction", "after action"), requests.last().messages.filterIsInstance<AgentMessage.User>().map { it.text })
    }
    @Test fun finalReplyRechecksInboxBeforeCommitting() {
        val inbox = RunSteerInbox(Message::id)
        var finals = 0
        val control = object : RunControl {
            override fun beforeStep() = true
            override fun claimSteers() = inbox.drain().map { AgentMessage.User(it.text) }
            override fun acceptFinalReply(): Boolean {
                if (++finals == 1) inbox.offer(Message("s", "change"))
                return !inbox.hasPending()
            }
        }
        val model = object : ModelClient {
            override fun complete(request: ModelRequest) = ModelReply.Text(request.messages.filterIsInstance<AgentMessage.User>().last().text)
        }
        val result = AgentLoop(model, ActionExecutor(ToolRegistry(emptyList()), ApprovalGate { error("approval") }),
            MemoryRunStore(), control = control).run(RunSpec("r", "first", maxSteps = 1))
        assertEquals("change", result.finalText)
        assertEquals(2, finals)
        inbox.offer(Message("recalled", "obsolete"))
        assertTrue(inbox.withdraw("recalled"))
        assertFalse(inbox.hasPending())
    }
    @Test fun concurrentRecallOrDrainHasOneWinner() {
        repeat(50) {
            val inbox = RunSteerInbox(Message::id); inbox.offer(Message("1","go"))
            val recalled = java.util.concurrent.FutureTask { inbox.withdraw("1") }; Thread(recalled).start()
            val claimed = inbox.drain(); assertEquals(claimed.isEmpty(), recalled.get())
        }
    }

    @Test fun editingReturnsOriginalAndPreservesOtherMessagesInOrder() {
        val inbox = RunSteerInbox(Message::id)
        val items = listOf(Message("a", "one"), Message("b", "two"), Message("c", "three"))
        items.forEach(inbox::enqueue)
        assertSame(items[1], inbox.removeQueued("b"))
        assertEquals(listOf(items[0], items[2]), inbox.queued())
        assertNull(inbox.promoteQueuedToSteer("b"))
        assertEquals(0L, inbox.revision)
    }

    @Test fun promotionIsLocalToTheConversationAndOnlyInterruptsOnce() {
        val first = RunSteerInbox(Message::id)
        val other = RunSteerInbox(Message::id)
        val item = Message("id", "edited")
        first.enqueue(item)
        assertNull(other.removeQueued(item.id))
        assertNull(other.promoteQueuedToSteer(item.id))
        assertSame(item, first.promoteQueuedToSteer(item.id))
        assertNull(first.promoteQueuedToSteer(item.id))
        assertEquals(listOf(item), first.drain())
        assertNull(first.nextQueued())
        assertEquals(1L, first.revision)
        assertEquals(0L, other.revision)
    }

    @Test fun consumptionRacingWithEditOrPromotionDeliversExactlyOnce() {
        for (promote in listOf(false, true)) repeat(50) {
            val inbox = RunSteerInbox(Message::id)
            val item = Message("id", "keep me")
            inbox.enqueue(item)
            val consumed = java.util.concurrent.FutureTask { inbox.nextQueued() }
            Thread(consumed).start()
            val result = if (promote) inbox.promoteQueuedToSteer(item.id) else inbox.removeQueued(item.id)
            assertEquals(listOf(item), listOfNotNull(consumed.get(), result))
            assertEquals(if (promote && result != null) listOf(item) else emptyList(), inbox.drain())
            assertNull(inbox.removeQueued(item.id))
        }
    }
}
