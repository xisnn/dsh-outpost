package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.net.URI
import java.util.UUID

enum class ModelProtocol {
    OPENAI_COMPAT,
    OPENAI_RESPONSES,
    ANTHROPIC,
    GEMINI,
    ;

    companion object {
        fun fromWire(value: String?): ModelProtocol? = entries.firstOrNull {
            it.name.equals(value?.trim(), ignoreCase = true)
        }
    }
}

data class ModelConfig(
    val protocol: ModelProtocol,
    val baseUrl: String,
    val model: String,
    val apiKey: String,
    val maxOutputTokens: Int = 4096,
    val thinkingEffort: ThinkingEffort = ThinkingEffort.AUTO,
    val contextWindowTokens: Int? = null,
    val customHeaders: Map<String, String> = emptyMap(),
) {
    companion object {
        fun defaultBaseUrl(protocol: ModelProtocol): String = when (protocol) {
            ModelProtocol.OPENAI_COMPAT -> "https://api.deepseek.com/v1"
            ModelProtocol.OPENAI_RESPONSES -> "https://api.openai.com/v1"
            ModelProtocol.ANTHROPIC -> "https://api.anthropic.com"
            ModelProtocol.GEMINI -> "https://generativelanguage.googleapis.com"
        }
    }
}

/**
 * Provider adapters normalize four common cloud protocols into [ModelReply].
 * There is no cross-provider fallback: one run uses exactly one configured
 * provider/model, and any protocol or transport problem is a visible failure.
 *
 * All four protocols stream text and thinking deltas incrementally via [HttpTransport.stream]
 * while accumulating the SSE body to parse structured tool calls, token usage,
 * and terminal failures without changing the provider-neutral reply contract.
 */
class CloudModelClient(
    private val config: ModelConfig,
    private val transport: HttpTransport = UrlConnectionTransport(),
    private val sessionId: String? = null,
    private val onUsage: (TokenUsage) -> Unit = {},
    private val onAttempt: (ModelAttempt) -> Unit = {},
) : StreamingModelClient {
    override fun complete(request: ModelRequest): ModelReply = complete(request, {}, {})

    override fun complete(request: ModelRequest, onText: (String) -> Unit): ModelReply =
        complete(request, onText, {})

    // P6-next #25: abort the in-flight HTTP call when the run is stopped.
    override fun cancelInFlight() {
        transport.cancelInFlight()
    }

    override fun complete(
        request: ModelRequest,
        onText: (String) -> Unit,
        onThinking: (String) -> Unit,
    ): ModelReply {
        if (config.apiKey.isBlank()) return ModelReply.Failure("missing-key", "cloud model API key is not configured")
        if (config.model.isBlank()) return ModelReply.Failure("missing-model", "cloud model name is not configured")
        if (!config.baseUrl.startsWith("https://") && !config.baseUrl.startsWith("http://")) {
            return ModelReply.Failure("invalid-base-url", "base URL must start with https:// or http://")
        }
        if (!modelBaseUrlAllowed(config.baseUrl)) {
            return ModelReply.Failure(
                "insecure-base-url",
                "cloud model base URL must use HTTPS; plain HTTP is allowed only for loopback/local testing",
            )
        }
        val call = WireCall()
        val reply = try {
            when (config.protocol) {
                ModelProtocol.OPENAI_COMPAT -> call.openAiCompatible(request, onText, onThinking)
                ModelProtocol.OPENAI_RESPONSES -> call.openAiResponses(request, onText, onThinking)
                ModelProtocol.ANTHROPIC -> call.anthropic(request, onText, onThinking)
                ModelProtocol.GEMINI -> call.gemini(request, onText, onThinking)
            }
        } catch (error: Exception) {
            ModelReply.Failure("model-transport", error.message?.take(500) ?: error.javaClass.simpleName)
        }
        call.finish(reply.usage)
        reply.usage?.let(onUsage)
        if (reply is ModelReply.Failure) return reply.copy(message = redact(reply.message))
        return reply
    }

    private fun redact(value: String): String =
        if (config.apiKey.isBlank()) value else value.replace(config.apiKey, "[redacted]")

    private fun effectiveMaxOutputTokens(config: ModelConfig): Int {
        if (config.maxOutputTokens < 1024) return config.maxOutputTokens
        val cap = maxOf(config.maxOutputTokens, 8_192)
        val lower = config.model.lowercase()
        val boosted = when (config.thinkingEffort) {
            ThinkingEffort.LOW -> maxOf(config.maxOutputTokens, 4_096)
            ThinkingEffort.MEDIUM -> maxOf(config.maxOutputTokens, 6_144)
            ThinkingEffort.HIGH -> maxOf(config.maxOutputTokens, 8_192)
            ThinkingEffort.AUTO -> if (
                "reasoner" in lower ||
                "r1" in lower ||
                "thinking" in lower ||
                "deepseek" in lower
            ) {
                maxOf(config.maxOutputTokens, 6_144)
            } else {
                config.maxOutputTokens
            }
            ThinkingEffort.OFF -> config.maxOutputTokens
        }
        return minOf(boosted, cap)
    }

    private fun WireCall.openAiCompatible(
        request: ModelRequest,
        onText: (String) -> Unit,
        onThinking: (String) -> Unit,
    ): ModelReply {
        val body = buildJsonObject {
            put("model", config.model)
            put("stream", true)
            // R27.12：只有直连官方 api.deepseek.com 才跳过 prompt_cache_key（已知会拒收该字段）。
            // 聚合/中转网关（哪怕模型名以 deepseek 开头）统一发送稳定的会话级 key，
            // 拒收时由 streamCompatible 的 400 降级逻辑剥离后重试一次，零兼容风险。
            if (!isDirectDeepSeekHost(config.baseUrl)) {
                promptCacheKey(request.sessionId ?: sessionId)?.let { put("prompt_cache_key", it) }
            }
            put("stream_options", buildJsonObject { put("include_usage", true) })
            put("max_tokens", effectiveMaxOutputTokens(config))
            val effectiveEffort = ThinkingEffortPolicy.effectiveForWire(config.protocol, config.model, config.thinkingEffort)
            val effortWire = effectiveEffort?.let { ThinkingEffortPolicy.openAiEffortWireValue(config.model, it) }
            if (effortWire != null) {
                put("reasoning_effort", effortWire)
            }
            if (request.tools.isNotEmpty()) {
                put("tools", openAiTools(request.tools))
                put("tool_choice", "auto")
            }
            put("messages", openAiMessages(request.messages))
        }
        val response = streamCompatible("/chat/completions", body) { event ->
            openAiTextDelta(event)?.let(onText)
            openAiThinkingDelta(event)?.let(onThinking)
        }
        httpFailure(response)?.let { return it }
        return parseOpenAiResponse(response.body)
    }

    private inner class WireCall {
        private var started = false

        fun stream(request: HttpRequest, onEvent: (SseEvent) -> Unit): HttpResponse {
            started = true
            return transport.stream(request, onEvent)
        }

        fun finish(usage: TokenUsage?) {
            if (!started) return
            started = false
            onAttempt(ModelAttempt(usage))
        }
    }

    private fun WireCall.openAiResponses(
        request: ModelRequest,
        onText: (String) -> Unit,
        onThinking: (String) -> Unit,
    ): ModelReply {
        val system = request.messages.filterIsInstance<AgentMessage.System>()
            .joinToString("\n\n") { it.text }
            .takeIf { it.isNotBlank() }
        val body = buildJsonObject {
            put("model", config.model)
            put("max_output_tokens", effectiveMaxOutputTokens(config))
            put("stream", true)
            promptCacheKey(request.sessionId ?: sessionId)?.let { put("prompt_cache_key", it) }
            if (system != null) put("instructions", system)
            val effectiveEffort = ThinkingEffortPolicy.effectiveForWire(config.protocol, config.model, config.thinkingEffort)
            val effortWire = effectiveEffort?.let { ThinkingEffortPolicy.openAiEffortWireValue(config.model, it) }
            if (effortWire != null) {
                put("reasoning", buildJsonObject { put("effort", effortWire) })
            }
            if (request.tools.isNotEmpty()) put("tools", responsesTools(request.tools))
            put("input", responsesInput(request.messages))
        }
        val response = streamCompatible("/responses", body) { event ->
            responsesTextDelta(event)?.let(onText)
            responsesThinkingDelta(event)?.let(onThinking)
        }
        httpFailure(response)?.let { return it }
        return parseResponsesResponse(response.body)
    }

    private fun WireCall.anthropic(
        request: ModelRequest,
        onText: (String) -> Unit,
        onThinking: (String) -> Unit,
    ): ModelReply {
        val system = request.messages.filterIsInstance<AgentMessage.System>()
            .joinToString("\n\n") { it.text }
            .takeIf { it.isNotBlank() }
        val effectiveEffort = ThinkingEffortPolicy.effectiveForWire(config.protocol, config.model, config.thinkingEffort)
        val thinkingBudget = when (effectiveEffort) {
            ThinkingEffort.LOW -> 1024
            ThinkingEffort.MEDIUM -> 2048
            ThinkingEffort.HIGH -> 4096
            ThinkingEffort.AUTO, ThinkingEffort.OFF, null -> null
        }
        val baseMaxTokens = effectiveMaxOutputTokens(config)
        val effectiveMaxTokens = if (thinkingBudget != null) {
            maxOf(baseMaxTokens, thinkingBudget + 1024)
        } else {
            baseMaxTokens
        }
        val body = buildJsonObject {
            put("model", config.model)
            put("max_tokens", effectiveMaxTokens)
            put("stream", true)
            if (system != null) put("system", buildJsonArray {
                add(buildJsonObject { put("type", "text"); put("text", system) }.cacheBreakpoint())
            })
            when (effectiveEffort) {
                ThinkingEffort.LOW, ThinkingEffort.MEDIUM, ThinkingEffort.HIGH -> put(
                    "thinking",
                    buildJsonObject {
                        put("type", "enabled")
                        put("budget_tokens", thinkingBudget!!)
                    },
                )
                ThinkingEffort.OFF -> put(
                    "thinking",
                    buildJsonObject { put("type", "disabled") },
                )
                ThinkingEffort.AUTO, null -> Unit
            }
            if (request.tools.isNotEmpty()) put("tools", anthropicTools(request.tools).markLastBlock(JsonObject::cacheBreakpoint))
            put("messages", cachedHistory(request.messages, ::anthropicMessages))
        }.toString()
        val response = stream(
            HttpRequest(
                url = anthropicEndpoint(config.baseUrl),
                headers = mergeCustomHeaders(
                    mapOf(
                        "Content-Type" to "application/json",
                        "x-api-key" to config.apiKey,
                        "anthropic-version" to "2023-06-01",
                    ),
                ),
                body = body,
            ),
        ) { event ->
            anthropicTextDelta(event)?.let(onText)
            anthropicThinkingDelta(event)?.let(onThinking)
        }
        httpFailure(response)?.let { return it }
        return parseAnthropicResponse(response.body)
    }

    private fun WireCall.gemini(
        request: ModelRequest,
        onText: (String) -> Unit,
        onThinking: (String) -> Unit,
    ): ModelReply {
        val model = config.model.removePrefix("models/").trim()
        if (!model.matches(Regex("[A-Za-z0-9._-]+"))) {
            return ModelReply.Failure("invalid-model", "Gemini model name contains unsupported characters")
        }
        val system = request.messages.filterIsInstance<AgentMessage.System>()
            .joinToString("\n\n") { it.text }
            .takeIf { it.isNotBlank() }
        val body = buildJsonObject {
            if (system != null) {
                put(
                    "systemInstruction",
                    buildJsonObject {
                        put("parts", buildJsonArray { add(buildJsonObject { put("text", system) }) })
                    },
                )
            }
            if (request.tools.isNotEmpty()) {
                put(
                    "tools",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("functionDeclarations", geminiTools(request.tools))
                            },
                        )
                    },
                )
            }
            put(
                "generationConfig",
                buildJsonObject {
                    put("maxOutputTokens", effectiveMaxOutputTokens(config))
                    val effectiveEffort = ThinkingEffortPolicy.effectiveForWire(config.protocol, model, config.thinkingEffort)
                    if (effectiveEffort != null) {
                        if (ThinkingEffortPolicy.usesGeminiThinkingLevel(model) && effectiveEffort != ThinkingEffort.OFF) {
                            put("thinkingConfig", buildJsonObject { put("thinkingLevel", effectiveEffort.name) })
                        } else {
                            val budget = when (effectiveEffort) {
                                ThinkingEffort.OFF -> 0
                                ThinkingEffort.LOW -> 1024
                                ThinkingEffort.MEDIUM -> 2048
                                ThinkingEffort.HIGH -> 4096
                                ThinkingEffort.AUTO -> 0
                            }
                            put("thinkingConfig", buildJsonObject { put("thinkingBudget", budget) })
                        }
                    }
                },
            )
            put("contents", geminiContents(request.messages))
        }.toString()
        val response = stream(
            HttpRequest(
                url = geminiEndpoint(config.baseUrl, model),
                headers = mergeCustomHeaders(
                    mapOf(
                        "Content-Type" to "application/json",
                        "x-goog-api-key" to config.apiKey,
                    ),
                ),
                body = body,
            ),
        ) { event ->
            geminiTextDelta(event)?.let(onText)
            geminiThinkingDelta(event)?.let(onThinking)
        }
        httpFailure(response)?.let { return it }
        return parseGeminiResponse(response.body)
    }

    // Some compatible endpoints reject optional accounting fields during validation.
    private val unsupportedFields = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    private fun WireCall.streamCompatible(path: String, body: JsonObject, onEvent: (SseEvent) -> Unit): HttpResponse {
        var fields = body - unsupportedFields
        while (true) {
            var started = false
            val request = HttpRequest(endpoint(config.baseUrl, path), bearerHeaders(), JsonObject(fields).toString())
            val response = stream(request) { event ->
                started = true
                onEvent(event)
            }
            if (started || response.status !in setOf(400, 422)) return response
            val error = parseObject(response.body)?.get("error") as? JsonObject
            val detail = (error?.string("message") ?: response.body).lowercase()
            val code = error?.string("code")
            if (code !in setOf("unsupported_parameter", "unknown_parameter", "unrecognized_parameter") &&
                listOf("unsupported", "not supported", "does not support", "unknown", "unrecognized", "unrecognised", "not permitted", "extra_forbidden", "unexpected").none(detail::contains)) return response
            val param = error?.string("param") ?: detail
            val field = listOf("prompt_cache_key", "stream_options").firstOrNull { it in fields && it in param }
                ?: return response
            finish(errorUsage(response))
            unsupportedFields.add(field)
            fields = fields - field
        }
    }

    private fun bearerHeaders(): Map<String, String> = mergeCustomHeaders(
        mapOf(
            "Content-Type" to "application/json",
            "Authorization" to "Bearer ${config.apiKey}",
        ),
    )

    private fun mergeCustomHeaders(base: Map<String, String>): Map<String, String> {
        if (config.customHeaders.isEmpty()) return base
        val merged = linkedMapOf<String, String>()
        for ((k, v) in config.customHeaders) {
            if (base.keys.none { it.equals(k, ignoreCase = true) }) {
                merged[k] = v
            }
        }
        merged.putAll(base)
        return merged
    }

    private fun errorUsage(response: HttpResponse): TokenUsage? {
        val root = parseObject(response.body) ?: return null
        val usage = root["usage"] as? JsonObject
        return when (config.protocol) {
            ModelProtocol.OPENAI_RESPONSES -> parseResponsesUsage(usage)
            ModelProtocol.OPENAI_COMPAT -> parseOpenAiUsage(usage)
            ModelProtocol.GEMINI -> parseGeminiUsage(root)
            ModelProtocol.ANTHROPIC -> null
        }
    }

    private fun httpFailure(response: HttpResponse): ModelReply? {
        if (response.status in 200..299) return null
        val detail = redact(response.body).replace(Regex("\\s+"), " ").trim().take(600)
        return ModelReply.Failure(
            "http-${response.status}",
            detail.ifBlank { "provider returned HTTP ${response.status}" },
            usage = errorUsage(response),
        )
    }
}

private fun endpoint(baseUrl: String, suffix: String): String {
    val base = baseUrl.trim().trimEnd('/')
    return if (base.endsWith(suffix)) base else base + suffix
}

/**
 * True only for the official DeepSeek host, which is known to reject `prompt_cache_key`.
 * Every other endpoint — including aggregator gateways that merely route a `deepseek*` model —
 * receives the stable session-level key.
 */
private fun isDirectDeepSeekHost(baseUrl: String): Boolean = try {
    URI(baseUrl.trim()).host?.lowercase() == "api.deepseek.com"
} catch (_: Exception) {
    false
}

private fun anthropicEndpoint(baseUrl: String): String {
    val base = baseUrl.trim().trimEnd('/')
    return when {
        base.endsWith("/messages") -> base
        base.endsWith("/v1") -> "$base/messages"
        else -> "$base/v1/messages"
    }
}

private fun geminiEndpoint(baseUrl: String, model: String): String {
    val base = baseUrl.trim().trimEnd('/')
    val root = if (base.endsWith("/v1beta")) base else "$base/v1beta"
    return "$root/models/$model:streamGenerateContent?alt=sse"
}

// ---------------------------------------------------------------------------
// OpenAI Chat Completions
// ---------------------------------------------------------------------------

private fun openAiMessages(messages: List<AgentMessage>): JsonArray = buildJsonArray {
    var index = 0
    while (index < messages.size) {
        when (val message = messages[index]) {
            is AgentMessage.System -> {
                add(
                    buildJsonObject {
                        put("role", "system")
                        put("content", message.text)
                    },
                )
                index += 1
            }

            is AgentMessage.User -> {
                add(
                    buildJsonObject {
                        put("role", "user")
                        if (message.images.isEmpty()) {
                            put("content", message.text)
                        } else {
                            put(
                                "content",
                                buildJsonArray {
                                    if (message.text.isNotEmpty()) {
                                        add(buildJsonObject { put("type", "text"); put("text", message.text) })
                                    }
                                    for (img in message.images) {
                                        add(
                                            buildJsonObject {
                                                put("type", "image_url")
                                                put(
                                                    "image_url",
                                                    buildJsonObject {
                                                        put("url", "data:${img.mimeType};base64,${img.base64Data}")
                                                    },
                                                )
                                            },
                                        )
                                    }
                                },
                            )
                        }
                    },
                )
                index += 1
            }

            is AgentMessage.Assistant -> {
                add(
                    buildJsonObject {
                        put("role", "assistant")
                        if (message.text.isNullOrEmpty()) put("content", JsonNull) else put("content", message.text)
                        if (message.calls.isNotEmpty()) {
                            put(
                                "tool_calls",
                                buildJsonArray {
                                    for (call in message.calls) {
                                        add(
                                            buildJsonObject {
                                                put("id", call.id)
                                                put("type", "function")
                                                put(
                                                    "function",
                                                    buildJsonObject {
                                                        put("name", call.name)
                                                        put("arguments", call.arguments.toJsonElement().toString())
                                                    },
                                                )
                                            },
                                        )
                                    }
                                },
                            )
                        }
                    },
                )
                index += 1
            }

            is AgentMessage.Tool -> {
                val batchImages = mutableListOf<Pair<String, ModelImagePart>>()
                while (index < messages.size && messages[index] is AgentMessage.Tool) {
                    val tool = messages[index] as AgentMessage.Tool
                    add(
                        buildJsonObject {
                            put("role", "tool")
                            put("tool_call_id", tool.callId)
                            put("content", tool.content)
                        },
                    )
                    for (img in tool.images) {
                        batchImages += tool.name to img
                    }
                    index += 1
                }
                if (batchImages.isNotEmpty()) {
                    val toolNames = batchImages.map { it.first }.distinct().joinToString(", ")
                    add(
                        buildJsonObject {
                            put("role", "user")
                            put(
                                "content",
                                buildJsonArray {
                                    add(
                                        buildJsonObject {
                                            put("type", "text")
                                            put(
                                                "text",
                                                "[Visual attachment from tool $toolNames — inspect the image(s) below:]",
                                            )
                                        },
                                    )
                                    for ((_, img) in batchImages) {
                                        add(
                                            buildJsonObject {
                                                put("type", "image_url")
                                                put(
                                                    "image_url",
                                                    buildJsonObject {
                                                        put("url", "data:${img.mimeType};base64,${img.base64Data}")
                                                    },
                                                )
                                            },
                                        )
                                    }
                                },
                            )
                        },
                    )
                }
            }
        }
    }
}

private fun openAiTools(tools: List<ToolSpec>): JsonArray = buildJsonArray {
    for (tool in tools) {
        add(
            buildJsonObject {
                put("type", "function")
                put(
                    "function",
                    buildJsonObject {
                        put("name", tool.name)
                        put("description", tool.description)
                        put("parameters", tool.parameters.toJsonElement())
                    },
                )
            },
        )
    }
}

private fun openAiTextDelta(event: SseEvent): String? {
    val data = event.data.trim()
    if (data == "[DONE]") return null
    val root = parseObject(data) ?: return null
    val choice = (root["choices"] as? JsonArray)?.firstOrNull() as? JsonObject ?: return null
    val delta = choice["delta"] as? JsonObject ?: return null
    return delta["content"].textContent()
}

private fun openAiThinkingDelta(event: SseEvent): String? {
    val data = event.data.trim()
    if (data == "[DONE]") return null
    val root = parseObject(data) ?: return null
    val choice = (root["choices"] as? JsonArray)?.firstOrNull() as? JsonObject ?: return null
    val delta = choice["delta"] as? JsonObject ?: return null
    return delta["reasoning_content"].textContent() ?: delta["reasoning"].textContent()
}

private fun responsesTextDelta(event: SseEvent): String? {
    val data = event.data.trim()
    if (data.isEmpty() || data == "[DONE]") return null
    val root = parseObject(data) ?: return null
    val type = event.event ?: root.string("type")
    if (type != "response.output_text.delta") return null
    return root.string("delta")?.takeIf { it.isNotEmpty() }
}

private fun responsesThinkingDelta(event: SseEvent): String? {
    val data = event.data.trim()
    if (data.isEmpty() || data == "[DONE]") return null
    val root = parseObject(data) ?: return null
    val type = event.event ?: root.string("type")
    if (type != "response.reasoning_summary_text.delta" && type != "response.reasoning_text.delta") return null
    return root.string("delta")?.takeIf { it.isNotEmpty() }
}

private fun anthropicTextDelta(event: SseEvent): String? {
    val root = parseObject(event.data) ?: return null
    val type = event.event ?: root.string("type")
    if (type != "content_block_delta") return null
    val delta = root["delta"] as? JsonObject ?: return null
    if (delta.string("type") != "text_delta") return null
    return delta.string("text")
}

private fun anthropicThinkingDelta(event: SseEvent): String? {
    val root = parseObject(event.data) ?: return null
    val type = event.event ?: root.string("type")
    if (type != "content_block_delta") return null
    val delta = root["delta"] as? JsonObject ?: return null
    if (delta.string("type") != "thinking_delta") return null
    return delta.string("thinking")?.takeIf { it.isNotEmpty() }
}

private fun geminiTextDelta(event: SseEvent): String? {
    val root = parseObject(event.data) ?: return null
    val candidates = root["candidates"] as? JsonArray ?: return null
    val builder = StringBuilder()
    for (candidateElement in candidates) {
        val candidate = candidateElement as? JsonObject ?: continue
        val content = candidate["content"] as? JsonObject ?: continue
        val parts = content["parts"] as? JsonArray ?: continue
        for (partElement in parts) {
            val part = partElement as? JsonObject ?: continue
            if ((part["thought"] as? JsonPrimitive)?.booleanOrNull == true) continue
            part.string("text")?.let { builder.append(it) }
        }
    }
    return builder.toString().ifEmpty { null }
}

private fun geminiThinkingDelta(event: SseEvent): String? {
    val root = parseObject(event.data) ?: return null
    val candidates = root["candidates"] as? JsonArray ?: return null
    val builder = StringBuilder()
    for (candidateElement in candidates) {
        val candidate = candidateElement as? JsonObject ?: continue
        val content = candidate["content"] as? JsonObject ?: continue
        val parts = content["parts"] as? JsonArray ?: continue
        for (partElement in parts) {
            val part = partElement as? JsonObject ?: continue
            if ((part["thought"] as? JsonPrimitive)?.booleanOrNull != true) continue
            part.string("text")?.let { builder.append(it) }
        }
    }
    return builder.toString().ifEmpty { null }
}

private class OpenAiToolCall {
    var id: String? = null
    var name: String? = null
    val arguments = StringBuilder()
}

private fun JsonElement?.tokenCount(): Int? =
    (this as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull?.takeIf { it >= 0 }

private fun reportedUsage(input: Int?, output: Int?, rawRead: JsonElement?): TokenUsage? {
    if (input == null && output == null && rawRead == null) return null
    val read = rawRead.tokenCount()
    val state = when {
        rawRead == null -> CacheReadState.MISSING
        input == null || read == null || read > input -> CacheReadState.INVALID
        else -> CacheReadState.VALID
    }
    return TokenUsage(input ?: 0, output ?: 0, read?.takeIf { state == CacheReadState.VALID }, cacheReadState = state)
}

private fun parseOpenAiUsage(obj: JsonObject?): TokenUsage? {
    if (obj == null) return null
    val rawRead = (obj["prompt_tokens_details"] as? JsonObject)?.get("cached_tokens")
        ?: obj["prompt_cache_hit_tokens"] ?: obj["cached_tokens"]
    return reportedUsage((obj["prompt_tokens"] ?: obj["input_tokens"]).tokenCount(),
        (obj["completion_tokens"] ?: obj["output_tokens"]).tokenCount(), rawRead)
}

private fun parseOpenAiResponse(body: String): ModelReply {
    val events = parseSse(body)
    if (events.isEmpty()) {
        val objectValue = parseObject(body)
        return if (objectValue != null) parseOpenAiMessageObject(objectValue) else {
            ModelReply.Failure("empty-reply", "provider returned no SSE events")
        }
    }
    val text = StringBuilder()
    val thinking = StringBuilder()
    val calls = linkedMapOf<Int, OpenAiToolCall>()
    var usage: TokenUsage? = null
    var finishReason: String? = null
    for (event in events) {
        val data = event.data.trim()
        if (data == "[DONE]") continue
        if (event.event == "error") return ModelReply.Failure("provider-error", providerMessage(data))
        val root = parseObject(data) ?: return ModelReply.Failure("protocol-error", "invalid SSE JSON from provider")
        providerError(root)?.let { return it }
        (root["usage"] as? JsonObject)?.let { parseOpenAiUsage(it)?.let { u -> usage = u } }
        val choice = (root["choices"] as? JsonArray)?.firstOrNull() as? JsonObject ?: continue
        choice.string("finish_reason")?.takeIf { it.isNotBlank() }?.let { finishReason = it }
        val delta = choice["delta"] as? JsonObject
        delta?.get("content")?.textContent()?.let { text.append(it) }
        (delta?.get("reasoning_content")?.textContent() ?: delta?.get("reasoning")?.textContent())
            ?.let { thinking.append(it) }
        val toolCalls = delta?.get("tool_calls") as? JsonArray ?: continue
        for ((position, element) in toolCalls.withIndex()) {
            val item = element as? JsonObject ?: continue
            val index = item.int("index") ?: position
            val call = calls.getOrPut(index) { OpenAiToolCall() }
            item.string("id")?.takeIf { it.isNotBlank() }?.let { call.id = it }
            val function = item["function"] as? JsonObject
            function?.string("name")?.takeIf { it.isNotBlank() }?.let { call.name = it }
            function?.string("arguments")?.let { call.arguments.append(it) }
        }
    }
    return toolCallsReply(
        text = text.toString(),
        calls = calls.mapValues { it.value.toToolCallOrNull() },
        thinking = thinking.toString().ifBlank { null },
        usage = usage,
        finishReason = finishReason,
    )
}

private fun parseOpenAiMessageObject(root: JsonObject): ModelReply {
    providerError(root)?.let { return it }
    val choice = (root["choices"] as? JsonArray)?.firstOrNull() as? JsonObject
    val finishReason = choice?.string("finish_reason")?.takeIf { it.isNotBlank() }
    val message = choice?.get("message") as? JsonObject
        ?: return ModelReply.Failure("protocol-error", "missing choices[0].message")
    val text = message["content"].textContent().orEmpty()
    val thinking = (message["reasoning_content"].textContent() ?: message["reasoning"].textContent())?.ifBlank { null }
    val usage = parseOpenAiUsage(root["usage"] as? JsonObject)
    val calls = linkedMapOf<Int, OpenAiToolCall>()
    val toolCalls = message["tool_calls"] as? JsonArray ?: JsonArray(emptyList())
    for ((position, element) in toolCalls.withIndex()) {
        val item = element as? JsonObject ?: continue
        val index = item.int("index") ?: position
        val call = calls.getOrPut(index) { OpenAiToolCall() }
        item.string("id")?.let { call.id = it }
        val function = item["function"] as? JsonObject
        function?.string("name")?.let { call.name = it }
        function?.string("arguments")?.let { call.arguments.append(it) }
    }
    return toolCallsReply(
        text = text,
        calls = calls.mapValues { it.value.toToolCallOrNull() },
        thinking = thinking,
        usage = usage,
        finishReason = finishReason,
    )
}

private fun OpenAiToolCall.toToolCallOrNull(): ToolCall? {
    val callName = name ?: return null
    val arguments = parseArguments(arguments.toString()) ?: return null
    return ToolCall(id ?: syntheticCallId("call"), callName, arguments)
}

private fun toolCallsReply(
    text: String,
    calls: Map<Int, ToolCall?>,
    thinking: String? = null,
    usage: TokenUsage? = null,
    finishReason: String? = null,
): ModelReply {
    if (calls.values.any { it == null }) {
        if (finishReason == "length") {
            return ModelReply.Failure(
                "empty-reply",
                "model output truncated at max_tokens while streaming tool-call arguments", usage,
            )
        }
        return ModelReply.Failure("tool-arguments", "model returned invalid tool-call arguments", usage)
    }
    val resolved = calls.entries.sortedBy { it.key }.mapNotNull { it.value }
    if (resolved.isEmpty()) {
        return if (text.isNotBlank()) {
            ModelReply.Text(text, thinking, usage)
        } else {
            val detail = when {
                finishReason == "length" ->
                    "model output truncated at max_tokens before emitting text or tool calls"
                thinking != null ->
                    "model emitted reasoning only without visible text or tool calls"
                else -> "model returned no text or tool calls"
            }
            ModelReply.Failure("empty-reply", detail, usage)
        }
    }
    return ModelReply.Calls(resolved, text.ifBlank { null }, thinking, usage)
}

// ---------------------------------------------------------------------------
// OpenAI Responses
// ---------------------------------------------------------------------------

private fun responsesInput(messages: List<AgentMessage>): JsonArray = buildJsonArray {
    var index = 0
    while (index < messages.size) {
        when (val message = messages[index]) {
            is AgentMessage.System -> index += 1 // sent as instructions
            is AgentMessage.User -> {
                add(
                    buildJsonObject {
                        put("role", "user")
                        put(
                            "content",
                            buildJsonArray {
                                if (message.text.isNotEmpty() || message.images.isEmpty()) {
                                    add(buildJsonObject { put("type", "input_text"); put("text", message.text) })
                                }
                                for (img in message.images) {
                                    add(
                                        buildJsonObject {
                                            put("type", "input_image")
                                            put("image_url", "data:${img.mimeType};base64,${img.base64Data}")
                                        },
                                    )
                                }
                            },
                        )
                    },
                )
                index += 1
            }

            is AgentMessage.Assistant -> {
                if (!message.text.isNullOrEmpty()) {
                    add(
                        buildJsonObject {
                            put("role", "assistant")
                            // Responses input messages accept a plain string here;
                            // output_text is an output-item content type, not an
                            // input content type.
                            put("content", message.text)
                        },
                    )
                }
                for (call in message.calls) {
                    add(
                        buildJsonObject {
                            put("type", "function_call")
                            put("call_id", call.id)
                            put("name", call.name)
                            put("arguments", call.arguments.toJsonElement().toString())
                        },
                    )
                }
                index += 1
            }

            is AgentMessage.Tool -> {
                val batchImages = mutableListOf<Pair<String, ModelImagePart>>()
                while (index < messages.size && messages[index] is AgentMessage.Tool) {
                    val tool = messages[index] as AgentMessage.Tool
                    add(
                        buildJsonObject {
                            put("type", "function_call_output")
                            put("call_id", tool.callId)
                            put("output", tool.content)
                        },
                    )
                    for (img in tool.images) {
                        batchImages += tool.name to img
                    }
                    index += 1
                }
                if (batchImages.isNotEmpty()) {
                    val toolNames = batchImages.map { it.first }.distinct().joinToString(", ")
                    add(
                        buildJsonObject {
                            put("role", "user")
                            put(
                                "content",
                                buildJsonArray {
                                    add(
                                        buildJsonObject {
                                            put("type", "input_text")
                                            put(
                                                "text",
                                                "[Visual attachment from tool $toolNames — inspect the image(s) below:]",
                                            )
                                        },
                                    )
                                    for ((_, img) in batchImages) {
                                        add(
                                            buildJsonObject {
                                                put("type", "input_image")
                                                put("image_url", "data:${img.mimeType};base64,${img.base64Data}")
                                            },
                                        )
                                    }
                                },
                            )
                        },
                    )
                }
            }
        }
    }
}

private fun responsesTools(tools: List<ToolSpec>): JsonArray = buildJsonArray {
    for (tool in tools) {
        add(
            buildJsonObject {
                put("type", "function")
                put("name", tool.name)
                put("description", tool.description)
                put("parameters", tool.parameters.toJsonElement())
            },
        )
    }
}

private fun parseResponsesUsage(obj: JsonObject?): TokenUsage? {
    if (obj == null) return null
    val details = obj["input_tokens_details"] ?: obj["prompt_tokens_details"]
    return reportedUsage((obj["input_tokens"] ?: obj["prompt_tokens"]).tokenCount(),
        (obj["output_tokens"] ?: obj["completion_tokens"]).tokenCount(),
        (details as? JsonObject)?.get("cached_tokens"))
}

private fun parseResponsesResponse(body: String): ModelReply {
    val events = parseSse(body)
    if (events.isNotEmpty()) {
        var completed: JsonObject? = null
        val streamedThinking = StringBuilder()
        for (event in events) {
            val data = event.data.trim()
            if (data.isEmpty() || data == "[DONE]") continue
            if (event.event == "error") return ModelReply.Failure("provider-error", providerMessage(data))
            val root = parseObject(data)
                ?: return ModelReply.Failure("protocol-error", "invalid SSE JSON from provider")
            providerError(root)?.let { return it }
            responsesThinkingDelta(event)?.let { streamedThinking.append(it) }
            when (event.event ?: root.string("type")) {
                "response.completed" -> completed = root["response"] as? JsonObject ?: completed
                "response.failed", "response.incomplete" -> {
                    val response = root["response"] as? JsonObject
                    val usage = parseResponsesUsage(response?.get("usage") as? JsonObject)
                    val reason = (response?.get("incomplete_details") as? JsonObject)?.string("reason")
                    val message = response?.let(::providerError)?.message ?: when {
                        (event.event ?: root.string("type")) == "response.failed" -> "provider reported a failed response"
                        reason.isNullOrBlank() -> "provider returned an incomplete response"
                        else -> "provider returned an incomplete response ($reason)"
                    }
                    return ModelReply.Failure("provider-error", message, usage)
                }
                "error" -> return ModelReply.Failure("provider-error", providerMessage(data))
            }
        }
        return if (completed != null) {
            parseResponsesObject(completed, streamedThinking.toString().ifBlank { null })
        } else {
            ModelReply.Failure("empty-reply", "provider returned no completed response")
        }
    }
    val root = parseObject(body) ?: return ModelReply.Failure("protocol-error", "invalid JSON from provider")
    return parseResponsesObject(root, null)
}

private fun parseResponsesObject(root: JsonObject, streamedThinking: String? = null): ModelReply {
    val usage = parseResponsesUsage(root["usage"] as? JsonObject)
    providerError(root)?.let { return it.copy(usage = usage) }
    val status = root.string("status")
    if (status == "failed") {
        return ModelReply.Failure("provider-error", "provider reported a failed response", usage)
    }
    val output = root["output"] as? JsonArray
        ?: return ModelReply.Failure("protocol-error", "missing output array", usage)
    val text = StringBuilder()
    val objectThinking = StringBuilder()
    val calls = mutableListOf<ToolCall>()
    for (element in output) {
        val item = element as? JsonObject ?: continue
        when (item.string("type")) {
            "reasoning" -> {
                val summary = item["summary"] as? JsonArray
                if (summary != null) {
                    for (partElement in summary) {
                        val part = partElement as? JsonObject ?: continue
                        part.string("text")?.let { objectThinking.append(it) }
                    }
                }
            }

            "message" -> {
                val content = item["content"] as? JsonArray ?: continue
                for (partElement in content) {
                    val part = partElement as? JsonObject ?: continue
                    val partType = part.string("type")
                    if (partType == "output_text" || partType == "text") {
                        part.string("text")?.let { text.append(it) }
                    }
                }
            }

            "function_call" -> {
                val name = item.string("name") ?: return ModelReply.Failure("protocol-error", "function_call without name", usage)
                val callId = item.string("call_id") ?: item.string("id") ?: syntheticCallId("call")
                val arguments = parseArguments(item.string("arguments").orEmpty())
                    ?: return ModelReply.Failure("tool-arguments", "model returned invalid tool-call arguments", usage)
                calls += ToolCall(callId, name, arguments)
            }
        }
    }
    val finalThinking = objectThinking.toString().ifBlank { null } ?: streamedThinking
    if (calls.isNotEmpty()) return ModelReply.Calls(calls, text.toString().ifBlank { null }, finalThinking, usage)
    return if (text.isNotBlank()) ModelReply.Text(text.toString(), finalThinking, usage) else {
        ModelReply.Failure("empty-reply", "model returned no text or tool calls", usage)
    }
}

// ---------------------------------------------------------------------------
// Anthropic Messages
// ---------------------------------------------------------------------------

private fun anthropicMessages(messages: List<AgentMessage>): JsonArray = buildJsonArray {
    var index = 0
    while (index < messages.size) {
        when (val message = messages[index]) {
            is AgentMessage.System -> index += 1
            is AgentMessage.User -> {
                add(
                    buildJsonObject {
                        put("role", "user")
                        put(
                            "content",
                            buildJsonArray {
                                for (img in message.images) {
                                    add(
                                        buildJsonObject {
                                            put("type", "image")
                                            put(
                                                "source",
                                                buildJsonObject {
                                                    put("type", "base64")
                                                    put("media_type", img.mimeType)
                                                    put("data", img.base64Data)
                                                },
                                            )
                                        },
                                    )
                                }
                                if (message.text.isNotEmpty() || message.images.isEmpty()) {
                                    add(buildJsonObject { put("type", "text"); put("text", message.text) })
                                }
                            },
                        )
                    },
                )
                index += 1
            }

            is AgentMessage.Assistant -> {
                val content = buildJsonArray {
                    if (!message.text.isNullOrEmpty()) {
                        add(buildJsonObject { put("type", "text"); put("text", message.text) })
                    }
                    for (call in message.calls) {
                        add(
                            buildJsonObject {
                                put("type", "tool_use")
                                put("id", call.id)
                                put("name", call.name)
                                put("input", call.arguments.toJsonElement())
                            },
                        )
                    }
                }
                if (content.isNotEmpty()) {
                    add(buildJsonObject { put("role", "assistant"); put("content", content) })
                }
                index += 1
            }

            is AgentMessage.Tool -> {
                val results = buildJsonArray {
                    while (index < messages.size && messages[index] is AgentMessage.Tool) {
                        val tool = messages[index] as AgentMessage.Tool
                        add(
                            buildJsonObject {
                                put("type", "tool_result")
                                put("tool_use_id", tool.callId)
                                if (tool.images.isEmpty()) {
                                    put("content", tool.content)
                                } else {
                                    put(
                                        "content",
                                        buildJsonArray {
                                            if (tool.content.isNotEmpty()) {
                                                add(buildJsonObject { put("type", "text"); put("text", tool.content) })
                                            }
                                            for (img in tool.images) {
                                                add(
                                                    buildJsonObject {
                                                        put("type", "image")
                                                        put(
                                                            "source",
                                                            buildJsonObject {
                                                                put("type", "base64")
                                                                put("media_type", img.mimeType)
                                                                put("data", img.base64Data)
                                                            },
                                                        )
                                                    },
                                                )
                                            }
                                        },
                                    )
                                }
                            },
                        )
                        index += 1
                    }
                }
                add(buildJsonObject { put("role", "user"); put("content", results) })
            }
        }
    }
}

private fun anthropicTools(tools: List<ToolSpec>): JsonArray = buildJsonArray {
    for (tool in tools) {
        add(
            buildJsonObject {
                put("name", tool.name)
                put("description", tool.description)
                put("input_schema", tool.parameters.toJsonElement())
            },
        )
    }
}

private class AnthropicToolCall {
    var id: String? = null
    var name: String? = null
    val arguments = StringBuilder()
    var initial: JsonObject? = null
}

private fun parseAnthropicResponse(body: String): ModelReply {
    val text = StringBuilder()
    val thinking = StringBuilder()
    val calls = linkedMapOf<Int, AnthropicToolCall>()
    var inputTokens: Int? = null
    var outputTokens: Int? = null
    var cacheRead: JsonElement? = null
    var cacheCreation: JsonElement? = null
    var stopReason: String? = null
    var blockedReason: String? = null
    fun updateUsage(value: JsonObject?) {
        value?.get("input_tokens")?.let { inputTokens = it.tokenCount() }
        value?.get("output_tokens")?.let { outputTokens = it.tokenCount() }
        value?.get("cache_read_input_tokens")?.let { cacheRead = it }
        value?.get("cache_creation_input_tokens")?.let { cacheCreation = it }
    }
    for (event in parseSse(body)) {
        val data = event.data.trim()
        if (data.isEmpty()) continue
        val root = parseObject(data) ?: return ModelReply.Failure("protocol-error", "invalid SSE JSON from provider")
        val type = event.event ?: root.string("type") ?: ""
        providerError(root)?.let { return it }
        when (type) {
            "error" -> return ModelReply.Failure("provider-error", providerMessage(data))
            "message_start" -> {
                updateUsage((root["message"] as? JsonObject)?.get("usage") as? JsonObject)
            }

            "content_block_start" -> {
                val blockIndex = root.int("index") ?: 0
                val block = root["content_block"] as? JsonObject ?: continue
                if (block.string("type") == "tool_use") {
                    val call = calls.getOrPut(blockIndex) { AnthropicToolCall() }
                    block.string("id")?.let { call.id = it }
                    block.string("name")?.let { call.name = it }
                    (block["input"] as? JsonObject)?.takeIf { it.isNotEmpty() }?.let { call.initial = it }
                }
            }

            "content_block_delta" -> {
                val blockIndex = root.int("index") ?: 0
                val delta = root["delta"] as? JsonObject ?: continue
                when (delta.string("type")) {
                    "text_delta" -> delta.string("text")?.let { text.append(it) }
                    "thinking_delta" -> delta.string("thinking")?.let { thinking.append(it) }
                    "input_json_delta" -> {
                        val call = calls.getOrPut(blockIndex) { AnthropicToolCall() }
                        delta.string("partial_json")?.let { call.arguments.append(it) }
                    }
                }
            }

            "message_delta" -> {
                stopReason = (root["delta"] as? JsonObject)?.string("stop_reason") ?: stopReason
                updateUsage(root["usage"] as? JsonObject)
            }

            "message_stop", "content_block_stop", "ping" -> Unit
            else -> {
                if (root.string("type") == "error") return ModelReply.Failure("provider-error", providerMessage(data))
                root.string("block_reason")?.let { blockedReason = it }
            }
        }
    }
    val created = cacheCreation.tokenCount()
    val allInput = inputTokens?.takeIf { cacheCreation == null || created != null }?.let {
        it + (cacheRead.tokenCount() ?: 0) + (created ?: 0)
    }
    val usage = reportedUsage(allInput, outputTokens, cacheRead)?.copy(cacheCreationInputTokens = created)
    if (blockedReason != null) {
        return ModelReply.Failure("provider-blocked", "provider stopped the response: $blockedReason", usage)
    }
    val resolved = calls.entries.sortedBy { it.key }.mapNotNull { (_, call) ->
        val name = call.name ?: return@mapNotNull null
        val arguments = when {
            call.arguments.isNotBlank() -> parseArguments(call.arguments.toString()) ?: return@mapNotNull null
            call.initial != null -> call.initial!!.toPlainMap()
            else -> emptyMap()
        }
        ToolCall(call.id ?: syntheticCallId("call"), name, arguments)
    }
    if (calls.isNotEmpty() && resolved.size != calls.size) {
        return ModelReply.Failure("tool-arguments", "model returned invalid tool-call arguments", usage)
    }
    val finalThinking = thinking.toString().ifBlank { null }
    if (resolved.isNotEmpty()) return ModelReply.Calls(resolved, text.toString().ifBlank { null }, finalThinking, usage)
    if (stopReason == "tool_use") {
        return ModelReply.Failure("protocol-error", "provider stopped for tool_use without a tool call", usage)
    }
    if (text.isNotBlank()) return ModelReply.Text(text.toString(), finalThinking, usage)
    val detail = when {
        stopReason == "max_tokens" -> "model hit max_tokens output limit before emitting visible text or tool calls"
        finalThinking != null -> "model emitted reasoning only without visible text or tool calls"
        else -> "model returned no text or tool calls"
    }
    return ModelReply.Failure("empty-reply", detail, usage)
}

// ---------------------------------------------------------------------------
// Gemini generateContent
// ---------------------------------------------------------------------------

private fun geminiContents(messages: List<AgentMessage>): JsonArray = buildJsonArray {
    var index = 0
    while (index < messages.size) {
        when (val message = messages[index]) {
            is AgentMessage.System -> index += 1
            is AgentMessage.User -> {
                add(
                    buildJsonObject {
                        put("role", "user")
                        put(
                            "parts",
                            buildJsonArray {
                                for (img in message.images) {
                                    add(
                                        buildJsonObject {
                                            put(
                                                "inlineData",
                                                buildJsonObject {
                                                    put("mimeType", img.mimeType)
                                                    put("data", img.base64Data)
                                                },
                                            )
                                        },
                                    )
                                }
                                if (message.text.isNotEmpty() || message.images.isEmpty()) {
                                    add(buildJsonObject { put("text", message.text) })
                                }
                            },
                        )
                    },
                )
                index += 1
            }

            is AgentMessage.Assistant -> {
                val parts = buildJsonArray {
                    if (!message.text.isNullOrEmpty()) {
                        add(buildJsonObject { put("text", message.text) })
                    }
                    for (call in message.calls) {
                        add(
                            buildJsonObject {
                                put(
                                    "functionCall",
                                    buildJsonObject {
                                        put("name", call.name)
                                        put("args", call.arguments.toJsonElement())
                                    },
                                )
                            },
                        )
                    }
                }
                if (parts.isNotEmpty()) {
                    add(buildJsonObject { put("role", "model"); put("parts", parts) })
                }
                index += 1
            }

            is AgentMessage.Tool -> {
                val parts = buildJsonArray {
                    while (index < messages.size && messages[index] is AgentMessage.Tool) {
                        val tool = messages[index] as AgentMessage.Tool
                        add(
                            buildJsonObject {
                                put(
                                    "functionResponse",
                                    buildJsonObject {
                                        put("name", tool.name)
                                        put(
                                            "response",
                                            buildJsonObject { put("content", tool.content) },
                                        )
                                    },
                                )
                            },
                        )
                        for (img in tool.images) {
                            add(
                                buildJsonObject {
                                    put(
                                        "inlineData",
                                        buildJsonObject {
                                            put("mimeType", img.mimeType)
                                            put("data", img.base64Data)
                                        },
                                    )
                                },
                            )
                        }
                        index += 1
                    }
                }
                add(buildJsonObject { put("role", "user"); put("parts", parts) })
            }
        }
    }
}

private fun geminiTools(tools: List<ToolSpec>): JsonArray = buildJsonArray {
    for (tool in tools) {
        add(
            buildJsonObject {
                put("name", tool.name)
                put("description", tool.description)
                put("parameters", geminiSchema(tool.parameters))
            },
        )
    }
}

/**
 * Gemini's function schema uses uppercase type names (OBJECT/STRING/ARRAY),
 * while the tool specs and the other providers use ordinary OpenAPI casing.
 */
private fun geminiSchema(value: Any?): JsonElement = when (value) {
    is Map<*, *> -> buildJsonObject {
        for ((key, child) in value.entries.sortedBy { it.key.toString() }) {
            if (key == "type" && child is String) {
                put("type", child.uppercase())
            } else {
                put(key.toString(), geminiSchema(child))
            }
        }
    }

    is Iterable<*> -> buildJsonArray { for (child in value) add(geminiSchema(child)) }
    is Array<*> -> buildJsonArray { for (child in value) add(geminiSchema(child)) }
    else -> value.toJsonElement()
}

private fun parseGeminiUsage(root: JsonObject): TokenUsage? {
    val meta = root["usageMetadata"] as? JsonObject ?: return null
    val output = (meta["candidatesTokenCount"].tokenCount() ?: 0) + (meta["thoughtsTokenCount"].tokenCount() ?: 0)
    return reportedUsage(meta["promptTokenCount"].tokenCount(), output, meta["cachedContentTokenCount"])
}

private fun parseGeminiResponse(body: String): ModelReply {
    val text = StringBuilder()
    val thinking = StringBuilder()
    val calls = mutableListOf<ToolCall>()
    var finishReason: String? = null
    var blockReason: String? = null
    var usage: TokenUsage? = null
    val events = parseSse(body)
    if (events.isEmpty()) {
        val root = parseObject(body) ?: return ModelReply.Failure("protocol-error", "invalid JSON from provider")
        parseGeminiRoot(root, text, thinking, calls)?.let { return it }
        blockReason = root.geminiBlockReason()
        usage = parseGeminiUsage(root) ?: usage
    } else {
        for (event in events) {
            val data = event.data.trim()
            if (data.isEmpty()) continue
            if (event.event == "error") return ModelReply.Failure("provider-error", providerMessage(data))
            val root = parseObject(data) ?: return ModelReply.Failure("protocol-error", "invalid SSE JSON from provider")
            providerError(root)?.let { return it }
            parseGeminiRoot(root, text, thinking, calls)?.let { return it }
            blockReason = root.geminiBlockReason() ?: blockReason
            finishReason = root.geminiFinishReason() ?: finishReason
            parseGeminiUsage(root)?.let { usage = it }
        }
    }
    val finalThinking = thinking.toString().ifBlank { null }
    if (calls.isNotEmpty()) return ModelReply.Calls(calls, text.toString().ifBlank { null }, finalThinking, usage)
    if (text.isNotBlank()) return ModelReply.Text(text.toString(), finalThinking, usage)
    if (blockReason != null) {
        return ModelReply.Failure("provider-blocked", "provider stopped the response: $blockReason", usage)
    }
    if (finishReason != null && finishReason != "STOP") {
        return ModelReply.Failure("provider-stop", "provider stopped with finish reason $finishReason", usage)
    }
    return ModelReply.Failure("empty-reply", "model returned no text or tool calls", usage)
}

private fun parseGeminiRoot(
    root: JsonObject,
    text: StringBuilder,
    thinking: StringBuilder,
    calls: MutableList<ToolCall>,
): ModelReply? {
    val candidates = root["candidates"] as? JsonArray ?: return null
    for (candidateElement in candidates) {
        val candidate = candidateElement as? JsonObject ?: continue
        val content = candidate["content"] as? JsonObject ?: continue
        val parts = content["parts"] as? JsonArray ?: continue
        for (partElement in parts) {
            val part = partElement as? JsonObject ?: continue
            if ((part["thought"] as? JsonPrimitive)?.booleanOrNull == true) {
                part.string("text")?.let { thinking.append(it) }
                continue
            }
            part.string("text")?.let { text.append(it) }
            val functionCall = part["functionCall"] as? JsonObject ?: continue
            val name = functionCall.string("name")
                ?: return ModelReply.Failure("protocol-error", "Gemini functionCall without name")
            val args = (functionCall["args"] as? JsonObject)?.toPlainMap() ?: emptyMap()
            calls += ToolCall(syntheticCallId("gemini"), name, args)
        }
    }
    return null
}

private fun JsonObject.geminiBlockReason(): String? {
    val feedback = this["promptFeedback"] as? JsonObject ?: return null
    return feedback.string("blockReason")
}

private fun JsonObject.geminiFinishReason(): String? {
    val candidate = (this["candidates"] as? JsonArray)?.firstOrNull() as? JsonObject ?: return null
    return candidate.string("finishReason")
}

// ---------------------------------------------------------------------------
// Small JSON helpers
// ---------------------------------------------------------------------------

private val modelJson = Json {
    ignoreUnknownKeys = true
    isLenient = true
}

private fun parseObject(text: String): JsonObject? = try {
    modelJson.parseToJsonElement(text) as? JsonObject
} catch (_: Exception) {
    null
}

/**
 * Gemini never issues call ids and the other protocols omit them on malformed
 * chunks. A per-response counter would repeat ids across responses, and the id
 * is also the approval binding key — a decision delayed past one call would
 * then land on the next call that reused the same id.
 */
private fun syntheticCallId(prefix: String): String = "$prefix-${UUID.randomUUID()}"

private fun parseArguments(raw: String): Map<String, Any?>? {
    if (raw.isBlank()) return emptyMap()
    val value = parseObject(raw) ?: return null
    return value.toPlainMap()
}

private fun JsonObject.toPlainMap(): Map<String, Any?> =
    entries.associate { (key, value) -> key to value.toPlain() }

private fun JsonElement.toPlain(): Any? = when (this) {
    is JsonNull -> null
    is JsonPrimitive -> when {
        isString -> content
        booleanOrNull != null -> booleanOrNull
        longOrNull != null -> longOrNull
        doubleOrNull != null -> doubleOrNull
        else -> content
    }

    is JsonObject -> toPlainMap()
    is JsonArray -> map { it.toPlain() }
}

private fun Any?.toJsonElement(): JsonElement = when (this) {
    null -> JsonNull
    is JsonElement -> this
    is String -> JsonPrimitive(this)
    is Boolean -> JsonPrimitive(this)
    is Int -> JsonPrimitive(this)
    is Long -> JsonPrimitive(this)
    is Double -> JsonPrimitive(this)
    is Float -> JsonPrimitive(this)
    is Number -> JsonPrimitive(this.toString())
    is Map<*, *> -> buildJsonObject {
        for ((key, value) in this@toJsonElement.entries.sortedBy { it.key.toString() }) {
            put(key.toString(), value.toJsonElement())
        }
    }

    is Iterable<*> -> buildJsonArray { for (value in this@toJsonElement) add(value.toJsonElement()) }
    is Array<*> -> buildJsonArray { for (value in this@toJsonElement) add(value.toJsonElement()) }
    else -> JsonPrimitive(this.toString())
}

private fun JsonObject.string(name: String): String? =
    (this[name] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.int(name: String): Int? =
    (this[name] as? JsonPrimitive)?.intOrNull

private fun JsonElement?.textContent(): String? = when (this) {
    is JsonPrimitive -> if (isString) content else null
    is JsonArray -> mapNotNull { part ->
        (part as? JsonObject)?.string("text")
    }.joinToString("").ifBlank { null }

    else -> null
}

private fun providerError(root: JsonObject): ModelReply.Failure? {
    val error = root["error"] as? JsonObject ?: return null
    val message = error.string("message") ?: "provider returned an error"
    return ModelReply.Failure("provider-error", message.take(500))
}

private fun providerMessage(data: String): String {
    val root = parseObject(data)
    val error = root?.get("error") as? JsonObject
    return error?.string("message")?.take(500) ?: data.replace(Regex("\\s+"), " ").take(500)
}


/**
 * Cloud credentials must not cross a plaintext public network. HTTPS is
 * required; HTTP is allowed only for an explicit loopback test endpoint.
 */
fun modelBaseUrlAllowed(baseUrl: String): Boolean {
    val uri = try {
        URI(baseUrl.trim())
    } catch (_: Exception) {
        return false
    }
    return when (uri.scheme?.lowercase()) {
        "https" -> true
        "http" -> uri.host?.lowercase() in setOf("127.0.0.1", "localhost", "::1", "[::1]")
        else -> false
    }
}
