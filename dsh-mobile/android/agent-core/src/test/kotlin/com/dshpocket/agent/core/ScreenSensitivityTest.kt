package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenSensitivityTest {
    private fun node(text: String = "", description: String = "", hint: String = "", editable: Boolean = false,
                     clickable: Boolean = false, password: Boolean = false, resourceId: String = "") =
        ScreenSensitivity.Node(text = text, description = description, hintText = hint,
            editable = editable, clickable = clickable, isPassword = password, resourceId = resourceId)

    @Test
    fun ordinaryFeedTitlesWithSensitiveWordsAreMaskedNotLocked() {
        val nodes = listOf(
            node(text = "【流量密码】2026 最新运营教程", clickable = true),
            node(text = "推荐视频"),
            node(text = "账户余额一览", description = "余额查询入口"),
        )
        val verdict = ScreenSensitivity.classify("tv.danmaku.bili", "com.dshpocket", false, nodes)
        assertNull(verdict.sensitiveReason)
        assertEquals(setOf(0, 2), verdict.maskedIndexes)
        assertEquals(ScreenSensitivity.MASK, ScreenSensitivity.mask(nodes[0].text))
        assertEquals("推荐视频", ScreenSensitivity.mask(nodes[1].text))
    }

    @Test fun sensitiveHintProtectsTheSiblingValue() {
        val field = node(text = "123456", hint = "验证码")
        assertEquals(setOf(0), ScreenSensitivity.classify("com.example", null, false, listOf(field)).maskedIndexes)
        assertEquals(ScreenSensitivity.MASK, ScreenSensitivity.maskedField(field.text))
        assertEquals("", ScreenSensitivity.maskedField(""))
    }

    @Test
    fun passwordFieldStillLocksTheWholeScreen() {
        val verdict = ScreenSensitivity.classify(
            "com.example.app", "com.dshpocket", false,
            listOf(node(text = "登录"), node(password = true)),
        )
        assertEquals("password field", verdict.sensitiveReason)
        assertTrue(verdict.maskedIndexes.isEmpty())
    }

    @Test
    fun ownPackageUnknownPackageAndSecuritySettingsStayLocked() {
        assertEquals("DSH Outpost itself",
            ScreenSensitivity.classify("com.dshpocket", "com.dshpocket", false, emptyList()).sensitiveReason)
        assertEquals("unknown foreground package",
            ScreenSensitivity.classify(null, "com.dshpocket", false, emptyList()).sensitiveReason)
        assertEquals("system or security settings",
            ScreenSensitivity.classify("com.android.settings", "com.dshpocket", true, emptyList()).sensitiveReason)
    }

    @Test
    fun editableAuthenticationInputsLockTheScreen() {
        for (field in listOf(
            node(hint = "请输入验证码", editable = true),
            node(hint = "银行卡号", editable = true),
            node(description = "安全码", editable = true),
            node(resourceId = "et_password", editable = true),
            node(hint = "Verification code", editable = true),
        )) {
            assertEquals(field.toString(), "authentication input",
                ScreenSensitivity.classify("com.example.app", "com.dshpocket", false, listOf(field)).sensitiveReason)
        }
    }

    @Test
    fun explicitPaymentConfirmationLocksTheScreen() {
        val confirm = node(text = "确认支付", clickable = true)
        assertEquals("payment confirmation",
            ScreenSensitivity.classify("com.example.store", "com.dshpocket", false, listOf(confirm)).sensitiveReason)
        val genericPay = node(text = "支付", clickable = true)
        val amount = node(text = "应付金额 ¥68.00")
        assertEquals("payment confirmation",
            ScreenSensitivity.classify("com.example.store", "com.dshpocket", false, listOf(genericPay, amount)).sensitiveReason)
        assertEquals("payment confirmation",
            ScreenSensitivity.classify("com.example.store", "com.dshpocket", false,
                listOf(node(text = "Pay now", clickable = true))).sensitiveReason)
    }

    @Test
    fun paymentWordingWithoutConfirmationOrAmountOnlyMasksTheNode() {
        val nodes = listOf(
            node(text = "支付教程：如何绑定银行卡", clickable = true),
            node(text = "付款方式说明"),
        )
        val verdict = ScreenSensitivity.classify("com.example.store", "com.dshpocket", false, nodes)
        assertNull(verdict.sensitiveReason)
        assertEquals(setOf(0, 1), verdict.maskedIndexes)
    }

    @Test
    fun latinTokenBoundariesStillAvoidSubstringFalsePositives() {
        val verdict = ScreenSensitivity.classify("com.example.app", "com.dshpocket", false,
            listOf(node(text = "shipping spin display"), node(text = "Spin the wheel")))
        assertNull(verdict.sensitiveReason)
        assertTrue(verdict.maskedIndexes.isEmpty())
        val real = ScreenSensitivity.classify("com.example.app", "com.dshpocket", false,
            listOf(node(text = "Enter your PIN")))
        assertEquals(setOf(0), real.maskedIndexes)
    }

    @Test
    fun maskingReplacesOnlyTheMatchedNodeText() {
        assertEquals(ScreenSensitivity.MASK, ScreenSensitivity.mask("余额：100 元"))
        assertEquals(ScreenSensitivity.MASK, ScreenSensitivity.mask("payment history"))
        assertEquals("普通标题", ScreenSensitivity.mask("普通标题"))
        assertEquals("", ScreenSensitivity.mask(""))
    }
}
