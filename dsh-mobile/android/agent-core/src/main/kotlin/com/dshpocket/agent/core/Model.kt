package com.dshpocket.agent.core

enum class ThinkingEffort {
    AUTO,
    OFF,
    LOW,
    MEDIUM,
    HIGH,
    ;

    companion object {
        fun fromWire(value: String?): ThinkingEffort = entries.firstOrNull {
            it.name.equals(value?.trim(), ignoreCase = true)
        } ?: AUTO
    }
}

data class TokenUsage(
    val inputTokens: Int = 0,
    val outputTokens: Int = 0,
    val cachedInputTokens: Int? = null,
    val cacheCreationInputTokens: Int? = null,
    val measuredInputTokens: Int = if (cachedInputTokens == null) 0 else inputTokens,
) {
    val totalTokens: Int
        get() = inputTokens + outputTokens

    operator fun plus(other: TokenUsage): TokenUsage = TokenUsage(
        inputTokens = inputTokens + other.inputTokens,
        outputTokens = outputTokens + other.outputTokens,
        cachedInputTokens = addReported(cachedInputTokens, other.cachedInputTokens),
        cacheCreationInputTokens = addReported(cacheCreationInputTokens, other.cacheCreationInputTokens),
        measuredInputTokens = measuredInputTokens + other.measuredInputTokens,
    )

    private fun addReported(left: Int?, right: Int?): Int? =
        if (left == null && right == null) null else (left ?: 0) + (right ?: 0)
}

data class ModelRequest(
    val messages: List<AgentMessage>,
    val tools: List<ToolSpec>,
    val sessionId: String? = null,
)

sealed interface ModelReply {
    val usage: TokenUsage?
    data class Text(
        val text: String,
        val thinking: String? = null,
        override val usage: TokenUsage? = null,
    ) : ModelReply

    data class Calls(
        val calls: List<ToolCall>,
        val text: String? = null,
        val thinking: String? = null,
        override val usage: TokenUsage? = null,
    ) : ModelReply

    data class Failure(val code: String, val message: String, override val usage: TokenUsage? = null) : ModelReply
}

/**
 * Provider-neutral model boundary. Adapters (OpenAI-compatible Chat Completions,
 * OpenAI Responses, Anthropic Messages, Gemini generateContent) normalize their
 * streaming/tool-call differences into [ModelReply].
 */
interface ModelClient {
    fun complete(request: ModelRequest): ModelReply

    /** P6-next #25: abort an in-flight request on stop; default no-op. */
    fun cancelInFlight() {}
}

/** Optional capability: providers that can stream text and thinking deltas while producing the final reply. */
interface StreamingModelClient : ModelClient {
    fun complete(request: ModelRequest, onText: (String) -> Unit): ModelReply

    fun complete(
        request: ModelRequest,
        onText: (String) -> Unit,
        onThinking: (String) -> Unit,
    ): ModelReply = complete(request, onText)
}
