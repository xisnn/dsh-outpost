package com.dshpocket.agent.core

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Run-local limits for navigating content apps, independent of model tool arguments. */
class CollectionBudgetGuard(goal: String, private val maxSteps: Int) {
    data class Screen(val packageName: String, val fingerprint: String?)

    data class Block(val code: String, val instruction: String, val samples: Int, val stepsRemaining: Int) {
        fun content(): String = buildJsonObject {
            put("code", code)
            put("instruction", instruction)
            put("sampleActions", samples)
            put("stepsRemaining", stepsRemaining)
        }.toString()
    }

    private val explicitCollection = COLLECTION_GOAL.containsMatchIn(goal)
    private var collecting = false
    private var samples = 0
    private var withoutNotes = 0
    private var scrolls = 0
    private var unchangedScrolls = 0
    private val visited = mutableMapOf<Screen, Int>()
    private val savedNoteDigests = mutableSetOf<String>()
    private var source: Screen? = null

    fun needsScreen(call: ToolCall): Boolean = call.name in BROWSING || call.name == "phone_key"

    fun wrapUpDue(step: Int): Boolean = collecting && maxSteps - step <= WRAP_UP_STEPS

    fun before(call: ToolCall, step: Int, screen: Screen?): Block? {
        if (call.name !in BROWSING) return null
        val destination = (call.arguments["package"] as? String).takeIf { call.name in APP_OPENS }
        val browsingPackage = destination ?: screen?.packageName ?: source?.packageName
        if (!isContentSource(browsingPackage)) return null
        collecting = true
        val next = screen?.takeIf { it.packageName == browsingPackage }
        if (next != null && source?.packageName != next.packageName) resetScrolls()
        if (next != null) source = next
        val code = when {
            wrapUpDue(step) -> "COLLECTION_WRAP_UP_RESERVED"
            samples >= SAMPLE_LIMIT -> "COLLECTION_SAMPLE_LIMIT"
            withoutNotes >= NO_NOTES_LIMIT -> "COLLECTION_NO_NEW_NOTES"
            (visited[next] ?: 0) >= REPEAT_VISIT_LIMIT && call.name != "phone_type" -> "COLLECTION_REPEATED_PAGE"
            call.name == "phone_scroll" && unchangedScrolls >= UNCHANGED_SCROLL_LIMIT -> "COLLECTION_SCROLL_STALLED"
            call.name == "phone_scroll" && scrolls >= PAGE_SCROLL_LIMIT -> "COLLECTION_PAGE_SCROLL_LIMIT"
            else -> null
        }
        if (code == null) {
            samples++
            withoutNotes++
            if (call.name == "phone_scroll") scrolls++
            return null
        }
        val instruction = if (code in PAGE_BLOCKS) {
            "Stop scrolling or reopening this page. Go back or choose a different post. Append any new findings now, or finish the document."
        } else {
            "Stop browsing. Use workspace_read on the notes saved by workspace_append, create the final .md or .docx now, then export or share if requested. Record this protection in the collection summary."
        }
        return Block(code, instruction, samples, (maxSteps - step).coerceAtLeast(0))
    }

    fun after(call: ToolCall, status: ToolStatus, before: Screen?, after: Screen?) {
        if (call.name == "workspace_append" && status == ToolStatus.OK) {
            val content = (call.arguments["content"] as? String)?.trim()?.replace(WHITESPACE, " ")
            if (!content.isNullOrBlank() && savedNoteDigests.add(digestArguments(mapOf("content" to content)))) {
                withoutNotes = 0
            }
        }
        if (!collecting || !needsScreen(call)) return
        val beforeFingerprint = before?.fingerprint
        val changed = after?.fingerprint != null && after != before
        if (call.name == "phone_scroll" && isContentSource(before?.packageName ?: source?.packageName)) {
            if (changed && status == ToolStatus.OK) unchangedScrolls = 0
            else if (beforeFingerprint != null || status != ToolStatus.OK) unchangedScrolls++
            return
        }
        if (changed && status == ToolStatus.OK) {
            resetScrolls()
            source = after?.takeIf { isContentSource(it.packageName) }
            if (source != null && call.name in BROWSING) {
                val page = checkNotNull(source)
                visited[page] = (visited[page] ?: 0) + 1
            }
        }
    }

    private fun resetScrolls() {
        scrolls = 0
        unchangedScrolls = 0
    }

    private fun isContentSource(packageName: String?): Boolean = isKnownContentPackage(packageName) ||
        (explicitCollection && packageName != null && packageName !in NON_CONTENT_PACKAGES &&
            !packageName.startsWith("com.android.") && !packageName.startsWith("com.google.android.") &&
            !packageName.startsWith("com.dshoutpost."))

    companion object {
        const val WRAP_UP_STEPS = 4
        const val SAMPLE_LIMIT = 12
        const val PAGE_SCROLL_LIMIT = 5
        fun isKnownContentPackage(packageName: String?): Boolean = packageName in CONTENT_PACKAGES
        private const val UNCHANGED_SCROLL_LIMIT = 2
        private const val NO_NOTES_LIMIT = 8
        private const val REPEAT_VISIT_LIMIT = 3
        private val WHITESPACE = Regex("""\s+""")
        private val COLLECTION_GOAL = Regex("""采集|搜集|收集|调研|多篇|多帖|对比.{0,10}帖子|\b(?:collect|gather|research|sample)\b""", RegexOption.IGNORE_CASE)
        private val APP_OPENS = setOf("phone_open", "app_shortcut_open")
        private val BROWSING = APP_OPENS + setOf("phone_scroll", "phone_tap", "phone_tap_xy", "phone_type")
        private val PAGE_BLOCKS = setOf("COLLECTION_REPEATED_PAGE", "COLLECTION_SCROLL_STALLED", "COLLECTION_PAGE_SCROLL_LIMIT")
        private val CONTENT_PACKAGES = setOf(
            "com.xingin.xhs", "com.zhihu.android", "com.sina.weibo", "tv.danmaku.bili", "com.ss.android.ugc.aweme",
            "com.zhiliaoapp.musically", "com.smile.gifmaker", "com.ss.android.article.news", "com.tencent.news",
            "com.netease.newsreader.activity", "com.reddit.frontpage", "com.quora.android", "com.google.android.youtube",
            "com.android.chrome", "org.mozilla.firefox",
        )
        private val NON_CONTENT_PACKAGES = setOf(
            "com.dshpocket", WeChatFileTransfer.PACKAGE, "cn.wps.moffice_eng", "cn.wps.moffice", "com.tencent.mobileqq",
            "com.microsoft.office.outlook", "com.whatsapp", "org.telegram.messenger",
        )
    }
}
