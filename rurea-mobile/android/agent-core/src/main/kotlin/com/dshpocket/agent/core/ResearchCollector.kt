package com.dshpocket.agent.core

/**
 * R27.13 material research orchestration.
 *
 * The fixed order is: recognise the intent, bring the target app up on the
 * secondary display, enter the search term, browse screen by screen, open a
 * detail page to read its title and author, put what was read into the evidence
 * ledger, and return the result to the requesting conversation.
 */
object ResearchCollector {

    /** The standalone inbox session. Never a human conversation. */
    const val INBOX_SESSION_ID = "system-quick-inbox"

    enum class Phase { INTENT, LAUNCH, SEARCH, BROWSE, DETAIL, EVIDENCE, DELIVERY }

    val ORDER: List<Phase> = listOf(
        Phase.INTENT,
        Phase.LAUNCH,
        Phase.SEARCH,
        Phase.BROWSE,
        Phase.DETAIL,
        Phase.EVIDENCE,
        Phase.DELIVERY,
    )

    private val INTENT_WORDS = listOf(
        "搜", "搜索", "查", "查找", "找", "资料", "素材", "参考", "调研", "收集", "看看", "了解一下",
        "search", "research", "find", "look up", "collect", "gather",
    )

    /** True when the request is a research request. */
    fun isResearchIntent(text: String): Boolean {
        val lower = text.lowercase()
        return INTENT_WORDS.any { lower.contains(it) }
    }

    /** The read-only boundary the run states before it starts. */
    fun readOnlyBoundary(): String =
        "只读：不点赞、不评论、不关注、不转发、不分享、不私信、不下载、不踩，不用 AI 解析或继续追问。"

    data class Plan(
        val packageName: String,
        val query: String,
        val phases: List<Phase> = ORDER,
    ) {
        fun next(after: Phase): Phase? = phases.getOrNull(phases.indexOf(after) + 1)
    }

    fun plan(packageName: String, query: String): Plan = Plan(packageName.trim(), query.trim())

    /** One collected item, as read from a detail page. */
    data class Item(
        val title: String,
        val author: String,
        val source: String,
        val evidenceId: Int? = null,
    )

    data class Publication(val sessionId: String, val text: String, val anchor: String) {
        val excludeFromMemory: Boolean get() = true
    }

    fun conversationSession(sessionId: String?): String? =
        sessionId?.takeIf { it.isNotBlank() && it != INBOX_SESSION_ID }

    fun conversationMessage(sessionId: String, runId: String, query: String, items: List<Item>, packageName: String): Publication {
        require(conversationSession(sessionId) != null)
        val body = buildString {
            append("资料收集：")
            append(query.trim())
            append("（来源 ")
            append(packageName)
            append("，共 ")
            append(items.size)
            append(" 条）")
            append('\n')
            items.forEachIndexed { index, item ->
                append(index + 1)
                append(". ")
                append(item.title.ifBlank { "(无标题)" })
                append(" — ")
                append(item.author.ifBlank { "(无作者)" })
                if (item.evidenceId != null) {
                    append(" [证据 #")
                    append(item.evidenceId)
                    append("]")
                }
                append('\n')
            }
        }
        val fingerprint = digestArguments(mapOf(
            "query" to query.trim(), "package" to packageName,
            "items" to items.map { listOf(it.source, it.title, it.author) },
        ))
        return Publication(sessionId, body.trimEnd(), "research-$runId-$fingerprint")
    }

    fun floatingMessage(card: FloatingQuickCard, sourceLabel: String, requestId: String): Publication =
        Publication(INBOX_SESSION_ID, card.archiveText(sourceLabel), "quick-$requestId")

    /**
     * Which screen reading carries a detail page's title and author.
     *
     * On a discovery feed the title lives only in the card description; on a
     * result page it is a text node. Detail pages expose both as text.
     */
    fun detailReading(labels: List<String>): Pair<String, String> {
        val cleaned = labels.map { it.trim() }.filter { it.isNotEmpty() }
        val author = cleaned.firstOrNull { label ->
            label.startsWith("作者") || label.startsWith("@") || label.contains("来自")
        }?.removePrefix("作者")?.removePrefix(":")?.removePrefix("：")?.trim().orEmpty()
        val title = cleaned.firstOrNull { label ->
            label != author && label.length >= 4 && !label.startsWith("作者")
        }.orEmpty()
        return title to author
    }
}