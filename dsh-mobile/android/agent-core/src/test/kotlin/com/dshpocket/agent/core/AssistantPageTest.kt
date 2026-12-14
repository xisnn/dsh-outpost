package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class AssistantPageTest {
    private val reader = "org.example.reader"
    private fun allows(pkg: String? = reader, blocked: Set<String> = emptySet(), sensitive: Boolean = false,
        finance: Boolean = false, locked: Boolean = false) = AssistantPage.allowsPackage(pkg, "org.example.assistant", blocked, sensitive, finance, locked)

    @Test fun packageAndDeviceBoundariesApplyBeforeExtraction() {
        assertTrue(allows())
        assertFalse(allows(null))
        assertFalse(allows("org.example.assistant"))
        assertFalse(allows("com.icbc"))
        assertFalse(allows(blocked = setOf(reader)))
        assertFalse(allows(sensitive = true))
        assertFalse(allows(finance = true))
        assertFalse(allows(locked = true))
    }

    @Test fun secureWindowAndPasswordFieldsHardDenyEvenWhenAndroidOmitsTextAndInputType() {
        fun isPrivate(blocked: Boolean = false, cls: String = "android.widget.TextView", type: Int = 0,
            tag: String? = null, hints: List<String> = emptyList()) = AssistantPage.privateField(blocked, cls, type, tag, hints)
        assertFalse(isPrivate())
        assertTrue(isPrivate(blocked = true))
        assertTrue(isPrivate(cls = "android.widget.EditText"))
        assertTrue(isPrivate(type = 129))
        assertTrue(isPrivate(type = 18))
        assertTrue(isPrivate(tag = "input"))
        assertTrue(isPrivate(hints = listOf("password")))
        assertTrue(isPrivate(hints = listOf("oneTimeCode")))
    }

    @Test fun summaryOmitsCredentialsAndDeduplicatesPublicLabels() {
        val nodes = listOf("Garden journal", "Garden journal", "Token: private-fixture", "验证码 654321", "Winter birds").map { ScreenSensitivity.Node(text = it) }
        assertEquals("Garden journal\nWinter birds", AssistantPage.summary(reader, nodes))
        assertNull(AssistantPage.summary(reader, listOf(ScreenSensitivity.Node(text = "确定"), ScreenSensitivity.Node(isPassword = true))))
        assertNull(AssistantPage.summary(reader, listOf(ScreenSensitivity.Node(text = "立即支付", clickable = true))))
    }
}
