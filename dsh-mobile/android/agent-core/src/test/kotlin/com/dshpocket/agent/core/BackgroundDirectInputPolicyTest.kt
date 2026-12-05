package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundDirectInputPolicyTest {

    private fun baseSnapshot() = BackgroundDirectInputPolicy.Snapshot(
        pageVerified = true,
        displayId = 7,
        displayWidth = 1080,
        displayHeight = 2340,
        selfPackage = "com.dshpocket",
        foregroundPackage = "com.android.settings",
        screenPackage = "com.android.settings",
    )

    @Test
    fun directGesturesRequireVerifiedMatchingOrdinaryPage() {
        val page = baseSnapshot()
        for (kind in listOf(BackgroundDirectInputPolicy.ActionKind.TAP, BackgroundDirectInputPolicy.ActionKind.SWIPE)) {
            assertTrue(BackgroundDirectInputPolicy.evaluate(page, kind).allowed)
            for (unknown in listOf(page.copy(pageVerified = false), page.copy(screenPackage = null),
                page.copy(foregroundPackage = null), page.copy(screenPackage = "org.example.other"))) {
                assertEquals("PAGE_UNVERIFIED", BackgroundDirectInputPolicy.evaluate(unknown, kind).code)
            }
            for (reason in listOf(null, "authentication input", "system settings")) {
                val sensitive = page.copy(screenSensitive = true, screenSensitiveReason = reason)
                assertEquals("SENSITIVE_SCREEN_BLOCKED", BackgroundDirectInputPolicy.evaluate(sensitive, kind).code)
            }
        }
    }

    @Test
    fun directTouchRequiresAPageWithoutPaymentControls() {
        val page = baseSnapshot().copy(hasPaymentTarget = true)
        for (kind in listOf(BackgroundDirectInputPolicy.ActionKind.TAP, BackgroundDirectInputPolicy.ActionKind.SWIPE)) {
            assertEquals("PAYMENT_HARD_DENIED", BackgroundDirectInputPolicy.evaluate(page, kind).code)
        }
        assertTrue(BackgroundDirectInputPolicy.evaluate(page, BackgroundDirectInputPolicy.ActionKind.KEY, "back").allowed)
    }

    @Test
    fun deniesMainDisplayAndInvalidIds() {
        val main = baseSnapshot().copy(displayId = 0)
        val d = BackgroundDirectInputPolicy.evaluate(main, BackgroundDirectInputPolicy.ActionKind.TAP)
        assertFalse(d.allowed)
        assertEquals("BACKGROUND_DISPLAY_UNAVAILABLE", d.code)

        val negative = baseSnapshot().copy(displayId = -1)
        assertFalse(BackgroundDirectInputPolicy.evaluate(negative, BackgroundDirectInputPolicy.ActionKind.KEY, "back").allowed)
    }

    @Test
    fun hardDeniesPaymentAndBankingPackagesOnAllActions() {
        for (pkg in listOf("com.eg.android.AlipayGphone", "com.icbc", "com.unionpay")) {
            val snap = baseSnapshot().copy(foregroundPackage = pkg, screenPackage = pkg)
            for (kind in BackgroundDirectInputPolicy.ActionKind.entries) {
                val verdict = BackgroundDirectInputPolicy.evaluate(snap, kind, if (kind == BackgroundDirectInputPolicy.ActionKind.KEY) "back" else null)
                assertFalse("Expected hard deny for $pkg / $kind", verdict.allowed)
                assertEquals("PAYMENT_HARD_DENIED", verdict.code)
            }
        }
    }

    @Test
    fun hardDeniesSelfPackage() {
        val snap = baseSnapshot().copy(foregroundPackage = "com.dshpocket")
        val verdict = BackgroundDirectInputPolicy.evaluate(snap, BackgroundDirectInputPolicy.ActionKind.TAP)
        assertFalse(verdict.allowed)
        assertEquals("SELF_UI_WRITE_DENIED", verdict.code)
    }

    @Test
    fun blocksTapAndSwipeOnPasswordFieldButAllowsBackEscape() {
        val snap = baseSnapshot().copy(hasPasswordField = true)
        val tap = BackgroundDirectInputPolicy.evaluate(snap, BackgroundDirectInputPolicy.ActionKind.TAP)
        assertFalse(tap.allowed)
        assertEquals("PASSWORD_FIELD_BLOCKED", tap.code)

        val swipe = BackgroundDirectInputPolicy.evaluate(snap, BackgroundDirectInputPolicy.ActionKind.SWIPE)
        assertFalse(swipe.allowed)
        assertEquals("PASSWORD_FIELD_BLOCKED", swipe.code)

        val back = BackgroundDirectInputPolicy.evaluate(snap, BackgroundDirectInputPolicy.ActionKind.KEY, "back")
        assertTrue(back.allowed)
    }

    @Test
    fun allowsOnlyBackKey() {
        val snap = baseSnapshot()
        assertTrue(BackgroundDirectInputPolicy.evaluate(snap, BackgroundDirectInputPolicy.ActionKind.KEY, "back").allowed)
        val home = BackgroundDirectInputPolicy.evaluate(snap, BackgroundDirectInputPolicy.ActionKind.KEY, "home")
        assertFalse(home.allowed)
        assertEquals("KEY_NOT_ALLOWED", home.code)
    }

    @Test
    fun mapsNormalizedCoordinatesSafely() {
        assertEquals(
            BackgroundDirectInputPolicy.PixelPoint(540, 1170),
            BackgroundDirectInputPolicy.mapNormalizedToPixel(0.5, 0.5, 1081, 2341),
        )
        assertEquals(
            BackgroundDirectInputPolicy.PixelPoint(0, 0),
            BackgroundDirectInputPolicy.mapNormalizedToPixel(0.0, 0.0, 1080, 2340),
        )
        assertEquals(
            BackgroundDirectInputPolicy.PixelPoint(1079, 2339),
            BackgroundDirectInputPolicy.mapNormalizedToPixel(1.0, 1.0, 1080, 2340),
        )
        assertNull(BackgroundDirectInputPolicy.mapNormalizedToPixel(-0.1, 0.5, 1080, 2340))
        assertNull(BackgroundDirectInputPolicy.mapNormalizedToPixel(1.1, 0.5, 1080, 2340))
        assertNull(BackgroundDirectInputPolicy.mapNormalizedToPixel(Double.NaN, 0.5, 1080, 2340))
    }
}
