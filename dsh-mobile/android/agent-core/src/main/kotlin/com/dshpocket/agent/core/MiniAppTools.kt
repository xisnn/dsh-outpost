package com.dshpocket.agent.core

import kotlinx.serialization.json.*

fun miniAppTools(store: MiniAppStore, onDefined: (JsonObject) -> Unit = {}): List<AgentTool> {
    val definitions = listOf("miniappId", "name", "icon", "description", "html")
    val usage = "Use one self-contained HTML document, inline styles and scripts. Offline. window.RureaMiniApp synchronous methods: getData(key), setData(key,value), listRecords(), appendRecord(value), deleteRecord(recordId), getTheme(). Records have id, at (epoch ms), value. Use var(--bg), var(--surface), var(--text), var(--accent)."
    fun tool(name: String, description: String, required: List<String>, optional: List<String> = emptyList(),
             run: (Map<String, String>) -> JsonElement): AgentTool = object : AgentTool {
        override val risk = if (name in setOf("miniapp_list", "miniapp_read_data")) ToolRisk.READ else ToolRisk.WRITE
        override val spec = ToolSpec(name, description, mapOf("type" to "object", "additionalProperties" to false,
            "properties" to (required + optional).associateWith { field -> when (field) {
                "miniappId" -> mapOf("type" to "string", "pattern" to "^[a-z][a-z0-9_-]{0,47}$")
                "op" -> mapOf("type" to "string", "enum" to listOf("append", "insert", "replace"))
                "valueJson" -> mapOf("type" to "string", "description" to "A serialized JSON value, maximum 8192 UTF-8 bytes")
                else -> mapOf("type" to "string")
            } }, "required" to required))
        override fun execute(call: ToolCall): ToolOutput {
            require(call.arguments.keys.containsAll(required) && (required + optional).containsAll(call.arguments.keys))
            val args = call.arguments.mapValues { (_, v) -> requireNotNull(v as? String) }
            return ToolOutput(ToolStatus.OK, run(args).toString())
        }
    }
    fun define(args: Map<String, String>, update: Boolean) = store.define(buildJsonObject {
        args.forEach { (k, v) -> put(if (k == "miniappId") "id" else k, v) }
    }, update).also(onDefined)
    return listOf(
        tool("miniapp_create", "Create a new local mini app. $usage", definitions) { define(it, false) },
        tool("miniapp_update", "Replace the definition of an existing app, retaining its data. $usage", definitions) { define(it, true) },
        tool("miniapp_list", "List local mini apps with their IDs and descriptions.", emptyList()) { store.list() },
        tool("miniapp_read_data", "Read this app's KV and timestamped records. Optionally read just one key.", listOf("miniappId"), listOf("key")) { args ->
            val data = store.data(args.getValue("miniappId"))
            if ("key" in args) data.getValue("kv").jsonObject[MiniAppStore.key(args.getValue("key"))] ?: JsonNull else data
        },
        tool("miniapp_write_data", "Append a record, insert a new key or replace a key with approval. Scheduled tasks can append and insert.",
            listOf("miniappId", "op", "valueJson"), listOf("key")) { args ->
            val id = args.getValue("miniappId")
            val value = MiniAppStore.parse(args.getValue("valueJson"), MiniAppStore.VALUE_BYTES)
            when (args.getValue("op")) {
                "append" -> { require("key" !in args); store.append(id, value) }
                "insert", "replace" -> { store.set(id, args.getValue("key"), value, args["op"] == "replace"); JsonPrimitive(true) }
                else -> error("无效的数据操作")
            }
        },
        tool("miniapp_delete", "Delete a mini app and all its data after confirmation.", listOf("miniappId")) {
            store.delete(it.getValue("miniappId")); JsonPrimitive(true)
        },
    )
}
