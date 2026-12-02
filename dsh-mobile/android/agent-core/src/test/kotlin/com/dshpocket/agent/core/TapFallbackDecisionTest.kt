package com.dshpocket.agent.core

import com.dshpocket.agent.core.TapFallbackDecision.Next
import org.junit.Assert.assertEquals
import org.junit.Test

class TapFallbackDecisionTest {
    @Test
    fun actionClickSuccessEndsAndFailureFallsBackToGesture() {
        assertEquals(Next.DONE, TapFallbackDecision.afterClick(true))
        assertEquals(Next.GESTURE, TapFallbackDecision.afterClick(false))
    }

    @Test
    fun gestureFailureOnlyEscalatesToShellOnAVirtualDisplay() {
        assertEquals(Next.DONE, TapFallbackDecision.afterGesture("OK_GESTURE", 0))
        assertEquals(Next.DONE, TapFallbackDecision.afterGesture("OK_GESTURE", 2))
        assertEquals(Next.SHELL, TapFallbackDecision.afterGesture("GESTURE_FAILED", 2))
        assertEquals(Next.FAILED, TapFallbackDecision.afterGesture("GESTURE_FAILED", 0))
        assertEquals(Next.FAILED, TapFallbackDecision.afterGesture("GESTURE_FAILED", -1))
    }

    @Test fun acceptedOrUncertainGestureNeverInjectsAgain() {
        for (result in listOf("GESTURE_TIMEOUT", "GESTURE_CANCELLED", "CANCELLED", "SCREEN_LOCKED")) {
            assertEquals(Next.FAILED, TapFallbackDecision.afterGesture(result, 7))
        }
    }

    @Test
    fun shellOutcomeIsTerminal() {
        assertEquals(Next.DONE, TapFallbackDecision.afterShell(true))
        assertEquals(Next.FAILED, TapFallbackDecision.afterShell(false))
    }
}
