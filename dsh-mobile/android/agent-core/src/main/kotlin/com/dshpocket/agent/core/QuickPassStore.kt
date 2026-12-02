package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

data class QuickPassTrigger(
    val timeMs: Long,
    val packageName: String,
    val appName: String,
    val ruleId: String,
    val ruleName: String,
    val text: String,
)

class QuickPassStore(
    private val read: (String) -> String? = { null },
    private val write: (String, String) -> Unit = { _, _ -> },
    protectedPackages: Set<String> = emptySet(),
) {
    data class Activity(val recent: List<QuickPassTrigger>, val todayCount: Int)

    val splashMemory = SplashSkipMemory({ read("splashSkipIds") }, { write("splashSkipIds", it) })
    private val permanent = QuickPassConfig().excludedPackages + protectedPackages
    @Volatile private var config = loadConfig()
    private var logDay = ""
    private var todayCount = 0
    private val recent = ArrayDeque<QuickPassTrigger>(LOG_LIMIT)

    init {
        runCatching {
            val value = read(LOG_KEY)?.let(::parseObject) ?: return@runCatching
            val saved = value.array("recent").take(LOG_LIMIT).map {
                val item = it as JsonObject
                QuickPassTrigger(item.number("timeMs").longOrNull ?: error("Invalid time"),
                    item.string("packageName"), item.string("appName"), item.string("ruleId"),
                    item.string("ruleName"), item.string("text"))
            }
            logDay = value.string("day")
            todayCount = value.number("count").intOrNull?.coerceAtLeast(0) ?: 0
            recent.addAll(saved)
        }
    }

    fun config(): QuickPassConfig = config
    fun protectedPackages(): Set<String> = permanent

    @Synchronized
    fun update(enabled: Boolean, scope: QuickPassScope) = save(config.copy(enabled = enabled, scope = scope))

    @Synchronized
    fun upsert(rule: QuickPassRule) {
        QuickPassRule.validate(rule)
        require(!targetsProtectedPackage(rule)) { "该应用受安全保护" }
        val rules = config.customRules.toMutableList()
        val index = rules.indexOfFirst { it.id == rule.id }
        if (index >= 0) rules[index] = rule else rules.add(rule)
        require(rules.size <= QuickPassRule.MAX_CUSTOM_RULES) { "最多可保存 50 条自定义规则" }
        save(config.copy(customRules = rules.toList()))
    }

    @Synchronized
    fun setRuleEnabled(id: String, enabled: Boolean) {
        if (QuickPassRule.templates.any { it.id == id }) {
            val disabled = if (enabled) config.disabledTemplates - id else config.disabledTemplates + id
            save(config.copy(disabledTemplates = disabled))
        } else {
            val rule = config.customRules.firstOrNull { it.id == id } ?: error("规则已不存在")
            upsert(rule.copy(enabled = enabled))
        }
    }

    @Synchronized
    fun removeRule(id: String) = save(config.copy(customRules = config.customRules.filterNot { it.id == id }))

    @Synchronized
    fun setExcluded(packageName: String, excluded: Boolean) {
        require(QuickPassRule.validPackage(packageName)) { "应用包名格式无效" }
        if (packageName in permanent) return
        val next = if (excluded) config.excludedPackages + packageName else config.excludedPackages - packageName
        require((next - permanent).size <= QuickPassRule.MAX_EXCLUSIONS) { "最多可手动排除 200 个应用" }
        save(config.copy(excludedPackages = next))
    }

    fun exportRules(): String = buildJsonObject {
        put("version", FORMAT_VERSION)
        put("rules", JsonArray(config.customRules.map(::encodeRule)))
    }.toString()

    @Synchronized
    fun validateImport(json: String): Int {
        val imported = decodeBundle(json)
        mergeRules(imported)
        return imported.size
    }

    @Synchronized
    fun importRules(json: String): Int {
        val imported = decodeBundle(json)
        save(config.copy(customRules = mergeRules(imported)))
        return imported.size
    }

    private fun mergeRules(imported: List<QuickPassRule>): List<QuickPassRule> {
        val existing = config.customRules.associateBy(QuickPassRule::id)
        require(imported.none { it.id in existing && existing[it.id] != it }) { "导入规则标识与现有规则冲突" }
        val merged = (config.customRules + imported).distinctBy(QuickPassRule::id)
        require(merged.size <= QuickPassRule.MAX_CUSTOM_RULES) { "导入后将超过 50 条规则" }
        return merged
    }

    @Synchronized
    fun activity(day: String): Activity = Activity(recent.toList(), if (logDay == day) todayCount else 0)

    @Synchronized
    fun record(day: String, trigger: QuickPassTrigger) {
        if (logDay != day) {
            logDay = day
            todayCount = 0
        }
        if (todayCount < Int.MAX_VALUE) todayCount++
        if (recent.size == LOG_LIMIT) recent.removeLast()
        recent.addFirst(trigger.copy(appName = trigger.appName.take(96), text = trigger.text.take(240)))
        saveActivity()
    }

    @Synchronized
    fun clearActivity() {
        recent.clear()
        todayCount = 0
        saveActivity()
    }

    private fun loadConfig(): QuickPassConfig = runCatching {
        val value = read(CONFIG_KEY)?.let(::parseObject) ?: return@runCatching QuickPassConfig(excludedPackages = permanent)
        val disabled = value.array("disabledTemplates").map { it.strictString() }.toSet()
        require(disabled.all { id -> QuickPassRule.templates.any { it.id == id } })
        val exclusions = value.array("excludedPackages").map { it.strictString() }.toSet()
        require(exclusions.size <= QuickPassRule.MAX_EXCLUSIONS && exclusions.all { QuickPassRule.validPackage(it) })
        QuickPassConfig(value.bool("enabled"), QuickPassScope.valueOf(value.string("scope")), disabled,
            decodeRules(value.array("rules"), importing = false).filterNot(::targetsProtectedPackage), permanent + exclusions)
    }.getOrElse { QuickPassConfig(excludedPackages = permanent) }

    private fun save(next: QuickPassConfig) {
        if (next == config) return
        write(CONFIG_KEY, buildJsonObject {
            put("enabled", next.enabled)
            put("scope", next.scope.name)
            put("disabledTemplates", JsonArray(next.disabledTemplates.sorted().map(::JsonPrimitive)))
            put("excludedPackages", JsonArray((next.excludedPackages - permanent).sorted().map(::JsonPrimitive)))
            put("rules", JsonArray(next.customRules.map(::encodeRule)))
        }.toString())
        config = next
    }

    private fun saveActivity() = write(LOG_KEY, buildJsonObject {
        put("day", logDay)
        put("count", todayCount)
        put("recent", JsonArray(recent.map { item ->
            buildJsonObject {
                put("timeMs", item.timeMs)
                put("packageName", item.packageName)
                put("appName", item.appName)
                put("ruleId", item.ruleId)
                put("ruleName", item.ruleName)
                put("text", item.text)
            }
        }))
    }.toString())

    private fun decodeBundle(json: String): List<QuickPassRule> {
        val root = parseObject(json)
        require(root.keys == setOf("version", "rules") && root.number("version").intOrNull == FORMAT_VERSION) { "规则包版本或结构无效" }
        return decodeRules(root.array("rules"), importing = true)
    }

    private fun decodeRules(items: JsonArray, importing: Boolean): List<QuickPassRule> {
        require(items.size <= QuickPassRule.MAX_CUSTOM_RULES) { "规则包最多可包含 50 条规则" }
        val rules = items.mapIndexed { index, value ->
            try {
                val rule = decodeRule(value as? JsonObject ?: throw IllegalArgumentException("规则需为 JSON 对象"))
                require(!importing || !targetsProtectedPackage(rule)) { "该应用受安全保护" }
                rule
            } catch (error: IllegalArgumentException) {
                throw IllegalArgumentException("第 " + (index + 1) + " 条规则：" + error.message)
            }
        }
        require(rules.distinctBy(QuickPassRule::id).size == rules.size) { "规则包中存在重复标识" }
        return rules
    }

    private fun targetsProtectedPackage(rule: QuickPassRule) =
        rule.packageName in permanent || rule.resourceId?.substringBefore(":id/") in permanent

    companion object {
        private const val FORMAT_VERSION = 1
        private const val CONFIG_KEY = "config"
        private const val LOG_KEY = "activity"
        private const val LOG_LIMIT = 30
        private const val MAX_JSON_LENGTH = 128_000
        private val ruleKeys = setOf("id", "name", "text", "resourceId", "context", "packageName", "cooldownMs", "enabled")

        fun encodeRule(rule: QuickPassRule): JsonObject = buildJsonObject {
            put("id", rule.id)
            put("name", rule.name)
            rule.text?.let { put("text", it) }
            rule.resourceId?.let { put("resourceId", it) }
            rule.context?.let { put("context", it) }
            rule.packageName?.let { put("packageName", it) }
            put("cooldownMs", rule.cooldownMs)
            put("enabled", rule.enabled)
        }

        fun decodeRule(json: String, generatedId: String): QuickPassRule {
            val payload = parseObject(json)
            return decodeRule(if ("id" in payload) payload else JsonObject(payload + ("id" to JsonPrimitive(generatedId))))
        }

        fun isFinancialAppLabel(label: String): Boolean = QuickPassSafety.financialAppLabel(label)

        private fun decodeRule(value: JsonObject): QuickPassRule {
            require(value.keys.all { it in ruleKeys }) { "规则含未知字段" }
            return QuickPassRule.validate(QuickPassRule(
                value.string("id"), value.string("name"), value.optionalString("text"), value.optionalString("resourceId"),
                value.optionalString("context"), value.optionalString("packageName"),
                if ("cooldownMs" in value) requireNotNull(value.number("cooldownMs").longOrNull) { "冷却时间需为整数" }
                else QuickPassRule.DEFAULT_COOLDOWN_MS,
                if ("enabled" in value) value.bool("enabled") else true,
            ))
        }

        private fun parseObject(json: String): JsonObject {
            require(json.length <= MAX_JSON_LENGTH) { "JSON 长度超出上限" }
            // All supported payloads are shallow. Bound nesting before parsing untrusted text.
            var depth = 0
            var quoted = false
            var escaped = false
            for (char in json) {
                when {
                    escaped -> escaped = false
                    quoted && char == '\\' -> escaped = true
                    char == '"' -> quoted = !quoted
                    !quoted && (char == '{' || char == '[') -> require(++depth <= 6) { "JSON 嵌套过深" }
                    !quoted && (char == '}' || char == ']') -> require(--depth >= 0) { "JSON 括号无效" }
                }
            }
            return runCatching { Json.parseToJsonElement(json) as? JsonObject }.getOrNull()
                ?: throw IllegalArgumentException("请粘贴有效的 JSON 对象")
        }

        private fun JsonElement?.strictString(): String =
            (this as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw IllegalArgumentException("字段需为字符串")

        private fun JsonObject.string(key: String) = this[key].strictString()
        private fun JsonObject.optionalString(key: String) = this[key]?.takeUnless { it == JsonNull }?.strictString()
        private fun JsonObject.number(key: String): JsonPrimitive =
            (this[key] as? JsonPrimitive)?.takeUnless { it.isString } ?: throw IllegalArgumentException("字段需为数字")
        private fun JsonObject.array(key: String) = this[key] as? JsonArray ?: throw IllegalArgumentException("字段需为数组")
        private fun JsonObject.bool(key: String) = (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
            ?: throw IllegalArgumentException("开关字段需为布尔值")
    }
}
