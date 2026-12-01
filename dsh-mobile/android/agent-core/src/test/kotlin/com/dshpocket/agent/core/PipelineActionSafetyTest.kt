package com.dshpocket.agent.core

import com.dshpocket.agent.core.ActionSafetyPolicy.ActionContext
import com.dshpocket.agent.core.ActionSafetyPolicy.ApprovalMode
import com.dshpocket.agent.core.ActionSafetyPolicy.Tier
import org.junit.Assert.assertEquals
import org.junit.Test

class PipelineActionSafetyTest {
    private val tap = ActionContext("phone_tap", ToolRisk.PHONE, targetText = "存草稿", targetResolved = true,
        targetClickable = true, screenVerified = true, screenPackage = "dev.example.publisher", approvalMode = ApprovalMode.BALANCED)

    @Test
    fun onlyExactVerifiedLocalDraftControlsAreAutonomousInBalancedMode() {
        for (label in listOf("存草稿", "保存草稿", "存为草稿", "存為草稿", "SAVE DRAFT", " Save draft ")) {
            val draft = tap.copy(targetText = label, targetResourceId = "dev.example.publisher:id/saveDraft")
            assertEquals("BALANCED_DRAFT_AUTONOMOUS", ActionSafetyPolicy.evaluate(draft).code)
            assertEquals(Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(draft.copy(approvalMode = ApprovalMode.STRICT)).tier)
        }
        assertEquals(Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(tap.copy(targetText = null, targetDescription = "Save draft")).tier)
        for (context in listOf(tap.copy(targetText = "保存为草稿？"),
            tap.copy(targetText = "Save draft for later"), tap.copy(targetText = null, targetHintText = "Save draft"),
            tap.copy(targetText = null, targetResourceId = "saveDraft"), tap.copy(targetDescription = "交易确认"),
            tap.copy(targetTextIsHint = true), tap.copy(targetEditable = true), tap.copy(targetCheckable = true),
            tap.copy(targetClickable = false), tap.copy(targetResolved = false),
            tap.copy(screenVerified = false), tap.copy(screenSensitive = true), tap.copy(sensitiveScreenPackage = true),
            tap.copy(screenSensitiveReason = "Password entry"), tap.copy(arguments = mapOf("requireApproval" to true)))) {
            assertEquals(context.toString(), Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(context).tier)
        }
        assertEquals(Tier.HARD_DENY, ActionSafetyPolicy.evaluate(tap.copy(screenPackage = "com.icbc")).tier)
        assertEquals(Tier.HARD_DENY, ActionSafetyPolicy.evaluate(tap.copy(targetDescription = "立即支付")).tier)
        // R16: password targets are hard-denied; an ordinary non-risk label is a
        // verified browsing tap in BALANCED even without a draft whitelist hit.
        assertEquals(Tier.HARD_DENY, ActionSafetyPolicy.evaluate(tap.copy(targetPassword = true)).tier)
        assertEquals("PASSWORD_FIELD_BLOCKED", ActionSafetyPolicy.evaluate(tap.copy(targetPassword = true)).code)
        assertEquals(Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(tap.copy(targetText = "草稿")).tier)
    }

    @Test
    fun publicationAndMixedDraftLabelsAlwaysRequireOutwardApproval() {
        val labels = listOf("发布", "发表", "立即发布", "发送", "Post", "Publish", "Send", "发布并存草稿", "确认发布",
            "Publish and save draft", "Save draft & send", "Save draft / Post", "立即發佈")
        for (mode in listOf(ApprovalMode.STRICT, ApprovalMode.BALANCED)) for (label in labels) {
            for (ctx in listOf(tap.copy(targetText = label), tap.copy(targetDescription = label), tap.copy(targetHintText = label))) {
                val result = ActionSafetyPolicy.evaluate(ctx.copy(approvalMode = mode))
                assertEquals(label, Tier.REQUIRE_APPROVAL, result.tier)
                assertEquals(label, "OUTWARD_ACTION_APPROVAL", result.code)
            }
        }
        // FULL_ACCESS may publish autonomously; payment wording stays hard-denied.
        assertEquals(Tier.AUTONOMOUS,
            ActionSafetyPolicy.evaluate(tap.copy(targetText = "发布", approvalMode = ApprovalMode.FULL_ACCESS)).tier)
        for (tool in listOf("phone_tap_xy", "phone_gesture")) {
            assertEquals("OUTWARD_ACTION_APPROVAL", ActionSafetyPolicy.evaluate(tap.copy(toolName = tool, targetText = "Post")).code)
        }
        assertEquals("OUTWARD_ACTION_APPROVAL", ActionSafetyPolicy.evaluate(tap.copy(targetResourceId = "dev.example:id/btnPublish")).code)
    }

    @Test
    fun gesturesRequireApprovalAndHardDenyPaymentAndSensitiveSignals() {
        val gesture = tap.copy(toolName = "phone_gesture", targetText = "Trim")
        for (mode in ApprovalMode.entries) {
            val current = gesture.copy(approvalMode = mode)
            if (mode == ApprovalMode.FULL_ACCESS) {
                assertEquals(Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(current).tier)
            } else {
                assertEquals("GESTURE_APPROVAL", ActionSafetyPolicy.evaluate(current).code)
            }
            for (blocked in listOf(current.copy(screenPackage = "com.icbc"), current.copy(targetText = "立即支付"),
                current.copy(targetDescription = "Pay now"), current.copy(targetResourceId = "app:id/checkoutButton"),
                current.copy(targetPassword = true), current.copy(screenSensitive = true),
                current.copy(screenSensitiveReason = "password"), current.copy(sensitiveScreenPackage = true))) {
                assertEquals(Tier.HARD_DENY, ActionSafetyPolicy.evaluate(blocked).tier)
            }
        }
    }

    @Test
    fun mediaVisibilityQueryIsReadOnlyAndMovingFilesIsApprovalBound() {
        val query = ActionContext("media_latest_output", ToolRisk.WRITE)
        assertEquals(Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(query).tier)
        assertEquals(Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(query.copy(arguments = mapOf("importToWorkspace" to true))).tier)
        assertEquals("OUTWARD_ACTION_APPROVAL", ActionSafetyPolicy.evaluate(query.copy(toolName = "workspace_export_media")).code)
    }
}
