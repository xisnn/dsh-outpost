package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.Charset
import java.util.zip.GZIPInputStream

data class HttpRequest(
    val url: String,
    val headers: Map<String, String>,
    val body: String,
    val connectTimeoutMs: Int = 15_000,
    val readTimeoutMs: Int = 120_000,
)

data class HttpGetRequest(
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val connectTimeoutMs: Int = 10_000,
    val readTimeoutMs: Int = 15_000,
    val maxBytes: Int = 512 * 1024,
)

data class HttpResponse(
    val status: Int,
    val body: String,
    val contentType: String? = null,
    val headers: Map<String, String> = emptyMap(),
) {
    fun header(name: String): String? =
        headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
}

/** Small seam for adapter tests; production uses [UrlConnectionTransport]. */
interface HttpTransport {
    fun post(request: HttpRequest): HttpResponse

    /** GET seam with default throw so existing POST-only test doubles stay compatible. */
    fun get(request: HttpGetRequest): HttpResponse {
        throw UnsupportedOperationException("GET not implemented by transport")
    }

    /** P6-next #25: abort an in-flight request; default no-op for test adapters. */
    fun cancelInFlight() {}

    /**
     * Streaming variant. Default transports that cannot stream still give the
     * same events after the complete body arrives; UrlConnectionTransport
     * overrides this to emit events while reading.
     */
    fun stream(request: HttpRequest, onEvent: (SseEvent) -> Unit): HttpResponse {
        val response = post(request)
        parseSse(response.body).forEach(onEvent)
        return response
    }
}

/**
 * No redirects are followed: a 3xx is returned to the adapter as a failure so an
 * Authorization header is never replayed to a different host. Callers needing
 * validated redirects (such as web_fetch) must use [WebUrlPolicy].
 */
class UrlConnectionTransport(private val timeoutCapMs: Int = Int.MAX_VALUE, private val onBodySent: () -> Unit = {}, private val cancelled: () -> Boolean = { false }) : HttpTransport {
    // P6-next #25: connection currently in flight, for cooperative abort on stop.
    @Volatile private var active: HttpURLConnection? = null

    override fun cancelInFlight() {
        val connection = active ?: return
        // Disconnect can synchronize with a blocked platform read. Never hold the runtime lock on it.
        Thread({ runCatching { connection.disconnect() } }, "rurea-http-cancel").apply { isDaemon = true }.start()
    }

    private fun checkActive() {
        if (cancelled()) throw java.io.InterruptedIOException("request superseded")
    }

    override fun get(request: HttpGetRequest): HttpResponse {
        val connection = URL(request.url).openConnection() as HttpURLConnection
        active = connection
        try {
            checkActive()
            connection.requestMethod = "GET"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = minOf(request.connectTimeoutMs, timeoutCapMs)
            connection.readTimeout = minOf(request.readTimeoutMs, timeoutCapMs)
            connection.doInput = true
            connection.doOutput = false
            connection.setRequestProperty("Accept", "text/html, application/xhtml+xml, application/xml, application/json, text/plain;q=0.9, */*;q=0.8")
            connection.setRequestProperty("Accept-Encoding", "gzip")
            connection.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
            connection.setRequestProperty(
                "User-Agent",
                "Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) RureaAgent/0.18",
            )
            for ((name, value) in request.headers) {
                connection.setRequestProperty(name, value)
            }
            val status = connection.responseCode
            val headers = collectResponseHeaders(connection)
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = readCappedText(
                rawStream = stream,
                contentEncoding = connection.contentEncoding,
                contentType = connection.contentType,
                maxBytes = request.maxBytes.coerceAtLeast(1024),
            )
            return HttpResponse(status, body, connection.contentType, headers)
        } finally {
            active = null
            connection.disconnect()
        }
    }

    override fun post(request: HttpRequest): HttpResponse {
        val connection = URL(request.url).openConnection() as HttpURLConnection
        active = connection
        try {
            checkActive()
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = minOf(request.connectTimeoutMs, timeoutCapMs)
            connection.readTimeout = minOf(request.readTimeoutMs, timeoutCapMs)
            connection.doInput = true
            connection.doOutput = true
            connection.setRequestProperty("Accept", "text/event-stream, application/json")
            connection.setRequestProperty("User-Agent", "dsh-outpost-agent/0.18")
            for ((name, value) in request.headers) {
                connection.setRequestProperty(name, value)
            }
            val bytes = request.body.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val headers = collectResponseHeaders(connection)
            return HttpResponse(status, body, connection.contentType, headers)
        } finally {
            active = null
            connection.disconnect()
        }
    }

    override fun stream(request: HttpRequest, onEvent: (SseEvent) -> Unit): HttpResponse {
        val connection = URL(request.url).openConnection() as HttpURLConnection
        active = connection
        try {
            checkActive()
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = minOf(request.connectTimeoutMs, timeoutCapMs)
            connection.readTimeout = minOf(request.readTimeoutMs, timeoutCapMs)
            connection.doInput = true
            connection.doOutput = true
            connection.setRequestProperty("Accept", "text/event-stream, application/json")
            connection.setRequestProperty("User-Agent", "dsh-outpost-agent/0.18")
            for ((name, value) in request.headers) {
                connection.setRequestProperty(name, value)
            }
            val bytes = request.body.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { checkActive(); it.write(bytes) }
            onBodySent()
            val status = connection.responseCode
            val headers = collectResponseHeaders(connection)
            if (status !in 200..299) {
                val body = connection.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                return HttpResponse(status, body, connection.contentType, headers)
            }
            val raw = StringBuilder()
            val accumulator = SseAccumulator(onEvent)
            connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                while (true) {
                    val line = reader.readLine() ?: break
                    raw.append(line).append('\n')
                    accumulator.line(line)
                }
            }
            accumulator.finish()
            return HttpResponse(status, raw.toString(), connection.contentType, headers)
        } finally {
            active = null
            connection.disconnect()
        }
    }
}

private fun collectResponseHeaders(connection: HttpURLConnection): Map<String, String> {
    val result = linkedMapOf<String, String>()
    for ((name, values) in connection.headerFields) {
        if (name == null || values.isNullOrEmpty()) continue
        val value = values.firstOrNull { !it.isNullOrBlank() }?.trim() ?: continue
        result[name.lowercase()] = value
    }
    return result
}

private fun readCappedText(
    rawStream: InputStream?,
    contentEncoding: String?,
    contentType: String?,
    maxBytes: Int,
): String {
    if (rawStream == null) return ""
    val decodedStream: InputStream = if (contentEncoding?.contains("gzip", ignoreCase = true) == true) {
        GZIPInputStream(rawStream)
    } else {
        rawStream
    }
    val out = ByteArrayOutputStream()
    decodedStream.use { input ->
        val buffer = ByteArray(8192)
        var remaining = maxBytes
        while (remaining > 0) {
            val read = input.read(buffer, 0, minOf(buffer.size, remaining))
            if (read <= 0) break
            out.write(buffer, 0, read)
            remaining -= read
        }
    }
    val charset = resolveCharset(contentType)
    return String(out.toByteArray(), charset)
}

private fun resolveCharset(contentType: String?): Charset {
    if (contentType.isNullOrBlank()) return Charsets.UTF_8
    val match = Regex("""charset\s*=\s*["']?([A-Za-z0-9._-]+)["']?""", RegexOption.IGNORE_CASE)
        .find(contentType)
        ?.groupValues
        ?.getOrNull(1)
        ?.trim()
        ?: return Charsets.UTF_8
    return runCatching { Charset.forName(match) }.getOrDefault(Charsets.UTF_8)
}

internal class SseAccumulator(private val onEvent: (SseEvent) -> Unit) {
    private var event: String? = null
    private val data = StringBuilder()

    fun line(raw: String) {
        val line = raw.removeSuffix("\r")
        when {
            line.isEmpty() -> dispatch()
            line.startsWith(":") -> Unit
            else -> {
                val colon = line.indexOf(':')
                val field = if (colon < 0) line else line.substring(0, colon)
                var value = if (colon < 0) "" else line.substring(colon + 1)
                if (value.startsWith(" ")) value = value.substring(1)
                when (field) {
                    "event" -> event = value
                    "data" -> {
                        if (data.isNotEmpty()) data.append('\n')
                        data.append(value)
                    }
                }
            }
        }
    }

    fun finish() {
        dispatch()
    }

    private fun dispatch() {
        if (data.isNotEmpty()) onEvent(SseEvent(event, data.toString()))
        event = null
        data.setLength(0)
    }
}

data class SseEvent(
    val event: String?,
    val data: String,
)

/** Parses a complete SSE body into events. Multi-line data fields are joined with LF. */
fun parseSse(body: String): List<SseEvent> {
    val events = mutableListOf<SseEvent>()
    var event: String? = null
    val data = StringBuilder()
    fun dispatch() {
        if (data.isNotEmpty()) {
            events += SseEvent(event, data.toString())
        }
        event = null
        data.setLength(0)
    }
    for (raw in body.lineSequence()) {
        val line = raw.removeSuffix("\r")
        when {
            line.isEmpty() -> dispatch()
            line.startsWith(":") -> Unit
            else -> {
                val colon = line.indexOf(':')
                val field = if (colon < 0) line else line.substring(0, colon)
                var value = if (colon < 0) "" else line.substring(colon + 1)
                if (value.startsWith(" ")) value = value.substring(1)
                when (field) {
                    "event" -> event = value
                    "data" -> {
                        if (data.isNotEmpty()) data.append('\n')
                        data.append(value)
                    }
                }
            }
        }
    }
    dispatch()
    return events
}
