package com.dshpocket.agent.core

import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@RunWith(Parameterized::class)
class CapsuleRequestsTest(private val card: Card) {
    enum class Card {
        REPLY, SUMMARY;

        fun request(): ModelRequest = when (this) {
            REPLY -> FloatingReplyPrompt.buildRequest(null, null, listOf("synthetic source A"), emptyList())
            SUMMARY -> FloatingQuickCardEngine.buildRequest(
                FloatingQuickCardKind.SUMMARY, listOf(CollectedScreen("test.source", "Source A", "synthetic source A", File("unused"))),
            )
        }

        fun response(text: String): String = when (this) {
            REPLY -> """{"candidates":[{"tone":"neutral","text":"$text"}]}"""
            SUMMARY -> """{"title":"Summary","points":["$text"]}"""
        }

        fun read(text: String): String? = when (this) {
            REPLY -> FloatingReplyPrompt.parse(text)?.candidates?.single()?.text
            SUMMARY -> FloatingQuickCardEngine.parse(FloatingQuickCardKind.SUMMARY, text)?.points?.single()
        }
    }

    companion object {
        @JvmStatic @Parameterized.Parameters(name = "{0}")
        fun cards() = Card.entries.toTypedArray()
    }

    private val source = CapsuleSource(CapsuleWindow("test.chat", 10), conversation("chat-a"))
    private val otherApp = CapsuleSource(CapsuleWindow("test.other", 11), conversation("chat-b"))
    private val otherChat = source.copy(conversation = conversation("chat-b"))

    @Test
    fun retryReachesModelWhileCancelledWorkerIsStillBlocked() {
        val requests = CapsuleRequests<String>()
        val guard = CapsuleSourceGuard(source)
        val blocked = CountDownLatch(1)
        val release = CountDownLatch(1)
        val completions = LinkedBlockingQueue<Pair<CapsuleAttempt, String?>>()
        ModelEndpoint(card.response("new generation")).use { endpoint ->
            CapsuleRequestExecutor("capsule-test").use { executor ->
                try {
                    val old = requireNotNull(requests.start(guard, source))
                    assertTrue(executor.submit(old) {
                        blocked.countDown()
                        awaitRelease(release)
                        completions.add(old to card.read(card.response("old generation")))
                    })
                    assertTrue(blocked.await(5, SECONDS))
                    assertTrue(requests.timeout(old))
                    val retry = requireNotNull(requests.start(guard, source))
                    assertTrue(executor.submit(retry) {
                        val outcome = endpoint.client(CapsuleHttpTransport(retry) { source }).complete(card.request())
                        completions.add(retry to (outcome as? ModelReply.Text)?.text?.let(card::read))
                    })
                    val first = requireNotNull(completions.poll(5, SECONDS))
                    assertEquals(retry, first.first)
                    assertEquals("new generation", first.second)
                    assertEquals(1, endpoint.sent.get())
                    assertEquals(1L, release.count)
                    requests.complete(retry, requireNotNull(first.second))

                    release.countDown()
                    val late = requireNotNull(completions.poll(5, SECONDS))
                    assertEquals(old, late.first)
                    requests.complete(late.first, requireNotNull(late.second))
                    assertFalse(requests.timeout(old))
                    assertEquals("new generation", requests.take(source))
                    assertNull(requests.take(source))
                } finally {
                    release.countDown()
                }
            }
        }
    }

    @Test
    fun readyResultAndRetryAreRejectedAfterAppOrSameNameChatSwitch() {
        for (destination in listOf(otherApp, otherChat)) {
            val requests = CapsuleRequests<String>()
            val guard = CapsuleSourceGuard(source)
            val attempt = requireNotNull(requests.start(guard, source))
            requests.complete(attempt, requireNotNull(card.read(card.response("old generation"))))
            assertNull(requests.take(destination))
            assertNull(requests.start(guard, destination))
            assertTrue(guard.invalidated)
            assertNull(requests.start(guard, source))
            assertNull(requests.take(source))
        }
    }

    @Test
    fun sourceChangesDuringPreparationNeverSendOldRequest() {
        ModelEndpoint(card.response("old generation")).use { endpoint ->
            for (destination in listOf(otherApp, otherChat)) {
                val requests = CapsuleRequests<String>()
                val liveSource = AtomicReference(source)
                val guard = CapsuleSourceGuard(source)
                val attempt = requireNotNull(requests.start(guard, source))
                val prepared = CountDownLatch(1)
                val readyToSend = CountDownLatch(1)
                val reply = LinkedBlockingQueue<ModelReply>()
                CapsuleRequestExecutor("capsule-preflight-test").use { executor ->
                    try {
                        assertTrue(executor.submit(attempt) {
                            val request = card.request()
                            prepared.countDown()
                            awaitRelease(readyToSend)
                            val transport = CapsuleHttpTransport(attempt, liveSource::get)
                            reply.add(endpoint.client(transport).complete(request))
                        })
                        assertTrue(prepared.await(5, SECONDS))
                        liveSource.set(destination)
                        readyToSend.countDown()
                        assertTrue(reply.poll(5, SECONDS) is ModelReply.Failure)
                        assertEquals(0, endpoint.sent.get())
                        assertTrue(guard.invalidated)
                    } finally {
                        readyToSend.countDown()
                    }
                }
            }
        }
    }

    @Test
    fun transientMissingSourceDefersResultAndPreservesSameSourceRetry() {
        val requests = CapsuleRequests<String>()
        val guard = CapsuleSourceGuard(source)
        val attempt = requireNotNull(requests.start(guard, source))
        assertEquals(CapsuleSourceMatch.UNAVAILABLE, guard.observeWindow(null))
        assertFalse(guard.invalidated)
        requests.complete(attempt, requireNotNull(card.read(card.response("same conversation"))))
        assertNull(requests.take(null))
        assertEquals("same conversation", requests.take(source))
        assertTrue(requests.start(guard, source) != null)
    }

    @Test
    fun transientSourceDuringPreflightStillLetsOriginalConversationSend() {
        val requests = CapsuleRequests<String>()
        val attempt = requireNotNull(requests.start(CapsuleSourceGuard(source), source))
        val probes = AtomicInteger()
        ModelEndpoint(card.response("same conversation")).use { endpoint ->
            val transport = CapsuleHttpTransport(attempt) { if (probes.getAndIncrement() == 0) null else source }
            val reply = endpoint.client(transport).complete(card.request()) as ModelReply.Text
            assertEquals("same conversation", card.read(reply.text))
            assertEquals(2, probes.get())
            assertEquals(1, endpoint.sent.get())
        }
    }

    private fun conversation(messageId: String) =
        CapsuleConversation("Same name", setOf("Shared text"), mapOf(messageId to "Shared text"))

    private fun awaitRelease(latch: CountDownLatch) {
        while (latch.count != 0L) {
            try {
                latch.await()
            } catch (_: InterruptedException) {
            }
        }
    }

    private class ModelEndpoint(result: String) : AutoCloseable {
        val sent = AtomicInteger()
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/v1/chat/completions") { exchange ->
                try {
                    sent.incrementAndGet()
                    exchange.requestBody.use { it.readBytes() }
                    exchange.responseHeaders.set("Content-Type", "text/event-stream")
                    val encoded = JsonPrimitive(result)
                    val event = "data: {\"choices\":[{\"delta\":{\"content\":$encoded}}]}\n\ndata: [DONE]\n\n".toByteArray()
                    exchange.sendResponseHeaders(200, event.size.toLong())
                    exchange.responseBody.use { it.write(event) }
                } finally {
                    exchange.close()
                }
            }
            start()
        }

        fun client(transport: HttpTransport) = CloudModelClient(
            ModelConfig(ModelProtocol.OPENAI_COMPAT, "http://127.0.0.1:" + server.address.port + "/v1", "test-model", "test-key"),
            transport,
        )

        override fun close() { server.stop(0) }
    }
}
