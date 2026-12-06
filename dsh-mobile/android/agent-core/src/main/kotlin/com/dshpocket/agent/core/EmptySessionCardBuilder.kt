package com.dshpocket.agent.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Pure JVM zero-token builder for empty-session buddy personality greetings and
 * memory-grounded recommendation cards. Runs locally during R27.5 dreaming /
 * memory updates so opening a new session is instant (0 latency, 0 extra requests).
 *
 * Strictly filters every source string through [safe] and [ChatSearchText.safe]
 * so redacted credentials, passwords, or private notes never leak.
 */
object EmptySessionCardBuilder {
    enum class PersonaTone {
        WARM,
        DIRECT,
        LIVELY,
        ANALYTICAL,
    }

    data class TopicInput(
        val title: String,
        val body: String,
        val pin: String = "",
    )

    data class MemoryInput(
        val key: String,
        val value: String,
        val kind: String = "fact",
        val pinned: Boolean = false,
    )

    data class SuggestionCard(
        val id: String,
        val icon: String,
        val badge: String,
        val title: String,
        val reason: String,
        val ctaLabel: String,
        val prompt: String,
        val sourceTopic: String,
    )

    data class WelcomePayload(
        val isBuddy: Boolean,
        val personaTone: PersonaTone,
        val greetings: Map<String, String>,
        val subtitle: String,
        val hasMemory: Boolean,
        val collapsedTitle: String,
        val collapsedPreview: String,
        val cards: List<SuggestionCard>,
        val rotation: Int,
        val generatedAt: Long,
    ) {
        fun toJsonObject(): JsonObject = buildJsonObject {
            put("isBuddy", isBuddy)
            put("personaTone", personaTone.name.lowercase())
            put(
                "greetings",
                buildJsonObject {
                    for ((k, v) in greetings) put(k, v)
                },
            )
            put("subtitle", subtitle)
            put("hasMemory", hasMemory)
            put("collapsedTitle", collapsedTitle)
            put("collapsedPreview", collapsedPreview)
            put("rotation", rotation)
            put("generatedAt", generatedAt)
            put(
                "cards",
                buildJsonArray {
                    for (card in cards) {
                        add(
                            buildJsonObject {
                                put("id", card.id)
                                put("icon", card.icon)
                                put("badge", card.badge)
                                put("title", card.title)
                                put("reason", card.reason)
                                put("ctaLabel", card.ctaLabel)
                                put("prompt", card.prompt)
                                put("sourceTopic", card.sourceTopic)
                            },
                        )
                    }
                },
            )
        }
    }

    fun detectTone(personaEnabled: Boolean, personaText: String): PersonaTone {
        if (!personaEnabled || personaText.isBlank()) return PersonaTone.WARM
        val lower = personaText.lowercase()
        val directHits = listOf("干脆", "利落", "极简", "效率", "直接", "简洁", "不废话", "精炼", "结论先行")
            .count { it in lower }
        val livelyHits = listOf("元气", "活泼", "搭子", "热情", "轻松", "俏皮", "开心", "加油", "陪伴感", "哈哈")
            .count { it in lower }
        val analyticalHits = listOf("冷静", "理性", "严谨", "分析", "逻辑", "客观", "犀利", "克制", "深度")
            .count { it in lower }
        val max = maxOf(directHits, livelyHits, analyticalHits)
        if (max == 0) return PersonaTone.WARM
        return when (max) {
            directHits -> PersonaTone.DIRECT
            livelyHits -> PersonaTone.LIVELY
            else -> PersonaTone.ANALYTICAL
        }
    }

    private fun extractUserAddress(personaText: String, safe: (String) -> Boolean): String? {
        val m = Regex("""(?:称呼我为|叫我|称呼[：:])\s*[「“"]?([\p{IsHan}A-Za-z0-9_·]{1,10})[」”"]?""")
            .find(personaText)
            ?: return null
        val candidate = m.groupValues[1].trim()
        if (candidate.isEmpty() || !ChatSearchText.safe(candidate) || !safe(candidate)) return null
        return candidate
    }

    fun buildGreetings(
        isBuddy: Boolean,
        name: String,
        tone: PersonaTone,
        address: String?,
    ): Pair<Map<String, String>, String> {
        val cleanName = name.trim().ifEmpty { "Rurea" }
        val prefix = if (!address.isNullOrBlank()) "$address，" else ""
        if (!isBuddy) {
            return mapOf(
                "morning" to "早上好，我是 $cleanName",
                "afternoon" to "下午好，我是 $cleanName",
                "evening" to "晚上好，我是 $cleanName",
                "night" to "夜深了，我是 $cleanName",
            ) to "随时告诉我接下来想处理的事"
        }
        return when (tone) {
            PersonaTone.DIRECT -> mapOf(
                "morning" to "${prefix}早，$cleanName 已就位",
                "afternoon" to "${prefix}下午好，直接说目标",
                "evening" to "${prefix}晚上好，要复盘还是清待办？",
                "night" to "${prefix}夜深了，有急事直接交给我",
            ) to "结论先行 · 随时开始"

            PersonaTone.LIVELY -> mapOf(
                "morning" to "${prefix}早安呀！今天 $cleanName 满格陪你～",
                "afternoon" to "${prefix}下午好呀！歇口气，接下来想冲哪项？",
                "evening" to "${prefix}晚上好！今天忙得怎么样，跟我聊聊吧～",
                "night" to "${prefix}还没睡呀？$cleanName 轻声陪你收尾～",
            ) to "元气在线 · 随时开聊"

            PersonaTone.ANALYTICAL -> mapOf(
                "morning" to "${prefix}早安，把今天的重点拆解一下吧",
                "afternoon" to "${prefix}下午好，思路正清楚，从哪题开始？",
                "evening" to "${prefix}晚上好，适合做一次安静的复盘整理",
                "night" to "${prefix}夜深思静，需要我帮你梳理什么？",
            ) to "条理清晰 · 专注推演"

            PersonaTone.WARM -> mapOf(
                "morning" to "${prefix}早上好，$cleanName 一直都在",
                "afternoon" to "${prefix}下午好，有想慢慢理顺的事随时说",
                "evening" to "${prefix}晚上好，辛苦一天了，今晚想聊点什么？",
                "night" to "${prefix}夜深了，别太累，小事交给我处理",
            ) to "温润随行 · 记着你的节奏"
        }
    }

    private data class CandidateFact(
        val topic: String,
        val label: String,
        val detail: String,
        val priority: Int,
    )

    fun build(
        isBuddy: Boolean,
        name: String,
        personaEnabled: Boolean,
        personaText: String,
        topics: List<TopicInput>,
        memories: List<MemoryInput>,
        rotation: Int = 0,
        nowMs: Long = System.currentTimeMillis(),
        safe: (String) -> Boolean = { true },
    ): WelcomePayload {
        val tone = if (isBuddy) detectTone(personaEnabled, personaText) else PersonaTone.WARM
        val address = if (isBuddy && personaEnabled) extractUserAddress(personaText, safe) else null
        val (greetings, subtitle) = buildGreetings(isBuddy, name, tone, address)

        val facts = mutableListOf<CandidateFact>()
        val seenKeys = linkedSetOf<String>()

        fun cleanSafe(raw: String): String? {
            val trimmed = raw.replace(Regex("\\s+"), " ").trim()
            if (trimmed.isEmpty()) return null
            if (!ChatSearchText.safe(trimmed) || !safe(trimmed) || SoulPersonaPolicy.reserved(trimmed)) return null
            return trimmed
        }

        for (topic in topics) {
            val title = cleanSafe(topic.title) ?: continue
            val pin = cleanSafe(topic.pin)
            val lines = topic.body.lineSequence()
                .map { it.trim().removePrefix("-").removePrefix("*").trim() }
                .mapNotNull(::cleanSafe)
                .toList()
            if (lines.isEmpty() && pin == null) continue
            for (line in lines.take(4)) {
                val sep = line.indexOfAny(charArrayOf('：', ':'))
                val label = if (sep in 1..24) line.substring(0, sep).trim() else title
                val detail = if (sep in 1..24) line.substring(sep + 1).trim().ifEmpty { line } else line
                if (seenKeys.add("${title.lowercase()}|${label.lowercase()}")) {
                    val prio = when {
                        "项目" in title || "决定" in title -> 30
                        "习惯" in title || "偏好" in title -> 24
                        else -> 20
                    }
                    facts += CandidateFact(title, label, detail.take(90), prio)
                }
            }
            if (pin != null && seenKeys.add("${title.lowercase()}|pin")) {
                facts += CandidateFact(title, title, pin.take(90), 28)
            }
        }

        for (mem in memories) {
            val key = cleanSafe(mem.key) ?: continue
            val value = cleanSafe(mem.value) ?: continue
            val topicName = when (mem.kind.lowercase()) {
                "project" -> "近期项目"
                "preference" -> "个人偏好"
                else -> "重要记录"
            }
            if (seenKeys.add("${topicName.lowercase()}|${key.lowercase()}")) {
                val prio = (if (mem.pinned) 35 else 22) + (if (mem.kind == "project") 5 else 0)
                facts += CandidateFact(topicName, key, value.take(90), prio)
            }
        }

        if (facts.isEmpty()) {
            return WelcomePayload(
                isBuddy = isBuddy,
                personaTone = tone,
                greetings = greetings,
                subtitle = subtitle,
                hasMemory = false,
                collapsedTitle = "",
                collapsedPreview = "",
                cards = emptyList(),
                rotation = rotation,
                generatedAt = nowMs,
            )
        }

        val ordered = facts.sortedByDescending { it.priority }
        val shift = if (ordered.size > 1 && rotation > 0) rotation % ordered.size else 0
        val rotated = ordered.drop(shift) + ordered.take(shift)
        val picked = rotated.take(3)

        val cards = picked.mapIndexed { idx, fact ->
            toCard(idx, fact, isBuddy, tone, name)
        }

        val lead = cards.first()
        val collapsedTitle = if (cards.size == 1) {
            "为你准备了 1 条记忆建议"
        } else {
            "为你准备了 ${cards.size} 条专属建议"
        }
        val collapsedPreview = "结合「${lead.sourceTopic}」：${lead.title}"

        return WelcomePayload(
            isBuddy = isBuddy,
            personaTone = tone,
            greetings = greetings,
            subtitle = subtitle,
            hasMemory = true,
            collapsedTitle = collapsedTitle,
            collapsedPreview = collapsedPreview,
            cards = cards,
            rotation = rotation,
            generatedAt = nowMs,
        )
    }

    private fun toCard(
        index: Int,
        fact: CandidateFact,
        isBuddy: Boolean,
        tone: PersonaTone,
        name: String,
    ): SuggestionCard {
        val shortLabel = fact.label.take(16)
        val shortDetail = fact.detail.take(54)
        val isProject = "项目" in fact.topic || "决定" in fact.topic || "方案" in fact.label || "计划" in fact.label
        val isPref = "偏好" in fact.topic || "习惯" in fact.topic || "喜欢" in fact.detail

        val icon = when {
            isProject -> "◈"
            isPref -> "✦"
            index == 0 -> "❖"
            else -> "◷"
        }
        val title = when {
            isProject -> "继续推进「$shortLabel」"
            isPref -> "按「$shortLabel」定制安排"
            else -> "围绕「$shortLabel」接着聊"
        }
        val reason = when {
            isProject ->
                "你之前在「${fact.topic}」记下「$shortDetail」。现在可以接着拆解下一步待办，或整理一份最新进展清单。"
            isPref ->
                "结合你在「${fact.topic}」留下的习惯「$shortDetail」，我可以直接按你的偏好帮你筛选方案、省去反复说明。"
            else ->
                "还记得你提过的「$shortDetail」（来自${fact.topic}）。需要我帮你继续跟进、补充资料或整理成笔记吗？"
        }
        val ctaLabel = when {
            isProject -> if (tone == PersonaTone.DIRECT) "推进下一步" else "接着推进这项"
            isPref -> "按我的习惯安排"
            isBuddy && tone == PersonaTone.LIVELY -> "跟 $name 聊聊这个"
            else -> "立刻开聊"
        }
        val prompt = when {
            isProject -> "结合我之前记录的「${fact.label}：${fact.detail}」，帮我梳理接下来最关键的 3 步行动清单。"
            isPref -> "结合我的偏好「${fact.label}：${fact.detail}」，给我一份贴合习惯的实用建议或今日安排。"
            else -> "基于我之前记下的「${fact.label}：${fact.detail}」，帮我继续跟进并整理成清晰的要点。"
        }
        return SuggestionCard(
            id = "mem-card-$index-${fact.topic.hashCode().and(0xffff)}",
            icon = icon,
            badge = fact.topic.take(12),
            title = title,
            reason = reason,
            ctaLabel = ctaLabel,
            prompt = prompt,
            sourceTopic = fact.topic,
        )
    }
}
