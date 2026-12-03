package com.dshpocket.agent.core

import com.dshpocket.agent.core.ActionSafetyPolicy.ActionContext
import com.dshpocket.agent.core.ActionSafetyPolicy.ApprovalMode
import com.dshpocket.agent.core.ActionSafetyPolicy.Tier
import com.dshpocket.agent.core.ActionSafetyPolicy.evaluate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class FullAccessModeTest {
    private val base = ActionContext(
        toolName = "phone_tap",
        risk = ToolRisk.PHONE,
        arguments = mapOf("element" to "n3"),
        screenPackage = "com.example.social",
        targetText = "查看详情",
        targetResolved = true,
        targetClickable = true,
        approvalMode = ApprovalMode.FULL_ACCESS,
    )

    @Test
    fun fromWireRecognizesFullAccessAndStillFailsClosed() {
        assertEquals(ApprovalMode.FULL_ACCESS, ApprovalMode.fromWire("full_access"))
        assertEquals(ApprovalMode.FULL_ACCESS, ApprovalMode.fromWire("FULL_ACCESS"))
        assertEquals(ApprovalMode.BALANCED, ApprovalMode.fromWire("balanced"))
        assertEquals(ApprovalMode.STRICT, ApprovalMode.fromWire(null))
        assertEquals(ApprovalMode.STRICT, ApprovalMode.fromWire("unknown"))
    }

    @Test
    fun fullAccessRunsOrdinaryInteractionInputAndOutwardToolsAutonomously() {
        val cases = listOf(
            base,
            base.copy(toolName = "phone_tap_xy", arguments = mapOf("x" to 10, "y" to 20, "reason" to "canvas control")),
            base.copy(toolName = "phone_type", arguments = mapOf("element" to "n3", "text" to "你好世界"),
                targetEditable = true, targetClassName = "android.widget.EditText"),
            base.copy(toolName = "phone_gesture", arguments = mapOf("action" to "drag", "durationMs" to 300)),
            base.copy(toolName = "phone_open_url", risk = ToolRisk.PHONE, arguments = mapOf("url" to "https://example.com/article")),
            base.copy(toolName = "phone_share_file", risk = ToolRisk.WRITE, arguments = mapOf("targetPackage" to "com.tencent.mm")),
            base.copy(toolName = "workspace_export_public", risk = ToolRisk.WRITE),
            base.copy(toolName = "workspace_write", risk = ToolRisk.WRITE),
            base.copy(toolName = "phone_clipboard_write", risk = ToolRisk.WRITE),
            base.copy(toolName = "phone_remind", risk = ToolRisk.WRITE),
            base.copy(toolName = "memory_save", risk = ToolRisk.WRITE),
            base.copy(targetText = "发布", targetDescription = "发布动态"),
        )
        for (ctx in cases) {
            val verdict = evaluate(ctx)
            assertEquals(ctx.toString(), Tier.AUTONOMOUS, verdict.tier)
            assertEquals("FULL_ACCESS_AUTONOMOUS", verdict.code)
        }
    }

    @Test
    fun paymentIsHardDeniedInFullAccessAcrossEveryTool() {
        val cases = listOf(
            base.copy(screenPackage = "com.eg.android.AlipayGphone"),
            base.copy(targetText = "立即支付"),
            base.copy(toolName = "phone_open", arguments = mapOf("package" to "cmb.pb")),
            base.copy(toolName = "app_shortcut_open", arguments = mapOf("package" to "com.eg.android.AlipayGphone", "shortcutId" to "home")),
            base.copy(toolName = "phone_tap_xy", targetText = "去付款", arguments = mapOf("x" to 1, "y" to 2, "reason" to "去付款")),
            base.copy(toolName = "phone_gesture", arguments = mapOf("action" to "drag", "durationMs" to 300), targetText = "转账"),
            base.copy(toolName = "phone_type", arguments = mapOf("element" to "n3", "text" to "转账 100 元"), targetEditable = true),
            base.copy(toolName = "phone_open_url", arguments = mapOf("url" to "https://pay.example.com/checkout")),
            base.copy(toolName = "phone_share_file", risk = ToolRisk.WRITE, arguments = mapOf("targetPackage" to "com.unionpay")),
            base.copy(toolName = "phone_share_file", risk = ToolRisk.WRITE, arguments = mapOf("text" to "收款码 付款")),
        )
        for (mode in ApprovalMode.entries) {
            for (ctx in cases) {
                val verdict = evaluate(ctx.copy(approvalMode = mode))
                assertEquals(ctx.toString(), Tier.HARD_DENY, verdict.tier)
                assertEquals("PAYMENT_HARD_DENIED", verdict.code)
            }
        }
    }

    @Test
    fun passwordFieldsAreHardDeniedInEveryModeWithNoApprovalChannel() {
        for (mode in ApprovalMode.entries) {
            for (tool in listOf("phone_tap", "phone_tap_xy", "phone_type", "phone_gesture")) {
                val verdict = evaluate(base.copy(toolName = tool, targetPassword = true, approvalMode = mode))
                assertEquals(verdict.toString(), Tier.HARD_DENY, verdict.tier)
                assertEquals("PASSWORD_FIELD_BLOCKED", verdict.code)
            }
        }
    }

    @Test
    fun typingOnRedactedPasswordScreenIsDeniedBeforeApproval() {
        for (mode in ApprovalMode.entries) {
            val input = ActionContext(
                toolName = "phone_type", risk = ToolRisk.PHONE, approvalMode = mode,
                arguments = mapOf("text" to "fixture"), screenSensitive = true,
                screenSensitiveReason = "password field",
            )
            val verdict = evaluate(input)
            assertEquals(Tier.HARD_DENY, verdict.tier)
            assertEquals("PASSWORD_FIELD_BLOCKED", verdict.code)
            val back = input.copy(toolName = "phone_key", arguments = mapOf("key" to "back"))
            assertEquals(Tier.AUTONOMOUS, evaluate(back).tier)
        }
    }

    @Test
    fun writesAgainstRureaOwnUiAreHardDeniedInEveryMode() {
        for (mode in ApprovalMode.entries) {
            for (tool in listOf("phone_tap", "phone_tap_xy", "phone_type", "phone_gesture")) {
                val verdict = evaluate(base.copy(toolName = tool, selfScreen = true, approvalMode = mode,
                    targetText = "完全访问"))
                assertEquals(verdict.toString(), Tier.HARD_DENY, verdict.tier)
                assertEquals("SELF_UI_WRITE_DENIED", verdict.code)
            }
        }
    }

    @Test
    fun fullAccessStillFailsClosedOnSensitiveScreensAndExplicitApprovalRequests() {
        val cases = listOf(
            base.copy(screenSensitive = true),
            base.copy(screenSensitiveReason = "password field"),
            base.copy(sensitiveScreenPackage = true),
            base.copy(arguments = mapOf("element" to "n3", "requireApproval" to true)),
        )
        for (ctx in cases) {
            assertNotEquals(ctx.toString(), Tier.AUTONOMOUS, evaluate(ctx).tier)
        }
        assertEquals(Tier.REQUIRE_APPROVAL,
            evaluate(base.copy(toolName = "phone_open", arguments = mapOf("package" to "com.android.settings"),
                sensitivePackage = true)).tier)
    }

    @Test
    fun balancedLetsOrdinaryBrowsingTapsRunWithoutWhitelistLabels() {
        val verified = base.copy(approvalMode = ApprovalMode.BALANCED, screenVerified = true)
        for (label in listOf("2026 年度总结视频", "某用户的动态详情", "商品详情", "第 3 集")) {
            val verdict = evaluate(verified.copy(targetText = label))
            assertEquals(label, Tier.AUTONOMOUS, verdict.tier)
            assertEquals("BALANCED_BROWSE_TAP_AUTONOMOUS", verdict.code)
        }
        for (label in listOf("发送", "删除", "确认", "继续", "登录", "授权")) {
            assertEquals(label, Tier.REQUIRE_APPROVAL, evaluate(verified.copy(targetText = label)).tier)
        }
        assertEquals(Tier.REQUIRE_APPROVAL, evaluate(verified.copy(targetText = "详情", targetEditable = true)).tier)
        assertEquals(Tier.REQUIRE_APPROVAL, evaluate(verified.copy(targetText = "详情", targetCheckable = true)).tier)
        assertEquals(Tier.REQUIRE_APPROVAL, evaluate(verified.copy(targetText = "第 3 集", screenVerified = false)).tier)
        assertEquals(Tier.REQUIRE_APPROVAL,
            evaluate(verified.copy(approvalMode = ApprovalMode.STRICT, targetText = "某用户的动态详情")).tier)
    }
}
