package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class AppAccessPolicyTest {
    @Test fun validatesNormalizesAndDeduplicates() {
        assertNull(AppAccessPolicy.normalize("com.bad;am start"))
        assertEquals(setOf("com.example.app"), AppAccessPolicy.normalizeBlocked(listOf(" com.example.app ", "com.example.app", "bad")))
    }
    @Test fun blocksReadAndTargetButKeepsEscapeRoutes() {
        val blocked = setOf("com.example.bank")
        assertTrue(AppAccessPolicy.awaitingDeparture("com.example.bank", "com.example.bank", "com.example.safe"))
        assertFalse(AppAccessPolicy.awaitingDeparture("com.example.bank", "com.example.third", "com.example.safe"))
        assertFalse(AppAccessPolicy.awaitingDeparture("com.example.bank", "com.example.bank", "com.example.bank"))
        assertEquals("APP_BLOCKED", AppAccessPolicy.denial(null, "com.example.bank", "phone_screen", blocked))
        assertEquals("APP_BLOCKED", AppAccessPolicy.denial("com.example.bank", null, "phone_open", blocked))
        assertNull(AppAccessPolicy.denial(null, "com.example.bank", "phone_key", blocked, "back"))
        assertEquals("APP_BLOCKED", AppAccessPolicy.denial(null, "com.example.bank", "phone_key", blocked, "recents"))
        assertNull(AppAccessPolicy.denial("com.example.safe", "com.example.bank", "phone_open", blocked))
        for (tool in listOf("phone_tap", "phone_tap_xy", "phone_type", "phone_scroll", "phone_gesture", "phone_screenshot", "phone_share_file", "app_shortcut_open")) {
            val ctx = ActionSafetyPolicy.ActionContext(tool, ToolRisk.PHONE, emptyMap(), screenPackage = "com.example.bank", blockedPackages = blocked)
            assertEquals(tool, "APP_BLOCKED", ActionSafetyPolicy.evaluate(ctx).code)
        }
        assertTrue(AppAccessPolicy.isRecommendedBlocked("com.eg.android.AlipayGphone"))
    }
    @Test fun blockedListNeverWeakensPaymentHardDenial() {
        val ctx = ActionSafetyPolicy.ActionContext("phone_open", ToolRisk.READ, mapOf("package" to "com.eg.android.AlipayGphone"))
        assertEquals("PAYMENT_HARD_DENIED", ActionSafetyPolicy.evaluate(ctx).code)
        assertEquals("PAYMENT_HARD_DENIED", ActionSafetyPolicy.evaluate(ctx.copy(blockedPackages = setOf("com.eg.android.AlipayGphone"))).code)
        assertEquals("APP_BLOCKED", AppAccessPolicy.denial("com.eg.android.AlipayGphone", null, "phone_open", setOf("com.eg.android.AlipayGphone")))
    }
}
