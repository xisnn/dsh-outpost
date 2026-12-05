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

/** Count an explicit history breakpoint at the end of the preceding user turn. */
internal fun cachedHistory(messages: List<AgentMessage>, encode: (List<AgentMessage>) -> JsonArray): JsonArray {
    val currentUser = messages.indexOfLast { it is AgentMessage.User && !it.reminder }
    val compactedEnd = messages.indexOfLast { it is AgentMessage.Assistant && it.closesCompactedHistory }
    val boundary = maxOf(currentUser, compactedEnd + 1)
    if (boundary <= 0) return encode(messages)
    val history = encode(messages.subList(0, boundary)).markLastBlock { message ->
        val blocks = message["content"] as? JsonArray ?: return@markLastBlock message
        JsonObject(message + ("content" to blocks.markLastBlock(JsonObject::cacheBreakpoint)))
    }
    return JsonArray(history + encode(messages.subList(boundary, messages.size)))
}
