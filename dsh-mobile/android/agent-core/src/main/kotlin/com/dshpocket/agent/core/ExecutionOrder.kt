package com.dshpocket.agent.core

/**
 * R27.13 single execution entry.
 *
 * Every phone action goes through one fixed order:
 *
 *   guards -> screen gate -> irreversible decision and consent check ->
 *   execute -> guard re-check -> run record
 *
 * The app allowlist is checked before the action and again after it, so an
 * action cannot drift into an app the user never allowed. The assistant never
 * taps its own interface, and an action whose target element is not resolved is
 * refused rather than tapped blindly.
 */
object ExecutionOrder {

    enum class Stage {
        GUARDS,
        SCREEN_GATE,
        IRREVERSIBLE_AND_CONSENT,
        EXECUTE,
        GUARD_VERIFY,
        RUN_RECORD,
    }

    val ORDER: List<Stage> = listOf(
        Stage.GUARDS,
        Stage.SCREEN_GATE,
        Stage.IRREVERSIBLE_AND_CONSENT,
        Stage.EXECUTE,
        Stage.GUARD_VERIFY,
        Stage.RUN_RECORD,
    )

    data class Step(val stage: Stage, val outcome: String, val detail: String = "")

    /** Records the stages a single action went through, in order. */
    class Recorder {
        private val steps = mutableListOf<Step>()

        fun record(stage: Stage, outcome: String, detail: String = "") {
            steps += Step(stage, outcome, detail)
        }

        fun steps(): List<Step> = steps.toList()

        /** True when the recorded stages are a prefix-consistent run of [ORDER]. */
        fun inOrder(): Boolean {
            val indices = steps.map { ORDER.indexOf(it.stage) }
            return indices == indices.sorted() && indices.distinct().size == indices.size
        }

        /** True when every stage of the fixed order was passed. */
        fun complete(): Boolean = steps.map { it.stage }.containsAll(ORDER)

        fun clear() = steps.clear()
    }

    const val APP_NOT_ALLOWED = "APP_NOT_ALLOWED"
    const val SELF_UI_DENIED = "SELF_UI_WRITE_DENIED"
    const val TARGET_UNRESOLVED = "TARGET_NOT_RESOLVED"

    /**
     * Check the app allowlist around one action.
     *
     * [before] and [after] are the foreground packages on either side. Null when
     * both are allowed, otherwise the denial code.
     */
    fun appListCheck(allowed: Set<String>, before: String?, after: String?): String? = when {
        before != null && before !in allowed -> APP_NOT_ALLOWED
        after != null && after !in allowed -> APP_NOT_ALLOWED
        else -> null
    }

    /** The assistant never writes to its own interface; that would be self-authorization. */
    fun selfUiCheck(targetPackage: String?, ownPackage: String?): String? =
        if (ownPackage != null && targetPackage == ownPackage) SELF_UI_DENIED else null

    /** Without a resolved element there is nothing to tap, so nothing is tapped. */
    fun resolvedTargetCheck(resolved: Boolean): String? = if (resolved) null else TARGET_UNRESOLVED
}