package com.dshpocket.agent.core

enum class TouchFeedbackKind { TAP, LONG_PRESS, SCROLL, DRAG }

data class AgentTouchEvent(
    val id: String,
    val kind: TouchFeedbackKind,
    val displayId: Int,
    val x: Double,
    val y: Double,
    val toX: Double? = null,
    val toY: Double? = null,
    val label: String,
    val timestamp: Long,
)

class AgentTouchFeedbackBuffer(private val capacity: Int = 32) {
    private val events = ArrayDeque<AgentTouchEvent>()

    @Synchronized fun record(event: AgentTouchEvent) {
        while (events.size >= capacity) events.removeFirst()
        events.addLast(event)
    }

    @Synchronized fun snapshot(): List<AgentTouchEvent> = events.toList()
}

object AgentTouchTelemetry {
    private val buffer = AgentTouchFeedbackBuffer()

    @JvmStatic fun record(
        kind: TouchFeedbackKind, displayId: Int, x: Float, y: Float, width: Int, height: Int,
        toX: Float? = null, toY: Float? = null, label: String, timestamp: Long = System.currentTimeMillis(),
    ): AgentTouchEvent {
        require(width > 0 && height > 0) { "DISPLAY_SIZE_UNAVAILABLE" }
        fun fraction(value: Float, size: Int) = (value / size.toFloat()).coerceIn(0f, 1f).toDouble()
        val event = AgentTouchEvent(
            id = "$timestamp-${kind.name.lowercase()}-$displayId",
            kind = kind, displayId = displayId,
            x = fraction(x, width), y = fraction(y, height),
            toX = toX?.let { fraction(it, width) }, toY = toY?.let { fraction(it, height) },
            label = label.take(48), timestamp = timestamp,
        )
        buffer.record(event)
        return event
    }

    @JvmStatic fun snapshot(): List<AgentTouchEvent> = buffer.snapshot()
}

enum class HapticKind { TICK, TAP, LONG_PRESS, CONFIRM, REJECT }

enum class HapticIntensity { GENTLE, STANDARD, CRISP }

object HapticFeedbackPolicy {
    @JvmStatic fun constantName(kind: HapticKind, sdkInt: Int): String =
        constantName(kind, sdkInt, HapticIntensity.STANDARD)

    @JvmStatic fun constantName(kind: HapticKind, sdkInt: Int, intensity: HapticIntensity): String = when (intensity) {
        HapticIntensity.GENTLE -> when (kind) {
            HapticKind.TICK -> if (sdkInt >= 27) "TEXT_HANDLE_MOVE" else "CLOCK_TICK"
            HapticKind.TAP -> "CLOCK_TICK"
            HapticKind.LONG_PRESS -> "CONTEXT_CLICK"
            HapticKind.CONFIRM -> "CLOCK_TICK"
            HapticKind.REJECT -> "VIRTUAL_KEY"
        }
        HapticIntensity.STANDARD -> when (kind) {
            HapticKind.TICK -> "CLOCK_TICK"
            HapticKind.TAP -> "KEYBOARD_TAP"
            HapticKind.LONG_PRESS -> "LONG_PRESS"
            HapticKind.CONFIRM -> if (sdkInt >= 30) "CONFIRM" else "VIRTUAL_KEY"
            HapticKind.REJECT -> if (sdkInt >= 30) "REJECT" else "LONG_PRESS"
        }
        HapticIntensity.CRISP -> when (kind) {
            HapticKind.TICK -> "KEYBOARD_TAP"
            HapticKind.TAP -> "VIRTUAL_KEY"
            HapticKind.LONG_PRESS -> "LONG_PRESS"
            HapticKind.CONFIRM -> if (sdkInt >= 30) "CONFIRM" else "LONG_PRESS"
            HapticKind.REJECT -> if (sdkInt >= 30) "REJECT" else "LONG_PRESS"
        }
    }
}
