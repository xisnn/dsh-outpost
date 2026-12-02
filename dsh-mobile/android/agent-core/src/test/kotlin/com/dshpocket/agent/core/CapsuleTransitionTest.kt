package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Test

class CapsuleTransitionTest {
    @Test fun interruptedTripsUseOnlyTheRemainingDistance() {
        assertEquals(340L, CapsuleTransition.duration(0f, true, true))
        assertEquals(220L, CapsuleTransition.duration(1f, false, true))
        assertEquals(55L, CapsuleTransition.duration(.25f, false, true))
        assertEquals(255L, CapsuleTransition.duration(.25f, true, true))
    }
    @Test fun disabledMotionSettlesInEitherDirection() {
        for (open in listOf(true, false)) assertEquals(0L, CapsuleTransition.duration(.35f, open, false))
    }
    @Test fun anchorFollowsDockAndBottomClamping() {
        assertEquals(0f, CapsuleTransition.pivotX(244, CapsuleEdge.LEFT), 0f)
        assertEquals(244f, CapsuleTransition.pivotX(244, CapsuleEdge.RIGHT), 0f)
        assertEquals(144f, CapsuleTransition.pivotY(720, 600, 48), 0f)
    }
}
