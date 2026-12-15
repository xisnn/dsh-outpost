package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

enum class FloatingQuickCardKind(val label: String) { SUMMARY("总结要点"), TODO("提炼待办") }
data class QuickCardTodo(val title: String, val dueText: String? = null, val remindAfterSeconds: Long? = null)
data class FloatingQuickCard(val kind: FloatingQuickCardKind, val title: String,
    val points: List<String> = emptyList(), val todos: List<QuickCardTodo> = emptyList()) {
    fun archiveText(sourceLabel: String): String = buildString {
        append("[").append(kind.label).append("] ").append(title).append("\n来源：").append(sourceLabel)
        if (kind == FloatingQuickCardKind.SUMMARY) points.forEach { append("\n• ").append(it) }
        else todos.forEach { append("\n• ").append(it.title); if (!it.dueText.isNullOrBlank()) append("（").append(it.dueText).append("）") }
    }.take(8_000)
    fun copyText(): String = if (kind == FloatingQuickCardKind.SUMMARY) (listOf(title) + points.map { "• $it" }).joinToString("\n")
        else todos.joinToString("\n") { "• ${it.title}" + it.dueText?.let { due -> "（$due）" }.orEmpty() }
}

object FloatingQuickCardEngine {
    private val json = Json { ignoreUnknownKeys = true }
    private val fence = Regex("""```(?:json)?\s*([\s\S]*?)```""", RegexOption.IGNORE_CASE)
    fun buildRequest(kind: FloatingQuickCardKind, screens: List<CollectedScreen>): ModelRequest {
        val summaries = screens.takeLast(3).mapIndexed { index, screen -> "屏幕 ${index + 1}（${screen.label}）：\n${screen.summary.take(4_000)}" }
        val shape = if (kind == FloatingQuickCardKind.SUMMARY) "{\"title\":\"精炼标题\",\"points\":[\"要点1\",\"要点2\",\"要点3\"]}，points 为3至5条。"
            else "{\"title\":\"待办清单\",\"todos\":[{\"title\":\"要做的事\",\"dueText\":\"可选时间描述\",\"remindAfterSeconds\":3600}]}，无法确定时间时省略可选字段。"
        val prompt = "你是悬浮屏内容的轻量整理助手。只根据本次给出的1至3张屏幕及摘要整理，不调用工具，不推测屏幕外事实。" +
            "严格输出单个JSON对象，不要Markdown：$shape 内容使用简体中文，精炼、可直接阅读，剔除密码、验证码、支付与身份信息。"
        return ModelRequest(listOf(AgentMessage.System(prompt), AgentMessage.User(summaries.joinToString("\n\n"))), emptyList(), sessionId = null)
    }
    fun parse(kind: FloatingQuickCardKind, raw: String): FloatingQuickCard? {
        val text = fence.find(raw)?.groupValues?.get(1)?.trim() ?: raw.trim()
        val parsed = runCatching {
            val root = json.parseToJsonElement(text).jsonObject
            when (kind) {
                FloatingQuickCardKind.SUMMARY -> FloatingQuickCard(kind, root["title"].title("屏幕要点"),
                    points = root["points"]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull?.clean(240) }?.distinct()?.take(5).orEmpty())
                FloatingQuickCardKind.TODO -> FloatingQuickCard(kind, root["title"].title("待办清单"), todos = root["todos"]?.jsonArray?.mapNotNull { item ->
                    val obj = runCatching { item.jsonObject }.getOrNull() ?: return@mapNotNull null
                    val title = obj["title"]?.jsonPrimitive?.contentOrNull.clean(160) ?: return@mapNotNull null
                    QuickCardTodo(title, obj["dueText"]?.jsonPrimitive?.contentOrNull.clean(60),
                        obj["remindAfterSeconds"]?.jsonPrimitive?.longOrNull?.takeIf { it in 5..604_800 })
                }?.distinctBy { it.title }?.take(12).orEmpty())
            }
        }.getOrNull()
        if (parsed != null && (parsed.points.isNotEmpty() || parsed.todos.isNotEmpty())) return parsed
        val lines = text.lineSequence().map { it.trim() }.filter { it.isNotBlank() }.filterNot { it.startsWith("```") || it == "{" || it == "}" }
            .map { it.replace(Regex("""^[-*•·\d.)、\s]+"""), "").clean(240) }.filterNotNull().distinct().toList()
        if (lines.isEmpty()) return null
        return if (kind == FloatingQuickCardKind.SUMMARY) FloatingQuickCard(kind, "屏幕要点", points = lines.take(5))
            else FloatingQuickCard(kind, "待办清单", todos = lines.take(12).map { QuickCardTodo(it) })
    }
    private fun String?.clean(limit: Int): String? = this?.replace(Regex("""\s+"""), " ")?.trim()?.take(limit)
        ?.takeIf { it.length >= 2 && !PeopleContextPolicy.containsSensitiveFact(it) }
    private fun kotlinx.serialization.json.JsonElement?.title(fallback: String): String =
        runCatching { this?.jsonPrimitive?.contentOrNull.clean(80) }.getOrNull() ?: fallback
}
