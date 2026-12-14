package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class UnattendedSafetyPolicyTest {
    private fun action(name: String, risk: ToolRisk = ToolRisk.PHONE) = ActionSafetyPolicy.ActionContext(
        name, risk, unattended = true, approvalMode = ActionSafetyPolicy.ApprovalMode.FULL_ACCESS,
    )

    @Test fun ironRulesKeepTheirCodeInFullAccess() {
        val cases = listOf(
            action("phone_open").copy(targetPackage = "com.eg.android.AlipayGphone") to "PAYMENT_HARD_DENIED",
            action("phone_tap").copy(targetText = "Pay now") to "PAYMENT_HARD_DENIED",
            action("phone_type").copy(targetPassword = true) to "PASSWORD_FIELD_BLOCKED",
            action("phone_tap").copy(selfScreen = true) to "SELF_UI_WRITE_DENIED",
            action("phone_screen", ToolRisk.READ).copy(screenPackage = "example.blocked", blockedPackages = setOf("example.blocked")) to "APP_BLOCKED",
        )
        cases.forEach { (context, code) -> assertEquals(code, ActionSafetyPolicy.evaluate(context).code) }
    }

    @Test fun outwardApprovalAndHandoffRefuseImmediatelyInEveryMode() {
        for (mode in ActionSafetyPolicy.ApprovalMode.values()) {
            val actions = listOf(
                action("phone_tap").copy(targetText = "Send", targetResolved = true, targetClickable = true, screenVerified = true),
                action("phone_handoff", ToolRisk.READ), action("phone_share", ToolRisk.WRITE),
                action("phone_clipboard_write", ToolRisk.WRITE), action("phone_open_url", ToolRisk.WRITE),
                action("schedule_task", ToolRisk.WRITE), action("phone_gesture"),
                action("phone_key").copy(arguments = mapOf("key" to "enter")),
            )
            for (context in actions) {
                val verdict = ActionSafetyPolicy.evaluate(context.copy(approvalMode = mode))
                assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, verdict.tier)
                assertEquals(ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE, verdict.code)
            }
        }
    }

    @Test fun executorDoesNotAskOrCallToolWhenUnattendedGuardDeniesIt() {
        val tool = object : AgentTool {
            override val risk = ToolRisk.WRITE
            override val spec = ToolSpec("phone_share", "Share", emptyMap())
            override fun execute(call: ToolCall): ToolOutput = error("must not execute")
        }
        val executor = ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate { error("must not ask") },
            safetyPolicy = { target, _ -> ActionSafetyPolicy.evaluate(action(target.spec.name, target.risk)) })
        val result = executor.execute("run", ToolCall("call", "phone_share", emptyMap()))
        assertEquals(ToolStatus.DENIED, result.status)
        assertTrue(result.content.startsWith(ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE))
    }

    @Test fun readAndLocalWorkspaceToolsStayAvailable() {
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(action("workspace_read", ToolRisk.READ)).tier)
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(action("workspace_write", ToolRisk.WRITE)).tier)
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(action("phone_do_steps")).tier)
    }

    @Test fun strictModeAsksBeforeChangingAPlan() {
        val strict = action("schedule_task", ToolRisk.WRITE).copy(
            unattended = false, approvalMode = ActionSafetyPolicy.ApprovalMode.STRICT,
        )
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS,
            ActionSafetyPolicy.evaluate(strict.copy(arguments = mapOf("op" to "list"))).tier)
        for (op in listOf("create", "pause", "resume", "delete")) {
            assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL,
                ActionSafetyPolicy.evaluate(strict.copy(arguments = mapOf("op" to op))).tier)
        }
    }
}
