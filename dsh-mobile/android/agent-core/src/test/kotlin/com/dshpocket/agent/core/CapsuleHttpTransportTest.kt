package com.dshpocket.agent.core

import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit.SECONDS

class CapsuleHttpTransportTest {
    private val source = CapsuleSource(CapsuleWindow("test.source", 10))

    @Test
    fun deadlineClosesSocketWhenServerDoesNotReadTheUpload() {
        val requests = CapsuleRequests<Unit>(timeoutMs = 1_500)
        val attempt = requireNotNull(requests.start(CapsuleSourceGuard(source), source))
        val server = ServerSocket().apply {
            receiveBufferSize = 1_024
            bind(InetSocketAddress("127.0.0.1", 0))
        }
        val workers = Executors.newFixedThreadPool(2)
        val headersRead = CountDownLatch(1)
        val release = CountDownLatch(1)
        try {
            workers.submit {
                server.accept().use { socket ->
                    val reader = socket.getInputStream().bufferedReader(Charsets.US_ASCII)
                    while (!reader.readLine().isNullOrEmpty()) Unit
                    headersRead.countDown()
                    release.await()
                }
            }
            val upload = workers.submit<IOException?> {
                transportFailure {
                    CapsuleHttpTransport(attempt) { source }.post(HttpRequest(
                        url = "http://127.0.0.1:" + server.localPort,
                        headers = emptyMap(),
                        body = "x".repeat(16 * 1024 * 1024),
                        readTimeoutMs = 10_000,
                    ))
                }
            }
            assertTrue("The request must reach the server before it times out", headersRead.await(4, SECONDS))
            assertTrue(upload.get(4, SECONDS) is InterruptedIOException)
        } finally {
            release.countDown()
            server.close()
            workers.shutdownNow()
        }
    }

    @Test
    fun deadlineClosesStreamAfterDeliveringItsFirstEvent() {
        val error = stopStreaming(1_500) { }
        assertTrue(error is InterruptedIOException)
    }

    @Test
    fun explicitCancelClosesTheOpenStreamBeforeItsDeadline() {
        val error = stopStreaming(45_000) { requests -> requests.cancel() }
        assertTrue(error is IOException)
    }

    private fun stopStreaming(timeoutMs: Long, afterFirstEvent: (CapsuleRequests<Unit>) -> Unit): IOException? {
        val release = CountDownLatch(1)
        val firstEvent = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/stream") { exchange ->
                try {
                    exchange.requestBody.use { it.readBytes() }
                    exchange.responseHeaders.set("Content-Type", "text/event-stream")
                    exchange.sendResponseHeaders(200, 0)
                    exchange.responseBody.write("data: first\n\n".toByteArray())
                    exchange.responseBody.flush()
                    release.await()
                } finally {
                    exchange.close()
                }
            }
            start()
        }
        val worker = Executors.newSingleThreadExecutor()
        val requests = CapsuleRequests<Unit>(timeoutMs)
        val attempt = requireNotNull(requests.start(CapsuleSourceGuard(source), source))
        try {
            val read = worker.submit<IOException?> {
                transportFailure {
                    CapsuleHttpTransport(attempt) { source }.stream(HttpRequest(
                        url = "http://127.0.0.1:" + server.address.port + "/stream",
                        headers = emptyMap(),
                        body = "test",
                        readTimeoutMs = 10_000,
                    )) { event -> if (event.data == "first") firstEvent.countDown() }
                }
            }
            assertTrue("A real SSE event must arrive before the stream stops", firstEvent.await(4, SECONDS))
            afterFirstEvent(requests)
            return read.get(4, SECONDS)
        } finally {
            release.countDown()
            server.stop(0)
            worker.shutdownNow()
        }
    }

    private fun transportFailure(request: () -> HttpResponse): IOException? = try {
        request()
        null
    } catch (error: IOException) {
        error
    }
}
