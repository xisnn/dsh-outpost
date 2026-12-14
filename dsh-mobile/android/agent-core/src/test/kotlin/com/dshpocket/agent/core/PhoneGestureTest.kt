package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class PhoneGestureTest {
    private val press = mapOf("action" to "long_press", "durationMs" to 400, "id" to "n1")
    private val drag = mapOf("action" to "drag", "durationMs" to 1500, "fromX" to 0, "fromY" to 0, "toX" to 1, "toY" to 1)

    @Test
    fun resolvesElementCenterAndNormalizedDisplayEndpoints() {
        val held = PhoneGesture.parse(press).resolve(100, 200) { GesturePoint(45f, 180f) }
        assertTrue(held.longPress)
        assertEquals(held.start, held.end)
        assertTrue(held.crosses(40, 175, 50, 185))
        assertFalse(held.crosses(40, 10, 50, 20))
        val moved = PhoneGesture.parse(drag).resolve(100, 200) { null }
        assertEquals(GesturePoint(99f, 199f), moved.end)
        assertEquals(1500, moved.durationMs)
        assertTrue(moved.crosses(40, 80, 60, 120))
        assertFalse(moved.crosses(40, 160, 60, 180))
    }

    @Test
    fun rejectsMixedTargetsPartialCoordinatesAndOutOfRangeDurations() {
        val invalid = listOf(press + ("durationMs" to 399), press + ("durationMs" to 2001),
            press + ("durationMs" to 500.5), press + ("x" to 0.25), press + ("id" to ""),
            drag + ("durationMs" to 249), drag + ("durationMs" to 1501), drag - "toY",
            drag + ("toX" to Double.NaN), drag + ("toY" to 1.01), drag + ("fromX" to -0.01),
            drag + ("fromId" to "n1"), (drag - "fromX" - "fromY") + ("fromId" to "n1"))
        for (args in invalid) assertThrows(IllegalArgumentException::class.java) { PhoneGesture.parse(args) }
        assertThrows(IllegalArgumentException::class.java) { PhoneGesture.parse(press).resolve(100, 100) { null } }
    }

    @Test
    fun requiresModelVisibleFreshScreenAndNeverFallsBackFromVirtualDisplay() {
        assertTrue(PhoneGesture.displayIsCurrent(3, 3, true))
        assertTrue(PhoneGesture.displayIsCurrent(0, 0, false))
        for ((old, new) in listOf(3 to 0, 3 to -1, 3 to 4, 0 to 0)) {
            assertFalse(PhoneGesture.displayIsCurrent(old, new, true))
        }
        ScreenGuard.reset()
        try {
            ScreenGuard.publish("display-3", setOf("n1"))
            assertTrue(ScreenGuard.isStaleForGesture("display-3", setOf("n1")))
            ScreenGuard.beginModelTurn()
            assertFalse(ScreenGuard.isStaleForGesture("display-3", setOf("n1")))
            assertTrue(ScreenGuard.isStaleForGesture("display-3", setOf("n1", "n2")))
            assertTrue(ScreenGuard.isStaleForGesture("display-4", emptySet()))
        } finally {
            ScreenGuard.reset()
        }
    }
}
