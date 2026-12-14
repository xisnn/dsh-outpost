package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID

/** No user-supplied string is ever resolved as a filesystem path. */
class MiniAppStore(private val directory: Path, private val clock: () -> Long = System::currentTimeMillis) {
    companion object {
        const val PACKAGE_BYTES = 128 * 1024
        const val VALUE_BYTES = 8 * 1024
        const val DATA_BYTES = 128 * 1024
        const val TOTAL_BYTES = 1536 * 1024
        private val identifier = Regex("[a-z][a-z0-9_-]{0,47}")
        private val keyPattern = Regex("[A-Za-z0-9_-]{1,64}")
        fun id(value: String) = value.also { require(identifier.matches(it)) { "无效的小工具 ID" } }
        fun key(value: String) = value.also { require(keyPattern.matches(it)) { "无效的数据键" } }
        fun parse(raw: String, cap: Int): JsonElement {
            require(raw.length <= cap && raw.toByteArray().size <= cap) { "内容超出容量上限" }
            var depth = 0
            var quoted = false
            var escaped = false
            for (ch in raw) {
                if (escaped) escaped = false
                else if (quoted && ch == '\\') escaped = true
                else if (ch == '"') quoted = !quoted
                else if (!quoted && (ch == '{' || ch == '[')) require(++depth <= 20) { "结构嵌套过深" }
                else if (!quoted && (ch == '}' || ch == ']')) depth--
            }
            return Json.parseToJsonElement(raw)
        }
        private fun string(row: JsonObject, field: String, max: Int, min: Int = 1): String {
            val p = row[field] as? JsonPrimitive
            require(p != null && p.isString && p.content.length in min..max) { "字段无效：$field" }
            return p.content
        }
        private fun positive(row: JsonObject, field: String): Long {
            val p = row[field] as? JsonPrimitive
            require(p != null && !p.isString && (p.longOrNull ?: 0) > 0) { "字段无效：$field" }
            return p.long
        }
        private val jsonNumber = Regex("-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][+-]?[0-9]+)?")
        private val editable = setOf("id", "name", "icon", "description", "html")
        private fun definition(row: JsonObject): JsonObject {
            require(row.keys == editable + setOf("createdAt", "updatedAt", "version")) { "定义包字段不匹配" }
            id(string(row, "id", 48)); string(row, "name", 64); string(row, "icon", 16)
            string(row, "description", 240, 0); string(row, "html", 96 * 1024)
            require(positive(row, "updatedAt") >= positive(row, "createdAt"))
            require(positive(row, "version") < Int.MAX_VALUE)
            require(row.toString().toByteArray().size <= PACKAGE_BYTES) { "定义包过大" }
            return row
        }
        private fun boundedValue(v: JsonElement) = parse(v.toString(), VALUE_BYTES).also { value ->
            fun depth(e: JsonElement, n: Int) {
                require(n <= 10) { "数据嵌套过深" }
                when (e) {
                    is JsonObject -> e.values.forEach { depth(it, n + 1) }
                    is JsonArray -> e.forEach { depth(it, n + 1) }
                    is JsonPrimitive -> require(e.isString || e === JsonNull || e.booleanOrNull != null ||
                        jsonNumber.matches(e.content) && e.doubleOrNull?.isFinite() == true) { "数据须是有效的 JSON 值" }
                }
            }
            depth(value, 1)
        }
        private fun validateData(data: JsonObject) {
            require(data.keys == setOf("kv", "records") && data.toString().toByteArray().size <= DATA_BYTES) { "数据已达容量上限" }
            val kv = data.getValue("kv").jsonObject
            require(kv.size <= 128)
            kv.forEach { (k, v) -> key(k); boundedValue(v) }
            val records = data.getValue("records").jsonArray
            require(records.size <= 512 && records.distinctBy { it.jsonObject["id"] }.size == records.size)
            records.forEach { element ->
                val record = element.jsonObject
                require(record.keys == setOf("id", "at", "value"))
                key(string(record, "id", 64)); positive(record, "at"); boundedValue(record.getValue("value"))
            }
        }
        fun validateSnapshot(raw: String): JsonObject = parse(raw, TOTAL_BYTES).jsonObject.also { apps ->
            require(apps.size <= 32)
            apps.forEach { (k, value) ->
                val row = value.jsonObject
                require(row.keys == setOf("definition", "data"))
                require(definition(row.getValue("definition").jsonObject)["id"] == JsonPrimitive(id(k)))
                validateData(row.getValue("data").jsonObject)
            }
        }
        private fun emptyData() = buildJsonObject { put("kv", JsonObject(emptyMap())); put("records", JsonArray(emptyList())) }
        fun summary(def: JsonObject) = JsonObject(def - "html")
    }

    private val file = directory.resolve("mini-apps.json")
    private var apps = if (Files.exists(file)) {
        val bytes = if (Files.size(file) <= TOTAL_BYTES) Files.readAllBytes(file) else null
        try {
            validateSnapshot(requireNotNull(bytes).decodeToString(throwOnInvalidSequence = true))
        } catch (badSnapshot: Exception) {
            // Keep the damaged source for recovery. Never overwrite on an I/O failure.
            if (StorageMigrator.quarantineCorruptFile(file) == null) throw badSnapshot
            JsonObject(emptyMap())
        }
    } else JsonObject(emptyMap())
    private val leases = mutableMapOf<String, Any>()
    private fun persist(next: JsonObject) {
        val bytes = next.toString().toByteArray()
        require(next.size <= 32 && bytes.size <= TOTAL_BYTES) { "小工具总容量已满" }
        Files.createDirectories(directory)
        StorageMigrator.atomicWriteBytes(file, bytes, ".mini-", requireAtomicMove = true)
        apps = next
    }
    private fun row(appId: String) = apps[id(appId)]?.jsonObject ?: error("找不到小工具")
    @Synchronized fun snapshot() = apps.toString()
    @Synchronized fun restore(raw: String) { persist(validateSnapshot(raw)); leases.clear() }
    @Synchronized fun list() = JsonArray(apps.values.map { summary(it.jsonObject.getValue("definition").jsonObject) })
    @Synchronized fun export(appId: String) = row(appId).getValue("definition").jsonObject
    @Synchronized fun data(appId: String) = row(appId).getValue("data").jsonObject
    @Synchronized fun importNew(raw: String) = save(definition(parse(raw, PACKAGE_BYTES).jsonObject), false)
    @Synchronized fun define(fields: JsonObject, update: Boolean): JsonObject {
        require(fields.keys == editable)
        val appId = id(string(fields, "id", 48))
        val previous = if (update) export(appId) else null
        val now = maxOf(clock(), previous?.let { positive(it, "updatedAt") } ?: 1L)
        val def = buildJsonObject {
            fields.forEach { (k, v) -> put(k, v) }
            put("createdAt", previous?.getValue("createdAt") ?: JsonPrimitive(now)); put("updatedAt", now)
            put("version", 1L + (previous?.let { positive(it, "version") } ?: 0L))
        }
        return save(definition(def), update)
    }
    private fun save(def: JsonObject, update: Boolean): JsonObject {
        val appId = def.getValue("id").jsonPrimitive.content
        require(update || !apps.containsKey(appId)) { "此 ID 已存在" }
        val row = buildJsonObject { put("definition", def); put("data", if (update) data(appId) else emptyData()) }
        persist(JsonObject(apps + (appId to row))); leases.remove(appId)
        return summary(def)
    }
    @Synchronized fun delete(appId: String) { row(appId); persist(JsonObject(apps - appId)); leases.remove(appId) }
    private fun setData(appId: String, data: JsonObject) {
        validateData(data)
        persist(JsonObject(apps + (appId to JsonObject(row(appId) + ("data" to data)))))
    }
    @Synchronized fun clear(appId: String) { setData(appId, emptyData()); leases.remove(appId) }
    @Synchronized fun set(appId: String, k: String, value: JsonElement, replace: Boolean) {
        val data = data(appId)
        val kv = data.getValue("kv").jsonObject
        require(replace || !kv.containsKey(key(k))) { "已有值，替换需要确认" }
        setData(appId, JsonObject(data + ("kv" to JsonObject(kv + (key(k) to boundedValue(value))))))
    }
    @Synchronized fun append(appId: String, value: JsonElement): JsonObject {
        val data = data(appId)
        val record = buildJsonObject { put("id", UUID.randomUUID().toString()); put("at", clock()); put("value", boundedValue(value)) }
        setData(appId, JsonObject(data + ("records" to JsonArray(data.getValue("records").jsonArray + record))))
        return record
    }
    @Synchronized fun removeRecord(appId: String, recordId: String) {
        val data = data(appId)
        val records = data.getValue("records").jsonArray
        val remaining = records.filterNot { it.jsonObject["id"] == JsonPrimitive(key(recordId)) }
        require(remaining.size != records.size) { "找不到记录" }
        setData(appId, JsonObject(data + ("records" to JsonArray(remaining))))
    }
    /** A replacement, removal or restore revokes handles held by already-open pages. */
    @Synchronized fun open(appId: String): Pair<JsonObject, Any> = export(appId) to leases.getOrPut(appId) { Any() }
    @Synchronized fun <T> withPage(appId: String, lease: Any, action: MiniAppStore.() -> T): T {
        check(leases[id(appId)] === lease) { "小工具已变更，请重新打开" }
        return action()
    }
}
