package com.dshpocket.agent.core

/**
 * R16.3: three-layer tap execution for targets that already passed the safety
 * policy: ACTION_CLICK, then an accessibility coordinate tap, then (virtual
 * secondary display only) the built-in shell host tap. The shell layer never
 * runs on the main display, and no layer may skip the payment/password/self
 * checks that authorized the tap in the first place.
 *
 * Pure Kotlin so the contract is covered by JVM tests in CI.
 */
object TapFallbackDecision {
    enum class Next { DONE, GESTURE, SHELL, FAILED }

    fun afterClick(actionClickSucceeded: Boolean): Next =
        if (actionClickSucceeded) Next.DONE else Next.GESTURE

    fun afterGesture(result: String, displayId: Int): Next = when {
        result == "OK_GESTURE" -> Next.DONE
        result == "GESTURE_FAILED" && displayId > 0 -> Next.SHELL
        else -> Next.FAILED
    }

    fun afterShell(shellSucceeded: Boolean): Next =
        if (shellSucceeded) Next.DONE else Next.FAILED
}
