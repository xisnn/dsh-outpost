package com.dshpocket.agent.core

import kotlinx.serialization.json.*

/** Expands only string values. An item cannot select a different tool or inject argument keys. */
class DoEachTool(
    private val stopped: () -> Boolean,
    private val publish: (Progress) -> Unit,
    private val ledger: CheckpointLedger?,
    private val executeChild: (ToolCall, () -> Unit) -> ToolStatus,
) : AgentTool {
    constructor(stopped: () -> Boolean, publish: (Progress) -> Unit, executeChild: (ToolCall) -> ToolStatus) :
        this(stopped, publish, null, { call, mark -> mark(); executeChild(call) })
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
    override val spec = ToolSpec("do_each", "Run one tool template for each item. Use {{item}} in argument values. For phone collection use phone_do_steps with route.item={{item}} and a verified rule. A stopped route preserves completed items and stops the batch.", mapOf(
        "type" to "object", "required" to listOf("items", "instruction"), "additionalProperties" to false,
        "properties" to mapOf("items" to mapOf("type" to "array", "minItems" to 1, "maxItems" to 32, "items" to mapOf("type" to "string")),
            "instruction" to mapOf("type" to "object", "required" to listOf("tool", "arguments"), "properties" to mapOf(
                "tool" to mapOf("type" to "string"), "arguments" to mapOf("type" to "object"))))))

    override fun execute(call: ToolCall): ToolOutput {
        val items = call.arguments["items"] as? List<*> ?: error("items required")
        require(items.size in 1..32 && items.all { it is String && it.isNotBlank() && it.length <= 512 })
        val instruction = call.arguments["instruction"] as? Map<*, *> ?: error("instruction required")
        val name = instruction["tool"] as? String ?: error("tool required")
        val arguments = instruction["arguments"] as? Map<*, *> ?: error("arguments required")
        val route = name == "phone_do_steps"
        if (ledger != null && name in setOf("phone_tap", "phone_tap_xy", "phone_type", "phone_gesture")) {
            return ToolOutput(ToolStatus.DENIED, "VERIFIED_ROUTE_REQUIRED: 请用带条目和核验条件的 phone_do_steps")
        }
        require(name != "do_each" && (!route || (arguments["route"] as? Map<*, *>)?.get("item") == "{{item}}")) { "nested batch requires a verified item route" }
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
        val signature = digestArguments(mapOf("tool" to name, "arguments" to arguments))
        fun progress(index: Int) = Progress(states.toList(), index + 1,
            "第 "+(index+1)+" 项")
        publish(progress(0))
        for ((index, raw) in items.withIndex()) {
            if (stopped()) {
                for (i in index until items.size) states[i] = "skipped"
                publish(progress(index))
                if (ledger != null) return ToolOutput(ToolStatus.DENIED, progress(index).json() + "\n" + ledger.summary())
                break
            }
            states[index] = "running"; publish(progress(index))
            val journal = ledger.takeUnless { route }
            val item = CheckpointLedger.Item(name, redactRunCredentials(raw as String).take(130),
                digestArguments(mapOf("instruction" to signature, "item" to raw)))
            val existing = journal?.get(item)
            var dispatched = false
            if (existing?.completed == true) {
                states[index] = "completed"; publish(progress(index)); continue
            }
            val status = try {
                val args = arguments.entries.associate { (k,v) -> (k as String) to expand(v, raw, 0) }
                if (existing != null) ToolStatus.DENIED else {
                    executeChild(ToolCall(call.id + "." + index, name, args)) {
                        journal?.begin(item, signature)
                        dispatched = true
                    }.also {
                        if (it == ToolStatus.OK) journal?.confirm(item, signature, name)
                    }
                }
            } catch (_: Exception) { ToolStatus.ERROR }
            states[index] = if (status == ToolStatus.OK) "completed" else if (stopped()) "skipped" else "failed"
            publish(progress(index))
            if ((route || existing != null || journal != null && dispatched) && status != ToolStatus.OK) {
                if (journal != null) journal.stop("第 " + (index + 1) + " 项 · " + item.item, "RESULT_UNCERTAIN", name)
                for (i in index + 1 until items.size) states[i] = "skipped"
                publish(progress(index))
                return ToolOutput(ToolStatus.DENIED, progress(index).json() + "\n" + ledger?.summary().orEmpty())
            }
        }
        val result = progress(items.lastIndex).json()
        if (!route || ledger == null) return ToolOutput(ToolStatus.OK, result)
        val entries = ledger.entries().filter { it.completed }.takeLast(32).map { JsonObject(it.json() - "signature") }
        return ToolOutput(ToolStatus.OK, JsonObject(Json.parseToJsonElement(result).jsonObject + ("entries" to JsonArray(entries))).toString())
    }
}
