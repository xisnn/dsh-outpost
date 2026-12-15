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

enum class CacheReadState { MISSING, VALID, INVALID }

data class ModelAttempt(val usage: TokenUsage?) {
    val cacheReadState = usage?.cacheReadState ?: CacheReadState.MISSING
}

data class ModelUsageTotals(
    val tokens: TokenUsage = TokenUsage(),
    val attempts: Int = 0,
    val usageReports: Int = 0,
    val cacheReadReports: Int = 0,
    val invalidReports: Int = 0,
) {
    val missingReports get() = attempts - usageReports
    val cacheMissingReports get() = attempts - cacheReadReports - invalidReports

    operator fun plus(attempt: ModelAttempt) = ModelUsageTotals(
        tokens = attempt.usage?.let { tokens + it } ?: tokens,
        attempts = attempts + 1,
        usageReports = usageReports + if (attempt.usage != null) 1 else 0,
        cacheReadReports = cacheReadReports + if (attempt.cacheReadState == CacheReadState.VALID) 1 else 0,
        invalidReports = invalidReports + if (attempt.cacheReadState == CacheReadState.INVALID) 1 else 0,
    )
}

data class TokenUsage(
    val inputTokens: Int = 0,
    val outputTokens: Int = 0,
    val cachedInputTokens: Int? = null,
    val cacheCreationInputTokens: Int? = null,
    val measuredInputTokens: Int = if (cachedInputTokens == null) 0 else inputTokens,
    val cacheReadState: CacheReadState = if (cachedInputTokens == null) CacheReadState.MISSING else CacheReadState.VALID,
) {
    val totalTokens: Int
        get() = inputTokens + outputTokens

    operator fun plus(other: TokenUsage): TokenUsage = TokenUsage(
        inputTokens = inputTokens + other.inputTokens,
        outputTokens = outputTokens + other.outputTokens,
        cachedInputTokens = addReported(cachedInputTokens, other.cachedInputTokens),
        cacheCreationInputTokens = addReported(cacheCreationInputTokens, other.cacheCreationInputTokens),
        measuredInputTokens = measuredInputTokens + other.measuredInputTokens,
        cacheReadState = when {
            cacheReadState == CacheReadState.INVALID || other.cacheReadState == CacheReadState.INVALID -> CacheReadState.INVALID
            cacheReadState == CacheReadState.VALID || other.cacheReadState == CacheReadState.VALID -> CacheReadState.VALID
            else -> CacheReadState.MISSING
        },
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
