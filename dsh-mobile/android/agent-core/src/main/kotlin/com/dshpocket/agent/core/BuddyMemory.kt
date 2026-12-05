package com.dshpocket.agent.core

import kotlin.math.min

object BuddyMemory {
    const val INDEX_LIMIT = 220
    const val RECALL_LIMIT = 1600
    data class Note(val topic: String, val key: String, val value: String)

    private val named = Regex("""^(?:请记住[：:,， ]*)?(?:我(?:的|们的)?|以后|今后|现在|最新|已决定|决定|项目)?(.{1,30}?)(?:改成|改为|调整为|变为|更新为|定为|设为|是|[：:=])\s*(.{1,160})$""")
    private val preference = Regex("""^(?:我现在|我比较|以后我|我更|我)(喜欢|偏好|习惯|不喜欢|希望)(.{1,130})$""")
    private val english = Regex("""(?i)^(?:my |our |project )(.{1,35}?)\s+(?:is now|is|will be|changed to)\s+(.{1,130})$""")
    fun facts(text: String): List<Note> = text.split(Regex("""[。！？\n!?]+""")).mapNotNull { raw ->
        val line = raw.trim().trimEnd('.')
        if (!ChatSearchText.safe(line) || line.length > 220 || SoulPersonaPolicy.reserved(line)) return@mapNotNull null
        preference.matchEntire(line)?.let { match ->
            val detail = match.groupValues[2].trim()
            val key = when {
                Regex("茶|咖啡|牛奶|果汁|饮料|喝水").containsMatchIn(detail) -> "饮品"
                Regex("称呼|叫我").containsMatchIn(detail) -> "称呼"
                else -> detail.substringBefore('，').take(30)
            }
            return@mapNotNull Note("习惯与偏好", key, line)
        }
        val match = named.matchEntire(line) ?: english.matchEntire(line) ?: return@mapNotNull null
        val key = match.groupValues[1].trim().removePrefix("现在").trim()
        if (key.isBlank() || !Regex("偏好|喜欢|习惯|称呼|地点|时间|日期|方案|项目|预算|目标|截止|负责人|联系人|口味|颜色|饮品|格式|会议|集合|计划|决定|deadline|meeting|preference|name|budget", RegexOption.IGNORE_CASE).containsMatchIn(key)) return@mapNotNull null
        val topic = when {
            Regex("负责人|联系人|称呼|name", RegexOption.IGNORE_CASE).containsMatchIn(key) -> "人物"
            Regex("偏好|喜欢|习惯|口味|颜色|饮品|格式|preference", RegexOption.IGNORE_CASE).containsMatchIn(key) -> "习惯与偏好"
            else -> "项目与决定"
        }
        Note(topic, key, match.groupValues[2].trim())
    }

    fun terms(query: String): List<String> {
        val terms = linkedSetOf<String>()
        for (word in Regex("""[\p{IsHan}]+|[\p{L}\p{N}_-]{2,}""").findAll(query.take(320))) {
            val value = word.value.lowercase()
            if (value.first().code in 0x3400..0x9fff) {
                if (value.length == 1) terms += value else terms += value.windowed(2)
            } else terms += value
        }
        return terms.filterNot { it in setOf("什么", "怎么", "我们", "我的", "可以", "the", "what", "with") }.take(80)
    }

    fun index(pins: Collection<String>, titles: Collection<String>): String {
        val pinned = pins.distinct().sorted().joinToString(" · ") { it.replace(Regex("\\s+"), " ").take(40) }.take(96)
        val catalog = titles.distinct().sorted().joinToString("、").take(96)
        return listOfNotNull(pinned.takeIf { it.isNotEmpty() }?.let { "置顶偏好 · $it" },
            catalog.takeIf { it.isNotEmpty() }?.let { "主题目录 · $it" }).joinToString("\n").take(INDEX_LIMIT)
    }
}

data class BuddyRhythm(val intervalMinutes: Int = 120, val cooldownMinutes: Int = 720,
                       val nearPercent: Int = 5, val farPercent: Int = 25,
                       val missBonus: Int = 2, val bonusCap: Int = 20) {
    init {
        require(intervalMinutes in 1..10080 && cooldownMinutes in 0..43200)
        require(nearPercent in 0..100 && farPercent in nearPercent..100 && missBonus in 0..100 && bonusCap in 0..100)
    }
    fun decide(global: Boolean, enabled: Boolean, quiet: Boolean, now: Long, lastChat: Long,
               lastHit: Long, misses: Int, roll: () -> Int): String {
        if (!global || !enabled) return "disabled"
        if (quiet) return "quiet"
        if (lastHit > 0 && now - lastHit < cooldownMinutes * 60000L) return "cooldown"
        val distance = if (lastChat <= 0L) 1.0 else ((now - lastChat).coerceAtLeast(0) / 86400000.0).coerceAtMost(1.0)
        val chance = nearPercent + (farPercent - nearPercent) * distance + min(bonusCap.toLong(), misses.toLong().coerceAtLeast(0) * missBonus)
        return if (roll() < chance.coerceAtMost(100.0)) "hit" else "miss"
    }
}
