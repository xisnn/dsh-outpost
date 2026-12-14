package com.dshpocket.agent.core

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.io.BufferedReader
import java.io.IOException
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** The two MCP transports share the same authentication and response-size boundaries. */
internal class McpHttpTransport : HttpTransport {
    private data class LegacySession(val source: HttpURLConnection, val reader: BufferedReader, val endpoint: URI)
    private var legacy: LegacySession? = null
    private var legacyEndpoint = false
    private val connections = ConcurrentHashMap.newKeySet<HttpURLConnection>()
    @Volatile private var cancelled = false

    override fun cancelInFlight() {
        cancelled = true
        Thread({ connections.forEach { runCatching { it.disconnect() } } }, "mcp-disconnect").apply { isDaemon = true }.start()
    }

    fun closeLegacySession(): Boolean {
        val session = legacy ?: return false
        legacy = null
        close(session.source)
        return true
    }

    override fun post(request: HttpRequest): HttpResponse {
        val envelope = requireNotNull(parseMcpObject(request.body))
        val expectedId = (envelope["id"] as? JsonPrimitive)?.longOrNull
        val initialize = (envelope["method"] as? JsonPrimitive)?.content == "initialize"
        val origin = URI(request.url)
        if (legacy == null && !legacyEndpoint) {
            val response = postTo(request, origin, expectedId)
            if (!initialize || response.status !in setOf(404, 405, 415)) return response
        }
        val session = legacy ?: openLegacy(request, origin).also { legacy = it; legacyEndpoint = true }
        val ack = postTo(request, session.endpoint, expectedId)
        if (expectedId == null || ack.status !in 200..299 || ack.body.isNotBlank()) return ack
        val message = readEvent(session.reader, request.readTimeoutMs) { event -> matches(event.data, expectedId) }
        return HttpResponse(200, message.data, "application/json")
    }

    private fun openLegacy(request: HttpRequest, origin: URI): LegacySession {
        val source = open(request, origin, "GET")
        try {
            source.setRequestProperty("Accept", "text/event-stream")
            check(source.responseCode in 200..299 && isEventStream(source)) { "服务未提供 SSE 会话" }
            val reader = source.inputStream.bufferedReader(Charsets.UTF_8)
            val event = readEvent(reader, request.readTimeoutMs) { it.event == "endpoint" }
            require(event.data.length <= 4096) { "SSE 消息地址过长" }
            val target = origin.resolve(event.data.trim())
            val sameOrigin = origin.scheme.equals(target.scheme, true) && origin.host.equals(target.host, true) &&
                origin.toURL().let { if (it.port < 0) it.defaultPort else it.port } ==
                target.toURL().let { if (it.port < 0) it.defaultPort else it.port }
            require(sameOrigin && target.rawUserInfo == null && target.rawFragment == null) { "SSE 消息地址跨越服务边界" }
            return LegacySession(source, reader, target)
        } catch (error: Exception) {
            close(source)
            throw error
        }
    }

    private fun open(request: HttpRequest, endpoint: URI, method: String): HttpURLConnection {
        val socket = endpoint.toURL().openConnection() as HttpURLConnection
        socket.instanceFollowRedirects = false
        socket.useCaches = false
        socket.connectTimeout = request.connectTimeoutMs
        socket.readTimeout = request.readTimeoutMs
        socket.requestMethod = method
        request.headers.forEach { (name, value) -> socket.setRequestProperty(name, value) }
        connections.add(socket)
        if (cancelled) {
            close(socket)
            throw InterruptedIOException("连接已取消")
        }
        return socket
    }

    private fun close(connection: HttpURLConnection) {
        connections.remove(connection)
        connection.disconnect()
    }

    private fun postTo(request: HttpRequest, endpoint: URI, expectedId: Long?): HttpResponse {
        val connection = open(request, endpoint, "POST")
        try {
            connection.doOutput = true
            val bytes = request.body.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            val session = connection.getHeaderField("Mcp-Session-Id")
            val headers = if (session == null) emptyMap() else mapOf("Mcp-Session-Id" to session)
            if (status !in 200..299) return HttpResponse(status, "HTTP $status", headers = headers)
            if (expectedId == null || status == 202 || status == 204) return HttpResponse(status, "", headers = headers)
            connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                val body = if (isEventStream(connection)) {
                    readEvent(reader, request.readTimeoutMs) { matches(it.data, expectedId) }.data
                } else {
                    val buffer = CharArray(8192)
                    val data = StringBuilder()
                    val deadline = deadline(request.readTimeoutMs)
                    while (true) {
                        checkBudget(data.length, deadline)
                        val count = reader.read(buffer)
                        if (count < 0) break
                        data.append(buffer, 0, count)
                    }
                    data.toString()
                }
                return HttpResponse(status, body, "application/json", headers)
            }
        } finally {
            close(connection)
        }
    }

    private fun matches(data: String, id: Long) = parseMcpObject(data)?.let { matchesMcpResponse(it, id) } == true
    private fun isEventStream(connection: HttpURLConnection) =
        connection.contentType?.substringBefore(';')?.trim().equals("text/event-stream", true)

    private fun deadline(timeout: Int) = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeout.toLong())
    private fun checkBudget(size: Int, until: Long) {
        if (cancelled || System.nanoTime() - until >= 0) throw InterruptedIOException("读取已取消或超时")
        if (size > 1024 * 1024) throw IOException("MCP 响应过长")
    }

    private fun readEvent(reader: BufferedReader, timeout: Int, accept: (SseEvent) -> Boolean): SseEvent {
        val until = deadline(timeout)
        val line = StringBuilder()
        val data = mutableListOf<String>()
        var kind: String? = null
        var consumed = 0
        while (true) {
            checkBudget(consumed, until)
            val value = reader.read()
            consumed++
            if (value < 0) throw IOException("SSE 连接提前结束")
            if (value != 10 && value != 13) {
                line.append(value.toChar())
                continue
            }
            if (value == 13) {
                reader.mark(1)
                if (reader.read() != 10) reader.reset()
            }
            val field = line.toString()
            line.setLength(0)
            if (field.isEmpty()) {
                if (data.isNotEmpty()) {
                    val event = SseEvent(kind, data.joinToString("\n"))
                    if (accept(event)) return event
                }
                data.clear()
                kind = null
            } else {
                val content = field.substringAfter(':', "").removePrefix(" ")
                when (field.substringBefore(':')) {
                    "data" -> data += content
                    "event" -> kind = content
                }
            }
        }
    }
}
