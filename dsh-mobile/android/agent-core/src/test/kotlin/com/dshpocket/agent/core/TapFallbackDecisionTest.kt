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
        assertEquals(Next.DONE, TapFallbackDecision.afterGesture(true, 0))
        assertEquals(Next.DONE, TapFallbackDecision.afterGesture(true, 2))
        assertEquals(Next.SHELL, TapFallbackDecision.afterGesture(false, 2))
        assertEquals(Next.FAILED, TapFallbackDecision.afterGesture(false, 0))
        assertEquals(Next.FAILED, TapFallbackDecision.afterGesture(false, -1))
    }

    @Test
    fun shellOutcomeIsTerminal() {
        assertEquals(Next.DONE, TapFallbackDecision.afterShell(true))
        assertEquals(Next.FAILED, TapFallbackDecision.afterShell(false))
    }
}
