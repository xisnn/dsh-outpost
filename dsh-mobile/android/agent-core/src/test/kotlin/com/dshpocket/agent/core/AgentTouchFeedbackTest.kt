package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentTouchFeedbackTest {
    @Test fun normalizesCoordinatesAndKeepsRingOrder() {
        val buffer = AgentTouchFeedbackBuffer(2)
        repeat(3) { index ->
            buffer.record(AgentTouchEvent("$index", TouchFeedbackKind.TAP, 3, .5, .25, label = "tap", timestamp = index.toLong()))
        }
        assertEquals(listOf("1", "2"), buffer.snapshot().map { it.id })
        val event = AgentTouchTelemetry.record(TouchFeedbackKind.DRAG, 4, 50f, -2f, 100, 200,
            toX = 150f, toY = 100f, label = "drag", timestamp = 99)
        assertEquals(.5, event.x, .0001)
        assertEquals(0.0, event.y, .0001)
        assertEquals(1.0, event.toX!!, .0001)
        assertEquals(.5, event.toY!!, .0001)
    }

    @Test fun hapticMappingsRespectApiBoundaries() {
        assertEquals("VIRTUAL_KEY", HapticFeedbackPolicy.constantName(HapticKind.CONFIRM, 26))
        assertEquals("CONFIRM", HapticFeedbackPolicy.constantName(HapticKind.CONFIRM, 30))
        assertEquals("LONG_PRESS", HapticFeedbackPolicy.constantName(HapticKind.REJECT, 29))
        assertEquals("REJECT", HapticFeedbackPolicy.constantName(HapticKind.REJECT, 36))
        assertTrue(HapticKind.entries.all { HapticFeedbackPolicy.constantName(it, 26).isNotBlank() })
    }
}
