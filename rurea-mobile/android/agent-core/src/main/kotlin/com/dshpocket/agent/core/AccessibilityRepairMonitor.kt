package com.dshpocket.agent.core

import com.dshpocket.agent.core.AccessibilityRepairDecision.Action

class AccessibilityRepairMonitor(
    private val now: () -> Long,
    private val schedule: (Runnable, Long) -> Unit,
    private val cancel: (Runnable) -> Unit,
    private val observe: () -> Observation,
    private val recover: () -> Unit,
    private val pollMs: Long = 45_000,
) {
    enum class Observation { CONNECTED, AUTHORIZED, NEEDS_CONFIRMATION, PROTECTED, SHELL_DISCONNECTED }
    enum class State { DISABLED, NONE, USER_CONFIRMATION, PROTECTED, SHELL_DISCONNECTED, RECONNECT, GAVE_UP }
    data class Status(val state: State, val attempts: Int = 0)

    private val policy = AccessibilityRepairPolicy()
    private val check = Runnable { recheck() }
    private var enabled = false
    private var attempts = 0
    private var deadline: Long? = null
    private var exhausted = false

    @Volatile var status = Status(State.DISABLED)
        private set

    fun setEnabled(value: Boolean) {
        if (enabled == value) return
        enabled = value
        if (value) recheck() else {
            cancel(check)
            reset()
            status = Status(State.DISABLED)
        }
    }

    fun recheck() {
        if (!enabled) return
        cancel(check)
        val observation = observe()
        if (observation != Observation.AUTHORIZED) {
            if (observation == Observation.CONNECTED || observation == Observation.NEEDS_CONFIRMATION) reset()
            status = Status(when (observation) {
                Observation.CONNECTED -> State.NONE
                Observation.NEEDS_CONFIRMATION -> State.USER_CONFIRMATION
                Observation.PROTECTED -> State.PROTECTED
                Observation.SHELL_DISCONNECTED -> State.SHELL_DISCONNECTED
                Observation.AUTHORIZED -> error("handled above")
            }, attempts)
            schedule(check, pollMs)
            return
        }
        val due = deadline
        val time = now()
        if (due != null && time >= due) {
            deadline = null
            attempts++
            recover()
            if (!enabled) return
        }
        if (deadline == null && !exhausted) {
            val next = policy.next(connected = false, enabled = true, consent = true, helperOnline = true)
            exhausted = next.action == Action.GAVE_UP
            if (!exhausted) deadline = time + next.waitMs
        }
        status = Status(if (exhausted) State.GAVE_UP else State.RECONNECT, attempts)
        schedule(check, deadline?.let { (it - now()).coerceAtLeast(0) } ?: pollMs)
    }

    private fun reset() {
        attempts = 0
        deadline = null
        exhausted = false
        policy.reset()
    }
}
