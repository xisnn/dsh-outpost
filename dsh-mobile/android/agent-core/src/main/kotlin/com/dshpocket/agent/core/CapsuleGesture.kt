package com.dshpocket.agent.core

import kotlin.math.hypot

class CapsuleGesture(private val slop: Int) {
    enum class Phase { IDLE, PRESSED, DRAG, VOICE }
    var phase = Phase.IDLE
        private set
    private var downAt = 0L
    private var x = 0f
    private var y = 0f

    fun down(now: Long, rawX: Float, rawY: Float) {
        downAt = now
        x = rawX
        y = rawY
        phase = Phase.PRESSED
    }

    fun move(rawX: Float, rawY: Float) {
        if (phase == Phase.PRESSED && hypot(rawX - x, rawY - y) > slop) phase = Phase.DRAG
    }

    fun hold(now: Long): Boolean {
        if (phase != Phase.PRESSED || now - downAt < HOLD_MS) return false
        phase = Phase.VOICE
        return true
    }

    fun release(): Phase = phase.also { phase = Phase.IDLE }

    companion object {
        const val HOLD_MS = 380L
        enum class Zone { DRAFT, SEND, CANCEL }
        fun zone(riseDp: Float) = when {
            riseDp >= 136 -> Zone.CANCEL
            riseDp >= 56 -> Zone.SEND
            else -> Zone.DRAFT
        }
        fun outcome(zone: Zone, duration: Long, transcript: String) =
            if (duration < 400 || transcript.isBlank()) Zone.CANCEL else zone
    }
}
