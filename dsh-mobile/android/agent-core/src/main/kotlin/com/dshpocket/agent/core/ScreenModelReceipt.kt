package com.dshpocket.agent.core

import kotlinx.serialization.json.*

object ScreenModelReceipt {
    private val columns = listOf("id", "path", "text", "description", "hintText", "resourceId", "class",
        "clickable", "editable", "scrollable", "enabled", "password", "masked", "bounds")
    private val fields = JsonArray(columns.map(::JsonPrimitive))
    private val labels = setOf("text", "description", "hintText")
    private val extras = listOf("treeChanges", "visibleText", "ocrLines")
    private const val OMITTED = """{"modelTruncated":true,"usable":false,"observe":"phone_screen before acting"}"""

    fun project(name: String, content: String, limit: Int): String? {
        if (!name.startsWith("phone_") || !content.contains("\"elements\"")) return null
        val start = content.indexOf('{')
        val end = content.lastIndexOf('}')
        if (start !in 0 until end) return null
        val root = runCatching { Json.parseToJsonElement(content.substring(start, end + 1)).jsonObject }.getOrNull() ?: return null
        val nested = root["screen"] as? JsonObject
        val screen = nested ?: root
        val elements = screen["elements"] as? JsonArray ?: return null
        if (screen["screenId"] == null || screen["fields"]?.let { it != fields } == true) return null
        if (screen["fields"] == null && elements.any { it !is JsonObject }) return null
        val prefix = content.substring(0, start)
        val suffix = content.substring(end + 1)
        val envelope = if (nested == null) 0 else JsonObject(root - "screen").toString().length + 12
        val budget = limit - prefix.length - suffix.length - envelope
        if (budget < 650) return if (nested == null) OMITTED else
            JsonObject(root + ("screen" to Json.parseToJsonElement(OMITTED))).toString().takeIf { it.length <= limit } ?: OMITTED
        val projected = reduce(screen, budget)
        val body = if (nested == null) projected else JsonObject(root + ("screen" to projected))
        return (prefix + body + suffix).takeIf { it.length <= limit } ?: OMITTED
    }

    private fun reduce(screen: JsonObject, limit: Int): JsonObject {
        val metadata = (screen - extras - setOf("tree", "elements", "fields", "nextOffset", "observe")).toMutableMap()
        val blocked = listOf("sensitive", "locked").any { screen[it]?.jsonPrimitive?.booleanOrNull == true } ||
            screen["error"]?.let { it != JsonNull } == true
        if (blocked) return JsonObject(metadata + ("usable" to JsonPrimitive(false)))
        val tree = (screen["tree"] as? JsonObject)?.values.orEmpty().flatMap { it as? JsonArray ?: emptyList() }
            .filterIsInstance<JsonObject>().associateBy { it["id"] }
        val source = screen.getValue("elements").jsonArray
        val indexed = screen["fields"] == fields
        val offset = screen["offset"]?.jsonPrimitive?.intOrNull ?: 0
        val rows = if (indexed) source else source.drop(offset.coerceIn(0, source.size))
        var shortened = screen["modelTruncated"]?.jsonPrimitive?.booleanOrNull == true
        metadata["fields"] = fields
        metadata["totalElements"] = screen["totalElements"] ?: JsonPrimitive(source.size)
        for (key in extras) {
            val value = screen[key] ?: continue
            val budget = if (limit < 3000) 120 else minOf(1500, limit / 8)
            if (value.toString().length <= budget) metadata[key] = value else {
                shortened = true
                if (value is JsonArray) metadata[key] = bounded(value, budget)
                if (value is JsonObject) metadata[key] = buildJsonObject {
                    for ((kind, changes) in value) if (changes is JsonArray) {
                        put(kind + "Count", changes.size)
                        put(kind, bounded(changes.map { (it as? JsonObject)?.get("path") ?: it }, budget / 2))
                    }
                    put("partial", true)
                }
            }
        }
        var remaining = limit - JsonObject(metadata).toString().length - 180
        val kept = sortedMapOf<Int, JsonElement>()
        val order = if (rows.size < 2) rows.indices.toList() else listOf(0, rows.lastIndex) + (1 until rows.lastIndex)
        for (index in order) {
            val raw = rows[index]
            val row = if (indexed) raw else {
                val node = raw.jsonObject
                val redacted = listOf("password", "masked").any { node[it]?.jsonPrimitive?.booleanOrNull == true }
                JsonArray(columns.map { key ->
                    val value = node[key] ?: when (key) {
                        "path" -> tree[node["id"]]?.get("path") ?: JsonNull
                        "masked" -> JsonPrimitive(false)
                        else -> JsonNull
                    }
                    if (key in labels && redacted) JsonNull else if (key in labels && value is JsonPrimitive && value.content.length > 256) {
                        shortened = true
                        JsonPrimitive(value.content.take(255).dropLastWhile { it.isHighSurrogate() } + "…")
                    } else value
                })
            }
            val cost = row.toString().length + 1
            if (cost > remaining) {
                if (index == rows.lastIndex) continue
                break
            }
            kept[index] = row
            remaining -= cost
        }
        if (kept.size < rows.size || shortened) {
            metadata["modelTruncated"] = JsonPrimitive(true)
            val gap = rows.indices.firstOrNull { it !in kept }
            if (gap != null && !indexed) metadata["nextOffset"] = JsonPrimitive(offset + gap)
            else screen["nextOffset"]?.let { metadata["nextOffset"] = it }
            metadata["observe"] = JsonPrimitive("Re-read phone_screen with offset on the current page. Verify IDs before acting.")
        }
        metadata["elements"] = JsonArray(kept.values.toList())
        return JsonObject(metadata)
    }

    private fun bounded(values: List<JsonElement>, budget: Int): JsonArray {
        var remaining = budget
        return JsonArray(values.takeWhile { value ->
            remaining -= value.toString().length + 1
            remaining >= 0
        })
    }
}
