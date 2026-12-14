package com.dshpocket.agent.core

import java.security.MessageDigest

/**
 * P4-0.1 P0-3A: screen-generation binding for phone actions.
 *
 * The accessibility adapter hands the model positional element ids (`n1`, `n2`,
 * ...) that only mean something inside the traversal that produced them. Before
 * this guard, tap/scroll/key/type re-resolved those ids against whatever tree
 * was live at action time: after a navigation inside the SAME package, `n5`
 * could resolve to a different control and the gesture would land there.
 *
 * The contract now is: an action may only run while the live screen still
 * matches the last snapshot that was actually shown to the model. Any change
 * (different package, different window content, lock state, sensitivity) makes
 * the published fingerprint stale and the action is refused with STALE_SCREEN
 * until the model re-snapshots. Refusal only — this never grants anything.
 *
 * Pure Kotlin so the decision logic is covered by JVM tests in CI; the
 * accessibility service supplies the fingerprints.
 */
object ScreenGuard {
    /** Identity of one snapshot element, independent of the Android node tree. */
    data class ElementSig(
        val id: String,
        val text: String,
        val description: String,
        val className: String,
        val bounds: String,
        val flags: String,
        val hintText: String = "",
        val resourceId: String = "",
    )

    private data class Publication(val fingerprint: String, val markedIds: Set<String>?)

    @Volatile private var published: Publication? = null
    @Volatile private var modelVisible: Publication? = null

    fun fingerprint(
        packageName: String?,
        displayId: Int,
        locked: Boolean,
        sensitive: Boolean,
        elements: List<ElementSig>,
    ): String {
        val sb = StringBuilder()
        sb.append(packageName ?: "").append('|')
            .append(displayId).append('|')
            .append(locked).append('|')
            .append(sensitive)
        for (e in elements) {
            sb.append('\n')
            for (field in listOf(e.id, e.text, e.description, e.className, e.bounds, e.flags, e.hintText, e.resourceId)) {
                sb.append(field.length).append(':').append(field)
            }
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(sb.toString().toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    /** Record the fingerprint of a snapshot that was returned to the model. */
    fun publish(fingerprint: String, markedIds: Set<String>? = null) {
        published = Publication(fingerprint, markedIds?.toSet())
    }

    /** A tool batch can act on SoM IDs only after a model request includes that observation. */
    fun beginModelTurn() {
        modelVisible = published
    }

    /** True when no snapshot was published, or the live screen no longer matches it. */
    fun isStale(currentFingerprint: String): Boolean = published?.fingerprint != currentFingerprint

    fun isStaleForElement(currentFingerprint: String, elementId: String): Boolean {
        val current = published ?: return true
        if (current.fingerprint != currentFingerprint) return true
        val shown = modelVisible
        if (current.markedIds == null && shown?.markedIds == null) return false
        return shown?.fingerprint != currentFingerprint ||
            current.markedIds?.contains(elementId) == false || shown.markedIds?.contains(elementId) == false
    }

    fun isStaleForGesture(fingerprint: String, ids: Set<String>): Boolean =
        modelVisible?.fingerprint != fingerprint || isStale(fingerprint) || ids.any { isStaleForElement(fingerprint, it) }

    /**
     * Screen-staleness decision used by the accessibility service before an action.
     * [snapshotError] is true when the live snapshot could not be captured;
     * [liveFingerprint] is the live screen fingerprint (null when unavailable).
     *
     * Fail-closed: a snapshot failure means the live screen cannot be verified
     * against the published snapshot, so the action is refused (stale). Refusal
     * only - this never grants anything.
     */
    fun staleDecision(snapshotError: Boolean, liveFingerprint: String?): Boolean {
        if (snapshotError) return true
        return isStale(liveFingerprint ?: return true)
    }

    fun publishedFingerprint(): String? = published?.fingerprint

    /** Forget screen observations when a phone run ends. */
    fun reset() {
        published = null
        modelVisible = null
    }
}
