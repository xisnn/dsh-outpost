package com.dshpocket.agent.core

import kotlin.math.abs
import kotlin.math.roundToLong

object CapsuleTransition {
    const val MIN_SCALE = .82f
    fun duration(progress: Float, open: Boolean, enabled: Boolean): Long {
        if (!enabled) return 0
        val current = progress.coerceIn(0f, 1f)
        return ((if (open) 340 else 220) * abs((if (open) 1f else 0f) - current)).roundToLong()
    }
    fun pivotX(width: Int, edge: CapsuleEdge) = if (edge == CapsuleEdge.RIGHT) width.toFloat() else 0f
    fun pivotY(pillTop: Int, panelTop: Int, pillSize: Int) = pillTop - panelTop + pillSize / 2f
}
