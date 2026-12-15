package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class AccessibilityRepairPolicyTest {
    @Test fun consentAndHelperAreRequired() {
        val policy = AccessibilityRepairPolicy()
        assertEquals(AccessibilityRepairDecision.Action.NONE, policy.next(false, false, false, true).action)
        assertEquals(AccessibilityRepairDecision.Action.NONE, policy.next(false, false, true, false).action)
        assertEquals(AccessibilityRepairDecision.Action.USER_CONFIRMATION, policy.next(false, false, true, true).action)
        assertEquals(AccessibilityRepairDecision.Action.RECONNECT, policy.next(false, true, true, true).action)
    }
    @Test fun boundedBackoffAndConnectedReset() {
        val policy = AccessibilityRepairPolicy()
        assertEquals(3000, policy.next(false, true, true, true).waitMs)
        assertEquals(2000, policy.next(false, true, true, true).waitMs)
        assertEquals(AccessibilityRepairDecision.Action.GAVE_UP, policy.next(false, true, true, true).action)
        assertEquals(0, policy.next(true, true, true, true).attempt)
        assertEquals(1, policy.next(false, true, true, true).attempt)
    }
    @Test fun revocationOrOptOutEndsAnInFlightEpisode() {
        val policy = AccessibilityRepairPolicy()
        policy.next(false, true, true, true)
        assertEquals(AccessibilityRepairDecision.Action.NONE, policy.next(false, true, false, true).action)
        assertEquals(1, policy.next(false, true, true, true).attempt)
        assertEquals(AccessibilityRepairDecision.Action.USER_CONFIRMATION, policy.next(false, false, true, true).action)
        assertEquals(1, policy.next(false, true, true, true).attempt)
    }
}
