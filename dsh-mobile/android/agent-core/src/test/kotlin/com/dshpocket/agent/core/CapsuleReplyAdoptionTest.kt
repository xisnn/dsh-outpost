package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit.SECONDS
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class CapsuleReplyAdoptionTest {
    private val window = CapsuleWindow("test.chat", 10)
    private val conversation = CapsuleConversation("Same name", setOf("Same text"), mapOf("chat-a-message-1" to "Same text"))
    private val source = CapsuleSource(window, conversation)
    private val editor = "original editor"

    @Test
    fun queuedAdoptionDoesNotWriteAfterAppSwitch() {
        val next = source.copy(window = CapsuleWindow("test.other", 11))
        assertEquals(0, writesAfterWorkerStarts(CapsuleEditor(next, editor)))
    }

    @Test
    fun queuedAdoptionDoesNotWriteInAnotherChatWithSameTitleAndText() {
        val next = source.copy(conversation = conversation.copy(identifiedMessages = mapOf("chat-b-message-1" to "Same text")))
        assertEquals(0, writesAfterWorkerStarts(CapsuleEditor(next, editor)))
    }

    @Test
    fun queuedAdoptionDoesNotWriteIntoReplacementEditor() {
        assertEquals(0, writesAfterWorkerStarts(CapsuleEditor(source, "different editor")))
    }

    @Test
    fun confirmedConversationAndEditorStillWriteAfterTransientWindowLoss() {
        val guard = CapsuleSourceGuard(source)
        assertEquals(CapsuleSourceMatch.UNAVAILABLE, guard.observeWindow(null))
        assertEquals(1, writesAfterWorkerStarts(CapsuleEditor(source, editor), guard))
    }

    @Test
    fun matchingTitleAndTextWithoutIdentityDoNotAuthorizeWriting() {
        val unknown = source.copy(conversation = conversation.copy(identifiedMessages = emptyMap()))
        val guard = CapsuleSourceGuard(unknown)
        assertEquals(CapsuleSourceMatch.SAME, guard.observe(unknown))
        assertFalse(guard.confirmsConversation(unknown))
        assertEquals(0, writesAfterWorkerStarts(CapsuleEditor(unknown, editor), guard))
    }

    private fun writesAfterWorkerStarts(
        liveEditor: CapsuleEditor<String>,
        guard: CapsuleSourceGuard = CapsuleSourceGuard(source),
    ): Int {
        val live = AtomicReference(CapsuleEditor(guard.source, editor))
        val queuedBehind = CountDownLatch(1)
        val releaseWorker = CountDownLatch(1)
        val writes = AtomicInteger()
        val worker = Executors.newSingleThreadExecutor()
        try {
            worker.submit {
                queuedBehind.countDown()
                releaseWorker.await()
            }
            assertTrue(queuedBehind.await(5, SECONDS))
            val adoption = worker.submit<Boolean> {
                guard.writeIfCurrent(editor, live::get) {
                    writes.incrementAndGet()
                    true
                }
            }
            live.set(liveEditor)
            releaseWorker.countDown()
            assertEquals(adoption.get(5, SECONDS), writes.get() == 1)
            return writes.get()
        } finally {
            releaseWorker.countDown()
            worker.shutdownNow()
        }
    }
}
