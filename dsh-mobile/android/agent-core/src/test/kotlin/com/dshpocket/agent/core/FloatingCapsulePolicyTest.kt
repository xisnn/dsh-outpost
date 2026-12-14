package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class FloatingCapsulePolicyTest {
    private val ready = FloatingCapsuleState(true, "org.example.reader", "com.dshpocket")

    @Test fun visibilityRequiresOptInUnlockedExternalWindow() {
        assertTrue(FloatingCapsulePolicy.visible(ready))
        for (state in listOf(ready.copy(enabled = false), ready.copy(locked = true),
            ready.copy(foregroundPackage = ready.ownPackage), ready.copy(foregroundPackage = null))) {
            assertFalse(FloatingCapsulePolicy.visible(state))
        }
    }

    @Test fun dockAndSignalPriority() {
        assertEquals(CapsuleEdge.LEFT, FloatingCapsulePolicy.dock(149f, 300))
        assertEquals(CapsuleEdge.RIGHT, FloatingCapsulePolicy.dock(150f, 300))
        assertEquals(CapsuleSignal.IDLE, FloatingCapsulePolicy.signal(ready))
        assertEquals(CapsuleSignal.RUNNING, FloatingCapsulePolicy.signal(ready.copy(running = true)))
        assertEquals(CapsuleSignal.ATTENTION, FloatingCapsulePolicy.signal(ready.copy(running = true, approvalPending = true)))
        assertEquals(CapsuleSignal.ATTENTION, FloatingCapsulePolicy.signal(ready.copy(takeoverPending = true)))
    }

    @Test fun doubleTapWindowRejectsBounceAndExpires() {
        assertEquals(CapsuleTap.WAIT, FloatingCapsulePolicy.tap(null, 1_000))
        assertEquals(CapsuleTap.IGNORE, FloatingCapsulePolicy.tap(1_000, 1_064))
        assertEquals(CapsuleTap.CAPTURE, FloatingCapsulePolicy.tap(1_000, 1_065))
        assertEquals(CapsuleTap.CAPTURE, FloatingCapsulePolicy.tap(1_000, 1_300))
        assertEquals(CapsuleTap.EXPAND, FloatingCapsulePolicy.tap(1_000, 1_301))
        assertEquals(CapsuleTap.EXPAND, FloatingCapsulePolicy.tap(1_000, 999))
    }

    @Test fun oldAndroidReportsThePlatformLimitBeforeWindowVerification() {
        for (sdk in listOf(31, 33)) {
            for (verified in listOf(true, false)) {
                assertEquals(FloatingCapsulePolicy.CaptureBlock.WINDOW_CAPTURE_UNSUPPORTED,
                    FloatingCapsulePolicy.captureBlock(ready, true, false, verified, sdk))
            }
            assertEquals(FloatingCapsulePolicy.CaptureBlock.APP_ACCESS,
                FloatingCapsulePolicy.captureBlock(ready, false, false, true, sdk))
        }
    }

    @Test fun captureRejectsEachIndependentBoundary() {
        fun block(state: FloatingCapsuleState = ready, allowed: Boolean = true, sensitive: Boolean = false, verified: Boolean = true) =
            FloatingCapsulePolicy.captureBlock(state, allowed, sensitive, verified, 34)
        assertNull(block())
        assertEquals(FloatingCapsulePolicy.CaptureBlock.UNAVAILABLE, block(ready.copy(locked = true)))
        assertEquals(FloatingCapsulePolicy.CaptureBlock.PAYMENT, block(ready.copy(foregroundPackage = "com.eg.android.AlipayGphone")))
        assertEquals(FloatingCapsulePolicy.CaptureBlock.APP_ACCESS, block(allowed = false))
        assertEquals(FloatingCapsulePolicy.CaptureBlock.SENSITIVE, block(sensitive = true))
        assertEquals(FloatingCapsulePolicy.CaptureBlock.UNVERIFIED, block(verified = false))
    }
}
