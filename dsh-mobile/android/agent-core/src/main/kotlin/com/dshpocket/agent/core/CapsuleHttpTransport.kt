package com.dshpocket.agent.core

import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit.MILLISECONDS
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

class CapsuleHttpTransport(
    private val attempt: CapsuleAttempt,
    private val readSource: () -> CapsuleSource?,
) : HttpTransport {
    override fun post(request: HttpRequest): HttpResponse = execute(request, null)

    override fun stream(request: HttpRequest, onEvent: (SseEvent) -> Unit): HttpResponse = execute(request, onEvent)

    override fun cancelInFlight() { attempt.cancel() }

    private fun execute(request: HttpRequest, onEvent: ((SseEvent) -> Unit)?): HttpResponse {
        attempt.requireActive()
        val contentType = request.headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value
        val wire = Request.Builder().url(request.url)
            .header("Accept", "text/event-stream, application/json")
            .header("User-Agent", "dsh-outpost-agent/0.18")
            .post(request.body.toRequestBody(contentType?.toMediaTypeOrNull()))
            .apply { request.headers.forEach { (name, value) -> header(name, value) } }
            .build()
        verifySourceBeforeSend()
        val call = client.newBuilder()
            .connectTimeout(minOf(request.connectTimeoutMs, IO_TIMEOUT_MS).toLong(), MILLISECONDS)
            .readTimeout(minOf(request.readTimeoutMs, IO_TIMEOUT_MS).toLong(), MILLISECONDS)
            .callTimeout(attempt.requireActive(), MILLISECONDS)
            .build().newCall(wire)
        attempt.attachCall(call)
        try {
            return call.execute().use { response ->
                val body = response.body
                val content = if (response.isSuccessful && body != null && onEvent != null) {
                    val raw = StringBuilder()
                    val accumulator = SseAccumulator(onEvent)
                    body.charStream().buffered().use { reader ->
                        while (true) {
                            attempt.requireActive()
                            val line = reader.readLine() ?: break
                            raw.append(line).append('\n')
                            accumulator.line(line)
                        }
                    }
                    accumulator.finish()
                    raw.toString()
                } else body?.string().orEmpty()
                HttpResponse(response.code, content, response.header("Content-Type"), response.headers.toMultimap()
                    .mapValues { (_, values) -> values.firstOrNull { it.isNotBlank() }.orEmpty() })
            }
        } finally {
            attempt.clearCall(call)
        }
    }

    private fun verifySourceBeforeSend() {
        attempt.requireActive()
        var match = attempt.source.observe(readSource())
        if (match == CapsuleSourceMatch.UNAVAILABLE) {
            Thread.sleep(minOf(SOURCE_RECHECK_MS, attempt.requireActive()))
            attempt.requireActive()
            match = attempt.source.observe(readSource())
        }
        if (match != CapsuleSourceMatch.SAME) throw InterruptedIOException("capsule source changed or unavailable")
    }

    private companion object {
        const val SOURCE_RECHECK_MS = 100L
        const val IO_TIMEOUT_MS = 35_000
        val client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .writeTimeout(IO_TIMEOUT_MS.toLong(), MILLISECONDS)
            .build()
    }
}
