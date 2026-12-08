package com.dshpocket.agent.core

/**
 * R27.13 stop and fallback rules for reading a screen.
 *
 *  - A tree that reads empty is read once more after a short pause; only two
 *    empty reads count as empty.
 *  - When the tree is not good enough, the text on screen is always read, and
 *    the outcome is reported as empty, illegible, timeout, unavailable or failed.
 *  - When the window cannot be read but a screenshot is available, the app is
 *    not launched again; the run goes through vision instead.
 *  - An input box that is not in the tree is tapped and then filled by clipboard
 *    paste, with the text before and after checked against what was read.
 *  - A video or live screen is never paused. The run waits out its cap and then
 *    draws a conclusion.
 */
object ScreenReadFallback {

    /** Pause between the first and the second read of an empty tree. */
    const val REREAD_DELAY_MS = 300L

    /** Two empty reads in a row is the verdict; one is not. */
    const val EMPTY_READ_LIMIT = 2

    enum class Route { TREE, TEXT, VISION, STOP }

    data class Plan(
        val route: Route,
        val status: String,
        val note: String,
    )

    /** True while another read is still worth making. */
    fun needsReread(empty: Boolean, attemptsSoFar: Int): Boolean = empty && attemptsSoFar < EMPTY_READ_LIMIT

    /** The status reported once the reads are done. */
    fun emptyStatus(emptyReads: Int): String = if (emptyReads >= EMPTY_READ_LIMIT) "empty" else "retry"

    /**
     * What to do with a screen whose tree is not good enough.
     *
     * [windowReadable] false with [screenshotAvailable] true means the app must
     * not be launched again: vision takes over.
     */
    fun plan(
        treeGoodEnough: Boolean,
        windowReadable: Boolean,
        screenshotAvailable: Boolean,
        textStatus: TreeQuality.Status? = null,
    ): Plan {
        if (!windowReadable) {
            return if (screenshotAvailable) {
                Plan(Route.VISION, "unavailable", DO_NOT_RELAUNCH)
            } else {
                Plan(Route.STOP, "unavailable", "window unreadable and no screenshot; stop and report")
            }
        }
        if (treeGoodEnough) return Plan(Route.TREE, "ok", "tree is good enough")
        val status = textStatus ?: TreeQuality.Status.OK
        return when (status) {
            TreeQuality.Status.OK, TreeQuality.Status.PARTIAL -> Plan(Route.TEXT, status.name.lowercase(), "read the text on screen")
            TreeQuality.Status.EMPTY -> Plan(Route.TEXT, "empty", "tree and text are both empty")
            TreeQuality.Status.ILLEGIBLE -> Plan(Route.TEXT, "illegible", "text on screen cannot be read")
            TreeQuality.Status.TIMEOUT -> Plan(Route.TEXT, "timeout", "text read timed out")
            TreeQuality.Status.UNAVAILABLE -> Plan(Route.TEXT, "unavailable", "text read unavailable")
            TreeQuality.Status.FAILED -> Plan(Route.TEXT, "failed", "text read failed")
        }
    }

    /** Text the model must see when the window is unreadable but pixels exist. */
    const val DO_NOT_RELAUNCH = "window is unreadable but a screenshot exists: do not launch the app again, use vision"

    data class PastePlan(
        val tapFirst: Boolean,
        val useClipboard: Boolean,
        val verifyBeforeAfter: Boolean,
        val method: String,
    )

    /**
     * How to put text into a box.
     *
     * When the box is absent from the tree, tap the point first, paste from the
     * clipboard, and compare the text read before and after.
     */
    fun pastePlan(inputInTree: Boolean, hasCoordinates: Boolean = true): PastePlan = when {
        inputInTree -> PastePlan(tapFirst = false, useClipboard = false, verifyBeforeAfter = false, method = "type")
        hasCoordinates -> PastePlan(tapFirst = true, useClipboard = true, verifyBeforeAfter = true, method = "tap_then_clipboard_paste")
        else -> PastePlan(tapFirst = false, useClipboard = false, verifyBeforeAfter = false, method = "unavailable")
    }

    data class PasteCheck(val applied: Boolean, val reason: String)

    /** Compare the text read before and after typing. */
    fun verifyPaste(before: String, after: String, expected: String): PasteCheck {
        val wanted = EvidenceLedger.normalize(expected)
        if (wanted.isEmpty()) return PasteCheck(false, "nothing to type")
        val afterNormalized = EvidenceLedger.normalize(after)
        if (afterNormalized.contains(wanted)) return PasteCheck(true, "text on screen matches what was typed")
        if (EvidenceLedger.normalize(before) == afterNormalized) return PasteCheck(false, "screen text did not change")
        return PasteCheck(false, "screen text changed but does not contain what was typed")
    }

    /** A video or live surface is never paused to read it. */
    const val NO_PAUSE = "video and live screens are never paused; wait out the cap and conclude"

    /**
     * Media screens keep moving. The run waits until [capMs] and then decides
     * with whatever it has; it never issues a pause action.
     */
    fun mediaWaitPlan(capMs: Long): Plan = Plan(Route.TEXT, "timeout", NO_PAUSE + " (cap " + capMs + "ms)")

    /** True when a pause action must be refused on this surface. */
    fun refusesPause(label: String?): Boolean {
        if (label.isNullOrBlank()) return false
        val text = label.lowercase()
        return listOf("暂停", "pause", "播放", "play").any { text.contains(it) }
    }
}