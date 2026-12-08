package com.dshpocket.agent.core

/**
 * R27.13 evidence ledger.
 *
 * Everything the assistant actually read during one task goes in: screen
 * readings, web pages, command output, files it read, and facts carried inside
 * tool results. Three things never count as evidence:
 *
 *  - text the assistant itself typed;
 *  - a file the assistant wrote and then read back;
 *  - input-box content read after the user took over.
 *
 * Entries are redacted before they are stored, truncated per source, and the
 * same original text keeps only its most recent occurrence. The whole ledger is
 * capped, oldest first out.
 *
 * The verifier and the predictive check share this ledger and the same
 * selection rule, so a claim cannot pass one and fail the other for lack of
 * material.
 */
class EvidenceLedger(
    private val maxEntries: Int = DEFAULT_MAX_ENTRIES,
    private val maxChars: Int = DEFAULT_MAX_CHARS,
    val recentForAnswer: Int = DEFAULT_RECENT_FOR_ANSWER,
) {

    enum class Source { SCREEN, WEB, COMMAND, FILE, TOOL }

    data class Entry(
        val id: Int,
        val source: Source,
        val origin: String,
        val text: String,
        val at: Long,
        val screenshotId: String? = null,
    )

    private val entries = ArrayDeque<Entry>()
    private val typedTexts = LinkedHashSet<String>()
    private val writtenPaths = LinkedHashSet<String>()
    private var takeoverActive = false
    private var nextId = 1

    /** Record what the assistant typed, so a later read of it is never evidence. */
    fun noteTyped(text: String) {
        val normalized = normalize(text)
        if (normalized.length >= 2) typedTexts += normalized
    }

    /** Record a path the assistant wrote, so reading it back is never evidence. */
    fun noteWrittenPath(path: String) {
        val normalized = normalize(path)
        if (normalized.isNotEmpty()) writtenPaths += normalized
    }

    /** After the user takes over, what sits in an input box is theirs, not evidence. */
    fun noteTakeover(active: Boolean = true) {
        takeoverActive = active
    }

    fun isTakeoverActive(): Boolean = takeoverActive

    fun entries(): List<Entry> = entries.toList()

    fun size(): Int = entries.size

    fun totalChars(): Int = entries.sumOf { it.text.length }

    /** Why a candidate was refused, or null when it may be stored. */
    fun refusalFor(source: Source, origin: String, text: String, fromInputField: Boolean = false): String? {
        if (text.isBlank()) return "empty"
        val normalized = normalize(text)
        if (normalized.isEmpty()) return "empty"
        if (typedTexts.any { it.length >= 2 && normalized.contains(it) }) return "assistant_typed"
        if (source == Source.FILE && writtenPaths.any { normalize(origin).contains(it) || it.contains(normalize(origin)) }) {
            return "assistant_written_file"
        }
        if (fromInputField && takeoverActive) return "user_takeover_input"
        return null
    }

    /**
     * Store one piece of material. Returns the stored entry, or null when it is
     * not evidence (see [refusalFor]).
     */
    fun record(
        source: Source,
        origin: String,
        rawText: String,
        at: Long = System.currentTimeMillis(),
        screenshotId: String? = null,
        fromInputField: Boolean = false,
    ): Entry? {
        val trimmed = rawText.trim()
        if (refusalFor(source, origin, trimmed, fromInputField) != null) return null
        val redacted = redact(trimmed)
        val clipped = redacted.take(limitFor(source))
        val key = normalize(clipped)
        if (key.isEmpty()) return null
        // The same original text keeps only its most recent occurrence.
        entries.removeAll { normalize(it.text) == key }
        val entry = Entry(nextId++, source, origin.trim(), clipped, at, screenshotId)
        entries.addLast(entry)
        trim()
        return entry
    }

    private fun trim() {
        while (entries.size > maxEntries) entries.removeFirst()
        while (entries.size > 1 && totalChars() > maxChars) entries.removeFirst()
    }

    /** Clear everything; used when a run ends. */
    fun reset() {
        entries.clear()
        typedTexts.clear()
        writtenPaths.clear()
        takeoverActive = false
        nextId = 1
    }

    companion object {
        const val DEFAULT_MAX_ENTRIES = 80
        const val DEFAULT_MAX_CHARS = 24_000
        const val DEFAULT_RECENT_FOR_ANSWER = 6

        /** Per-source truncation, applied after redaction. */
        fun limitFor(source: Source): Int = when (source) {
            Source.SCREEN -> 1_200
            Source.WEB -> 2_000
            Source.COMMAND -> 1_500
            Source.FILE -> 2_000
            Source.TOOL -> 1_200
        }

        private val SPACES = Regex("\\s+")
        private val PUNCT = Regex("[\\p{P}\\p{S}]+")

        fun normalize(text: String): String =
            PUNCT.replace(SPACES.replace(text.lowercase(), ""), "")

        private val PHONE = Regex("(?<!\\d)1[3-9]\\d{9}(?!\\d)")
        private val EMAIL = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
        private val CARD = Regex("(?<!\\d)\\d{15,19}(?!\\d)")
        private val SECRET_LINE = Regex(
            "(?i)(password|passwd|secret|token|api[_-]?key|密码|口令|密钥|验证码)\\s*[:：=]\\s*\\S+",
        )
        private val BARE_CODE = Regex("(?<!\\d)\\d{4,8}(?!\\d)")

        const val MASK = "***"

        /** Redact before anything is stored. */
        fun redact(text: String): String = text
            .replace(SECRET_LINE) { match -> match.value.substringBefore(':').substringBefore('：') + ": " + MASK }
            .replace(EMAIL, MASK)
            .replace(CARD, MASK)
            .replace(PHONE, MASK)
    }
}