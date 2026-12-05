package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import java.nio.file.Files
import java.nio.file.Path

/** One private journal per logical task. A pending row is written before dispatch. */
class CheckpointLedger(directory: Path, runId: String, resumedFrom: String? = null) {
    data class Item(val source: String, val item: String, val operation: String) {
        val key get() = digestArguments(mapOf("source" to source, "item" to item, "operation" to operation))
    }
    data class Row(val item: Item, val signature: String, val completed: Boolean, val evidence: String) {
        fun json() = buildJsonObject {
            put("source", item.source); put("item", item.item); put("operation", item.operation)
            put("signature", signature); put("completed", completed); put("evidence", evidence)
        }
    }
    private val file: Path
    init {
        fun folder(id: String): Path {
            require(id !in setOf(".", "..") && id.matches(Regex("[A-Za-z0-9._-]{1,100}")))
            return directory.resolve(id)
        }
        val alias = folder(runId).resolve("owner")
        fun owner(id: String) = folder(id).resolve("owner").takeIf(Files::exists)?.toFile()?.readText() ?: id
        val logicalId = (resumedFrom ?: runId).let(::owner)
        file = folder(logicalId).resolve("ledger.json")
        if (resumedFrom != null) StorageMigrator.atomicWriteBytes(alias, logicalId.toByteArray(), requireAtomicMove = true)
    }
    private fun read(): JsonObject {
        if (!Files.exists(file)) return buildJsonObject { put("version", 1); put("rows", JsonObject(emptyMap())) }
        require(Files.size(file) <= 1_500_000) { "CHECKPOINT_CAPACITY" }
        return Json.parseToJsonElement(file.toFile().readText()).jsonObject.also {
            require(it.getValue("version").jsonPrimitive.int == 1 && it.getValue("rows") is JsonObject) { "CHECKPOINT_INVALID" }
        }
    }
    private fun write(data: JsonObject) {
        val bytes = data.toString().toByteArray()
        require(bytes.size <= 1_500_000) { "CHECKPOINT_CAPACITY" }
        StorageMigrator.atomicWriteBytes(file, bytes, requireAtomicMove = true)
    }
    private fun rows(doc: JsonObject) = doc.getValue("rows").jsonObject
    private fun decode(raw: JsonElement): Row {
        val obj = raw.jsonObject
        fun value(key: String) = obj.getValue(key).jsonPrimitive.content
        return Row(Item(value("source"), value("item"), value("operation")), value("signature"),
            obj.getValue("completed").jsonPrimitive.boolean, value("evidence"))
    }
    fun get(item: Item): Row? = synchronized(lock) { rows(read())[item.key]?.let(::decode) }
    fun entries(): List<Row> = synchronized(lock) { rows(read()).values.map(::decode) }
    fun active() = Files.exists(file)
    fun phoneDisplay(): Int? = synchronized(lock) { read()["display"]?.jsonPrimitive?.int }
    fun bindDisplay(display: Int): Boolean = synchronized(lock) {
        if (display < 0) return@synchronized false
        val doc = read()
        val prior = doc["display"]?.jsonPrimitive?.int
        if (prior == null) write(JsonObject(doc + ("display" to JsonPrimitive(display))))
        prior == null || (prior == 0) == (display == 0)
    }
    fun begin(item: Item, signature: String, preparedEvidence: String = "") = update(item, signature, false, preparedEvidence)
    fun confirm(item: Item, signature: String, evidence: String) = update(item, signature, true, evidence)
    private fun update(item: Item, signature: String, completed: Boolean, evidence: String) = synchronized(lock) {
        val doc = read(); val rows = rows(doc); val old = rows[item.key]?.let(::decode)
        require(old == null || old.signature == signature) { "CHECKPOINT_RULE_CHANGED" }
        if (old?.completed == true) return@synchronized
        require(old != null || rows.size < 1024) { "CHECKPOINT_CAPACITY" }
        val row = Row(item, signature, completed, redactRunCredentials(evidence).take(320))
        write(JsonObject(doc + ("rows" to JsonObject(rows + (item.key to row.json())))))
    }
    fun stop(step: String, reason: String, seen: String) = synchronized(lock) {
        val explanation = when (reason) {
            "AMBIGUOUS_TARGET" -> "有多个控件符合条件"
            "TARGET_NOT_FOUND" -> "当前页面找不到目标控件"
            "POSTCHECK_UNCONFIRMED", "WAIT_TIMEOUT" -> "再次观察仍未核实动作结果"
            "NO_PROGRESS" -> "连续操作后页面没有进展"
            "RESULT_UNCERTAIN", "CONFLICTING_RESULT" -> "已有操作待核实"
            "STOP_CONDITION" -> "出现了约定的停步特征"
            "BACKGROUND_DISPLAY_LOST" -> "副屏已断开"
            else -> "无法确认当前步骤"
        }
        val message = listOf(step, "$explanation ($reason)", redactRunCredentials(seen)).joinToString(" · ").take(520)
        write(JsonObject(read() + ("stop" to JsonPrimitive(message))))
    }
    fun clearStop() = synchronized(lock) {
        val doc = read(); if ("stop" in doc) write(JsonObject(doc - "stop"))
    }
    fun stopReason(): String? = synchronized(lock) { read()["stop"]?.jsonPrimitive?.content }
    fun itemSummary(): String? = synchronized(lock) {
        val phoneRows = rows(read()).values.map(::decode).filter { '/' in it.item.operation }
        if (phoneRows.isEmpty() || phoneRows.any { !it.completed }) return@synchronized null
        val items = phoneRows.distinctBy { it.item.source to it.item.item }
        val counts = items.groupingBy { it.item.source }.eachCount()
        val sources = counts.entries.take(12).joinToString("、") { (source, count) -> "$source $count 条" }
        val more = if (counts.size > 12) " 等" else ""
        "已核验 ${items.size} 个条目（$sources$more）。"
    }
    fun summary(): String = synchronized(lock) {
        val doc = read(); val entries = rows(doc).values.map(::decode)
        val done = entries.filter { it.completed }
        val display = done.takeLast(32).joinToString("、") { it.item.source + "/" + it.item.item }
        val pending = entries.filterNot { it.completed }.takeLast(4).joinToString("、") { it.item.item + "/" + it.item.operation }
        listOfNotNull("已核验 "+done.size+" 项"+if (display.isEmpty()) "" else "：$display",
            pending.takeIf(String::isNotEmpty)?.let { "待核实：$it" }, doc["stop"]?.jsonPrimitive?.content).joinToString("。")
    }
    private companion object { val lock = Any() }
}
