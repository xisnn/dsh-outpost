package com.dshpocket.agent.core

/**
 * R27.13 tree-quality driven text reading.
 *
 * Whether to read the pixels for text is decided by how good the accessibility
 * tree already is, never by a timer:
 *
 *  - the tree is good enough, or the screen is protected -> do not read text;
 *  - the tree is not good enough and it is not clear why -> read text first and
 *    decide afterwards;
 *  - text that adds three or more lines the tree does not have makes the
 *    reading partial rather than complete.
 *
 * Reading text only ever fills in words the tree does not already carry.
 * Misrecognized lines and anything overlapping a password box are dropped.
 */
object TreeQuality {

    /** How a screen read ended. Anything but OK/PARTIAL means the model must not trust text. */
    enum class Status { OK, PARTIAL, EMPTY, ILLEGIBLE, TIMEOUT, UNAVAILABLE, FAILED }

    /** Whether to spend a text read on this screen. */
    enum class Decision {
        /** The tree already answers the question; do not read text. */
        SUFFICIENT,

        /** Password, payment, blocked or otherwise protected; never read text. */
        PROTECTED,

        /** Not good enough and not clearly broken; read text, then decide. */
        UNCERTAIN,
    }

    data class Input(
        val packageName: String?,
        val denial: String? = null,
        val complete: Boolean = true,
        val hasPasswordNode: Boolean = false,
        val paymentPackage: Boolean = false,
        val protectedScreen: Boolean = false,
        val labels: List<String> = emptyList(),
        val nodeCount: Int = 0,
        /** A surface whose content is pixels only: video, live, canvas, map, game. */
        val pixelOnlySurface: Boolean = false,
        val explicit: Boolean = false,
    )

    data class Assessment(
        val decision: Decision,
        val reason: String,
        val distinctLabels: Int,
    ) {
        val readsText: Boolean get() = decision == Decision.UNCERTAIN
    }

    /** Distinct, non-blank labels the tree actually exposes. */
    fun distinctLabels(labels: List<String>): Int =
        labels.map { it.trim() }.filter { it.isNotEmpty() }.distinct().size

    fun assess(input: Input): Assessment {
        val distinct = distinctLabels(input.labels)
        if (input.denial != null) return Assessment(Decision.PROTECTED, "denied: " + input.denial, distinct)
        if (input.hasPasswordNode) return Assessment(Decision.PROTECTED, "password field on screen", distinct)
        if (input.paymentPackage) return Assessment(Decision.PROTECTED, "payment app", distinct)
        if (input.protectedScreen) return Assessment(Decision.PROTECTED, "protected screen", distinct)
        if (input.packageName == null) return Assessment(Decision.UNCERTAIN, "unknown foreground package", distinct)
        if (!input.complete) return Assessment(Decision.UNCERTAIN, "tree was truncated", distinct)
        if (input.pixelOnlySurface) return Assessment(Decision.UNCERTAIN, "pixel-only surface", distinct)
        if (input.nodeCount == 0) return Assessment(Decision.UNCERTAIN, "tree has no nodes", distinct)
        if (input.explicit) return Assessment(Decision.UNCERTAIN, "caller asked for text", distinct)
        if (distinct >= SUFFICIENT_LABELS) return Assessment(Decision.SUFFICIENT, "tree carries enough text", distinct)
        return Assessment(Decision.UNCERTAIN, "tree carries too little text", distinct)
    }

    data class Supplement(
        val visibleText: List<String>,
        val addedLines: Int,
        val status: Status,
    )

    private val WORDY = Regex("[\\p{IsHan}\\p{L}\\p{N}]")
    private val NOISE = Regex("[^\\p{IsHan}\\p{L}\\p{N}\\s\\p{P}]")

    /**
     * A line the recognizer probably got wrong: empty, no word characters at
     * all, mostly symbols, or implausibly long for one text line.
     */
    fun misrecognized(text: String): Boolean {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return true
        if (trimmed.length > 200) return true
        if (!WORDY.containsMatchIn(trimmed)) return true
        val noise = NOISE.findAll(trimmed).count()
        if (noise * 2 > trimmed.length) return true
        // A single stray glyph between spaces is recognition debris, not a label.
        return trimmed.length == 1 && !trimmed[0].isDigit()
    }

    private fun normalizeForCompare(text: String): String =
        text.lowercase().replace(Regex("[\\s\\p{P}]+"), "")

    /**
     * Keep only text the tree does not already carry.
     *
     * [treeLabels] is what the accessibility tree exposes; [lines] is what the
     * recognizer saw; [passwordRegions] are the boxes that must stay unread.
     */
    fun merge(
        treeLabels: List<String>,
        lines: List<ScreenOcrFallbackPolicy.Line>,
        passwordRegions: List<ScreenOcrFallbackPolicy.Region> = emptyList(),
    ): Supplement {
        val known = treeLabels.map(::normalizeForCompare).filter { it.isNotEmpty() }.toSet()
        val kept = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        for (line in lines) {
            val text = line.text.trim()
            if (misrecognized(text)) continue
            val region = line.region
            if (region.left !in 0 until region.right || region.top !in 0 until region.bottom) continue
            if (region.right > 1000 || region.bottom > 1000) continue
            if (passwordRegions.any(region::overlaps)) continue
            val normalized = normalizeForCompare(text)
            if (normalized.isEmpty()) continue
            if (known.any { it.contains(normalized) || normalized.contains(it) }) continue
            if (!seen.add(normalized)) continue
            kept += text
        }
        val status = if (kept.size >= PARTIAL_LINE_THRESHOLD) Status.PARTIAL else Status.OK
        return Supplement(kept, kept.size, status)
    }

    /** Map a text-read failure to the status the model should see. */
    fun statusOfFailure(code: String?): Status = when {
        code == null -> Status.OK
        code.contains("timeout", ignoreCase = true) -> Status.TIMEOUT
        code.contains("illegible", ignoreCase = true) || code.contains("black_frame", ignoreCase = true) -> Status.ILLEGIBLE
        code.contains("unavailable", ignoreCase = true) || code.contains("not_connected", ignoreCase = true) -> Status.UNAVAILABLE
        code.contains("empty", ignoreCase = true) || code.contains("no_active_window", ignoreCase = true) -> Status.EMPTY
        else -> Status.FAILED
    }

    const val SUFFICIENT_LABELS = 3

    /** Three or more new lines means the tree alone would have misled the answer. */
    const val PARTIAL_LINE_THRESHOLD = 3
}