package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import java.nio.file.Files
import java.nio.file.Path

/** One private journal per logical task. A pending row is written before dispatch. */
class CheckpointLedger(directory: Path, runId: String, resumedFrom: String? = null,
                       private val privacy: (() -> (String) -> Boolean)? = null) {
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
        file = synchronized(lock) {
            fun owner(id: String) = folder(id).resolve("owner").takeIf(Files::exists)?.toFile()?.readText() ?: id
            val logicalId = owner(resumedFrom ?: runId)
            val target = folder(logicalId).resolve("ledger.json")
            if (resumedFrom != null) StorageMigrator.atomicWriteBytes(folder(runId).resolve("owner"), logicalId.toByteArray(), requireAtomicMove = true)
            target
        }
    }
    private fun read(): JsonObject {
        if (!Files.exists(file)) return buildJsonObject { put("version", 1); put("rows", JsonObject(emptyMap())) }
        require(Files.size(file) <= 1_500_000) { "CHECKPOINT_CAPACITY" }
        val doc = Json.parseToJsonElement(file.toFile().readText()).jsonObject.also {
            require(it.getValue("version").jsonPrimitive.int == 1 && it.getValue("rows") is JsonObject) { "CHECKPOINT_INVALID" }
        }
        return filterFields(doc).also { if (it != doc) persist(it) }
    }
    fun isPrivateRun() = Files.exists(file.resolveSibling("private"))
    val logicalRunId: String get() = file.parent.fileName.toString()

    internal fun withhold() = synchronized(lock) {
        if (!isPrivateRun()) StorageMigrator.atomicWriteBytes(file.resolveSibling("private"), byteArrayOf(1), requireAtomicMove = true)
        if (active()) read()
        Unit
    }

    private fun filterFields(doc: JsonObject): JsonObject {
        val allPrivate = isPrivateRun()
        val safe = privacy?.invoke()
        if (!allPrivate && safe == null) return doc
        fun label(value: String) = if (!allPrivate && safe?.invoke(value) != false) value else FileRunStore.PRIVATE_TURN
        val clean = rows(doc).mapValues { (_, raw) ->
            val row = decode(raw)
            // Local document checksums and generated batch operation IDs must survive reconciliation.
            val document = row.item.source == "本地文件" && row.item.operation == "doc_create_word"
            val saved = row.item.copy(source = if (document) row.item.source else label(row.item.source), item = label(row.item.item),
                operation = if (document || digest.matches(row.item.operation)) row.item.operation else label(row.item.operation))
            val checksum = document && digest.matches(row.evidence)
            row.copy(item = saved, evidence = if (checksum) row.evidence else label(row.evidence)).json()
        }
        val result = doc.toMutableMap()
        result["rows"] = JsonObject(clean)
        doc["stop"]?.let { result["stop"] = JsonPrimitive(label(it.jsonPrimitive.content)) }
        return JsonObject(result)
    }
    fun refreshPrivacy() = synchronized(lock) { if (active()) read(); Unit }
    private fun write(data: JsonObject) = persist(filterFields(data))
    private fun persist(data: JsonObject) {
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
    companion object {
        private val lock = Any()
        private val digest = Regex("[a-f0-9]{64}")

        /** Resumed runs share the first run's ledger. A newly prepared alias can precede its run file. */
        internal fun collect(directory: Path, kept: Set<String>, removed: Set<String>?) = synchronized(lock) {
            if (!Files.isDirectory(directory, java.nio.file.LinkOption.NOFOLLOW_LINKS)) return@synchronized
            val folders = Files.newDirectoryStream(directory).use { paths -> paths.associateBy { it.fileName.toString() } }
            val owners = folders.mapNotNull { (id, folder) ->
                val file = folder.resolve("owner")
                if (!Files.isSymbolicLink(folder) && Files.isRegularFile(file, java.nio.file.LinkOption.NOFOLLOW_LINKS) && Files.size(file) in 1..100) {
                    id to file.toFile().readText()
                } else null
            }.toMap()
            val active = if (removed == null) kept else kept + (owners.keys - removed)
            val retained = active + active.mapNotNull(owners::get)
            val candidates = if (removed == null) folders.keys else removed + removed.mapNotNull(owners::get)
            for (id in candidates - retained) folders[id]?.let(SandboxPackPolicy::removeTree)
        }
    }
}
