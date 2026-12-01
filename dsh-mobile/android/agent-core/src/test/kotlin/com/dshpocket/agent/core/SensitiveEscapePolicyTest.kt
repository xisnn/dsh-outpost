package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SensitiveEscapePolicyTest {
    @Test
    fun backAndHomeMayLeaveASensitivePageButRecentsMayNot() {
        assertTrue(SensitiveEscapePolicy.allowsEscape("phone_key", mapOf("key" to "back")))
        assertTrue(SensitiveEscapePolicy.allowsEscape("phone_key", mapOf("key" to "HOME")))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_key", mapOf("key" to "recents")))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_key", mapOf("key" to "power")))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_key", emptyMap()))
    }

    @Test
    fun openingASafeDifferentAppIsAnEscape() {
        assertTrue(SensitiveEscapePolicy.allowsEscape("phone_open", mapOf("package" to "tv.danmaku.bili")))
        assertTrue(SensitiveEscapePolicy.allowsEscape("app_shortcut_open", mapOf("package" to "com.example.reader")))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_open",
            mapOf("package" to "com.android.settings"), targetSensitivePackage = true))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_open",
            mapOf("package" to "com.eg.android.AlipayGphone"), targetPaymentRestricted = true))
        assertFalse(SensitiveEscapePolicy.allowsEscape("app_shortcut_open",
            mapOf("package" to "cmb.pb"), targetPaymentRestricted = true))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_open", mapOf("package" to "  ")))
        assertFalse(SensitiveEscapePolicy.allowsEscape("phone_open", emptyMap()))
    }

    @Test
    fun readsAndInPageActionsAreNeverEscapes() {
        for (tool in listOf("phone_screen", "phone_screenshot", "phone_tap", "phone_tap_xy",
            "phone_type", "phone_scroll", "phone_gesture")) {
            assertFalse(tool, SensitiveEscapePolicy.allowsEscape(tool, mapOf("package" to "tv.danmaku.bili")))
        }
    }

    @Test
    fun sensitiveDenialCarriesRecoveryGuidance() {
        val denial = SensitiveEscapePolicy.sensitiveDenial("password field", "screen content is not sent to the model")
        assertTrue(denial.startsWith("SENSITIVE_SCREEN: password field"))
        assertTrue(denial.contains("phone_open"))
        assertTrue(denial.contains("phone_key(back/home)"))
        assertEquals(SensitiveEscapePolicy.RECOVERY_HINT, SensitiveEscapePolicy.RECOVERY_HINT)
    }
}
