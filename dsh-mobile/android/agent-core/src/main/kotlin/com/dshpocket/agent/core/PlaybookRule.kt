package com.dshpocket.agent.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive

/** Text and resource landmarks, never a recorded ordinal or pixel position. */
data class PlaybookRule(
    val name: String, val startCondition: String, val target: String, val resourceId: String,
    val context: String, val postCheck: String, val postGone: String, val postPackage: String,
    val stopCondition: String, val idempotencyCheck: String, val retryCondition: String, val evidenceId: String,
) {
    fun fields() = keys.zip(listOf(name, startCondition, target, resourceId, context, postCheck, postGone,
        postPackage, stopCondition, idempotencyCheck, retryCondition, evidenceId)).toMap()
    fun toJson() = JsonObject(fields().mapValues { JsonPrimitive(it.value) })
    fun bind(item: String, value: String): PlaybookRule {
        val values = mapOf("{{item}}" to item, "{{value}}" to value)
        return parse(fields().mapValues { (_, text) -> parameter.replace(text) { values.getValue(it.value) } })
    }

    companion object {
        val keys = listOf("name", "startCondition", "target", "resourceId", "context", "postCheck", "postGone",
            "postPackage", "stopCondition", "idempotencyCheck", "retryCondition", "evidenceId")
        val schema = mapOf("type" to "object", "properties" to keys.associateWith { mapOf("type" to "string") },
            "required" to listOf("name", "startCondition"), "additionalProperties" to false)
        private val parameter = Regex("\\{\\{(?:item|value)\\}\\}")
        fun parse(raw: Map<*, *>): PlaybookRule {
            require(raw.keys.all { it in keys }) { "未知的步骤条件" }
            fun field(key: String): String {
                val value = raw[key] ?: return ""
                require(value is String && value.length <= AppPlaybookInput.MAX_NOTE) { "步骤条件最多 130 字" }
                return AppPlaybookInput.notes(listOf(value)).firstOrNull().orEmpty()
            }
            val rule = PlaybookRule(field("name"), field("startCondition"), field("target"), field("resourceId"),
                field("context"), field("postCheck"), field("postGone"), field("postPackage"), field("stopCondition"),
                field("idempotencyCheck"), field("retryCondition"), field("evidenceId"))
            require(rule.name.isNotBlank() && rule.startCondition.isNotBlank()) { "请填写步骤名和启动条件" }
            require(rule.postCheck.isNotBlank() || rule.postGone.isNotBlank()) { "请填写动作后的核验特征" }
            require(rule.retryCondition.isEmpty() || rule.retryCondition != rule.idempotencyCheck) { "需区分已生效和未生效的结果" }
            if (rule.postPackage.isNotEmpty()) AppPlaybookInput.requireAllowedPackage(rule.postPackage)
            return rule
        }
        fun list(raw: Any?): List<PlaybookRule> {
            require(raw is List<*> && raw.size <= 40) { "最多 40 个关键步骤" }
            return raw.map { parse(it as? Map<*, *> ?: error("无效的步骤")) }.also { rules ->
                require(rules.distinctBy { it.name }.size == rules.size) { "步骤名需要唯一" }
            }
        }
        fun decode(json: JsonObject) = parse(json.mapValues { it.value.jsonPrimitive.content })
    }
}
