package com.dshpocket.agent.core

import kotlinx.serialization.json.*

/** Expands only string values. An item cannot select a different tool or inject argument keys. */
class DoEachTool(
    private val stopped: () -> Boolean,
    private val publish: (Progress) -> Unit,
    private val executeChild: (ToolCall) -> ToolStatus,
) : AgentTool {
    data class Progress(val statuses: List<String>, val current: Int, val item: String) {
        val done get() = statuses.count { it == "completed" || it == "failed" || it == "skipped" }
        fun json() = buildJsonObject {
            put("current", current); put("item", redactRunCredentials(item)); put("done", done); put("total", statuses.size)
            putJsonArray("statuses") { statuses.forEach { add(it) } }
        }.toString()
        fun summary() = "批量执行共 "+statuses.size+" 项，完成 "+statuses.count { it == "completed" }+
            " 项，失败 "+statuses.count { it == "failed" }+" 项，跳过 "+statuses.count { it == "skipped" }+" 项。" +
            if (statuses.contains("skipped") && statuses.contains("completed")) " 已完成条目序号：" +
                statuses.indices.filter { statuses[it] == "completed" }.joinToString("、") { (it + 1).toString() } else ""
    }
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec("do_each", "Run one tool instruction template for each explicit item in order. Use {{item}} in argument values. A failed item does not stop the batch.", mapOf(
        "type" to "object", "required" to listOf("items", "instruction"), "additionalProperties" to false,
        "properties" to mapOf("items" to mapOf("type" to "array", "minItems" to 1, "maxItems" to 32, "items" to mapOf("type" to "string")),
            "instruction" to mapOf("type" to "object", "required" to listOf("tool", "arguments"), "properties" to mapOf(
                "tool" to mapOf("type" to "string"), "arguments" to mapOf("type" to "object"))))))

    override fun execute(call: ToolCall): ToolOutput {
        val items = call.arguments["items"] as? List<*> ?: error("items required")
        require(items.size in 1..32 && items.all { it is String && it.isNotBlank() && it.length <= 512 })
        val instruction = call.arguments["instruction"] as? Map<*, *> ?: error("instruction required")
        val name = instruction["tool"] as? String ?: error("tool required")
        require(name !in setOf("do_each", "phone_do_steps")) { "nested batches are unavailable" }
        val arguments = instruction["arguments"] as? Map<*, *> ?: error("arguments required")
        require(canonical(arguments).length <= 16384)
        fun expand(value: Any?, item: String, depth: Int): Any? {
            require(depth <= 12)
            return when (value) {
                is String -> value.replace("{{item}}", item)
                is Map<*, *> -> value.entries.associate { (k,v) -> (k as String) to expand(v, item, depth + 1) }
                is List<*> -> value.map { expand(it, item, depth + 1) }
                else -> value
            }
        }
        val states = MutableList(items.size) { "pending" }
        fun progress(index: Int) = Progress(states.toList(), index + 1,
            if (name in setOf("phone_type", "phone_clipboard_write")) "第 "+(index+1)+" 项" else items[index].toString().take(48))
        publish(progress(0))
        for ((index, raw) in items.withIndex()) {
            if (stopped()) {
                for (i in index until items.size) states[i] = "skipped"
                publish(progress(index)); break
            }
            states[index] = "running"; publish(progress(index))
            val status = try {
                val args = arguments.entries.associate { (k,v) -> (k as String) to expand(v, raw as String, 0) }
                executeChild(ToolCall(call.id + "." + index, name, args))
            } catch (_: Exception) { ToolStatus.ERROR }
            states[index] = if (status == ToolStatus.OK) "completed" else if (stopped()) "skipped" else "failed"
            publish(progress(index))
        }
        return ToolOutput(ToolStatus.OK, progress(items.lastIndex).json())
    }
}
