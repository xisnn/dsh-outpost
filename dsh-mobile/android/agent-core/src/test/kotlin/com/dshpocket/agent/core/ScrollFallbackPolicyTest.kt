package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class ScrollFallbackPolicyTest {
    @Test fun sensitiveScreensNeverFallback() {
        assertFalse(ScrollFallbackPolicy.shouldFallback("SCROLL_FAILED", true, false, false))
        assertFalse(ScrollFallbackPolicy.shouldFallback("SCROLL_FAILED", false, true, false))
        assertFalse(ScrollFallbackPolicy.shouldFallback("SCROLL_FAILED", false, false, true))
        assertFalse(ScrollFallbackPolicy.shouldFallback("OK", false, false, false))
        assertTrue(ScrollFallbackPolicy.shouldFallback("SCROLL_FAILED", false, false, false))
    }
    @Test fun semanticScrollFallsBackOnlyWhenTheScreenDidNotChange() {
        assertTrue(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll("before", "before", false, false, false))
        assertTrue(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll("before", null, false, false, false))
        assertFalse(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll("before", "after", false, false, false))
        assertFalse(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll(null, "after", false, false, false))
    }
    @Test fun semanticScrollFallbackFailsClosedOnSensitiveScreens() {
        for (after in listOf("before", null)) {
            assertFalse(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll("before", after, true, false, false))
            assertFalse(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll("before", after, false, true, false))
            assertFalse(ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll("before", after, false, false, true))
        }
    }
    @Test fun swipeStaysInSafeAreaAndReversesDirection() {
        val down = ScrollFallbackPolicy.swipe("down", 1000, 2000, ScrollFallbackPolicy.Insets(0, 100, 0, 200))!!
        val up = ScrollFallbackPolicy.swipe("up", 1000, 2000)!!
        val left = ScrollFallbackPolicy.swipe("left", 500, 400)!!
        assertTrue(left.fromX < left.toX && left.fromY == left.toY)
        assertNull(ScrollFallbackPolicy.swipe("bad", 500, 400))
        assertEquals(500f, down.fromX)
        assertTrue(down.fromY >= 100 && down.toY <= 1800 && down.fromY > down.toY)
        assertTrue(up.fromY < up.toY)
        assertNull(ScrollFallbackPolicy.swipe("down", 0, 100))
    }
}
