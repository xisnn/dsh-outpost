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

    @Test fun hapticIntensityLevelsDifferentiateMotorFeelAcrossApis() {
        assertEquals("CLOCK_TICK", HapticFeedbackPolicy.constantName(HapticKind.TICK, 26, HapticIntensity.GENTLE))
        assertEquals("TEXT_HANDLE_MOVE", HapticFeedbackPolicy.constantName(HapticKind.TICK, 27, HapticIntensity.GENTLE))
        assertEquals("CONTEXT_CLICK", HapticFeedbackPolicy.constantName(HapticKind.LONG_PRESS, 34, HapticIntensity.GENTLE))
        assertEquals("VIRTUAL_KEY", HapticFeedbackPolicy.constantName(HapticKind.REJECT, 34, HapticIntensity.GENTLE))

        for (kind in HapticKind.entries) {
            for (sdk in listOf(26, 27, 29, 30, 36)) {
                assertEquals(
                    HapticFeedbackPolicy.constantName(kind, sdk),
                    HapticFeedbackPolicy.constantName(kind, sdk, HapticIntensity.STANDARD),
                )
            }
        }

        assertEquals("KEYBOARD_TAP", HapticFeedbackPolicy.constantName(HapticKind.TICK, 34, HapticIntensity.CRISP))
        assertEquals("VIRTUAL_KEY", HapticFeedbackPolicy.constantName(HapticKind.TAP, 34, HapticIntensity.CRISP))
        assertEquals("LONG_PRESS", HapticFeedbackPolicy.constantName(HapticKind.CONFIRM, 29, HapticIntensity.CRISP))
        assertEquals("CONFIRM", HapticFeedbackPolicy.constantName(HapticKind.CONFIRM, 30, HapticIntensity.CRISP))
    }
}
