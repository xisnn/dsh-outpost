package com.dshpocket.agent.core

import java.util.UUID
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun promptCacheKey(sessionId: String?): String? = sessionId?.takeIf(String::isNotBlank)?.let {
    UUID.nameUUIDFromBytes(("rurea/session/" + it).toByteArray(Charsets.UTF_8)).toString()
}

private val ephemeral = JsonObject(mapOf("type" to JsonPrimitive("ephemeral")))
internal fun JsonObject.cacheBreakpoint() = JsonObject(this + ("cache_control" to ephemeral))

internal fun JsonArray.markLastBlock(mark: (JsonObject) -> JsonObject): JsonArray {
    val last = lastOrNull() as? JsonObject ?: return this
    return JsonArray(dropLast(1) + mark(last))
}

/** Anthropic allows at most four explicit breakpoints per request; never exceed it. */
internal const val MAX_CACHE_BREAKPOINTS = 4

/**
 * Count explicit `cache_control` breakpoints in an already-encoded Anthropic request body.
 * Used by tests and by the guard below so the hard provider limit can never be exceeded.
 */
internal fun countCacheBreakpoints(body: JsonObject): Int {
    var count = 0
    fun walk(element: kotlinx.serialization.json.JsonElement) {
        when (element) {
            is JsonObject -> {
                if (element.containsKey("cache_control")) count += 1
                element.values.forEach(::walk)
            }
            is JsonArray -> element.forEach(::walk)
            else -> Unit
        }
    }
    walk(body)
    return count
}

/**
 * Mark the last content block of one encoded message with a moving breakpoint.
 * Returns the array unchanged when the message has no block array to mark.
 */
private fun JsonArray.markTailMessage(): JsonArray = markLastBlock { message ->
    val blocks = message["content"] as? JsonArray ?: return@markLastBlock message
    JsonObject(message + ("content" to blocks.markLastBlock(JsonObject::cacheBreakpoint)))
}

/**
 * Anthropic cache layout, four breakpoints at most:
 *
 * 1. `system`  — static prefix (added by the caller).
 * 2. `tools`   — tool table tail (added by the caller).
 * 3. `prior`   — end of the preceding user turn, so a new turn re-reads the whole history.
 * 4. `tail`    — moving breakpoint on the newest message of the current turn, but only once the
 *    turn has actually produced tool traffic after [boundary]. This is what makes step K+1 of a
 *    tool loop read step K's tool results from cache instead of recomputing them.
 *
 * Breakpoint 4 is skipped whenever it would land on the same message already carrying breakpoint 3
 * (single-step turns), so the count stays ≤ 3 for plain chat and never exceeds the provider limit.
 */
internal fun cachedHistory(messages: List<AgentMessage>, encode: (List<AgentMessage>) -> JsonArray): JsonArray {
    val currentUser = messages.indexOfLast { it is AgentMessage.User && !it.reminder }
    val compactedEnd = messages.indexOfLast { it is AgentMessage.Assistant && it.closesCompactedHistory }
    val boundary = maxOf(currentUser, compactedEnd + 1)
    if (boundary <= 0) return encode(messages)
    val history = encode(messages.subList(0, boundary)).markTailMessage()
    val tail = encode(messages.subList(boundary, messages.size))
    // The current turn has produced tool traffic when the tail carries a Tool result, i.e. the
    // encoded tail ends with a user-role tool_result batch rather than the plain current user turn.
    val tailHasToolTraffic = messages.subList(boundary, messages.size).any { it is AgentMessage.Tool }
    if (!tailHasToolTraffic || tail.isEmpty()) return JsonArray(history + tail)
    return JsonArray(history + tail.markTailMessage())
}
