package com.dshpocket.agent.core

enum class AccessibilityRepairState { IDLE, PENDING, REPAIRING }

data class AccessibilityRepairDecision(
    val state: AccessibilityRepairState,
    val action: Action = Action.NONE,
    val waitMs: Long = 0,
    val attempt: Int = 0,
) {
    enum class Action { NONE, USER_CONFIRMATION, RECONNECT, GAVE_UP }
}

/** A single serialized recovery episode. Android retains ownership of the accessibility grant. */
class AccessibilityRepairPolicy(
    private val graceMs: Long = 3_000,
    private val backoffMs: Long = 2_000,
    private val maxAttempts: Int = 2,
) {
    private var attempts = 0
    fun reset() { attempts = 0 }

    fun next(connected: Boolean, enabled: Boolean, consent: Boolean, helperOnline: Boolean): AccessibilityRepairDecision {
        if (connected || !consent || !helperOnline) {
            reset()
            return AccessibilityRepairDecision(AccessibilityRepairState.IDLE)
        }
        if (!enabled) {
            reset()
            return AccessibilityRepairDecision(AccessibilityRepairState.IDLE, AccessibilityRepairDecision.Action.USER_CONFIRMATION)
        }
        if (attempts >= maxAttempts) return AccessibilityRepairDecision(AccessibilityRepairState.IDLE, AccessibilityRepairDecision.Action.GAVE_UP)
        val wait = if (attempts == 0) graceMs else backoffMs * attempts
        attempts++
        return AccessibilityRepairDecision(
            if (attempts == 1) AccessibilityRepairState.PENDING else AccessibilityRepairState.REPAIRING,
            AccessibilityRepairDecision.Action.RECONNECT, wait, attempts,
        )
    }
}
