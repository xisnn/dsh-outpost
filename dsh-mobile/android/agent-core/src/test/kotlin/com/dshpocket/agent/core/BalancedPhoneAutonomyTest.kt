package com.dshpocket.agent.core

import com.dshpocket.agent.core.ActionSafetyPolicy.ActionContext
import com.dshpocket.agent.core.ActionSafetyPolicy.ApprovalMode
import com.dshpocket.agent.core.ActionSafetyPolicy.Tier
import com.dshpocket.agent.core.ActionSafetyPolicy.evaluate
import org.junit.Assert.assertEquals
import org.junit.Test

class BalancedPhoneAutonomyTest {
    private val tap = ActionContext(
        toolName = "phone_tap",
        risk = ToolRisk.PHONE,
        arguments = mapOf("element" to "n7"),
        screenPackage = "com.example.store",
        targetResolved = true,
        targetClickable = true,
        approvalMode = ApprovalMode.BALANCED,
    )
    private val search = tap.copy(
        toolName = "phone_type",
        arguments = mapOf("element" to "n3", "text" to "轻便雨伞"),
        targetClassName = "android.widget.EditText",
        targetHintText = "搜索商品",
        targetResourceId = "et_search",
        targetEditable = true,
    )

    @Test
    fun `strict still confirms each tap and each input including search`() {
        for (label in listOf("跳过广告", "首页", "搜索")) {
            val verdict = evaluate(tap.copy(approvalMode = ApprovalMode.STRICT, targetText = label))
            assertEquals(label, Tier.REQUIRE_APPROVAL, verdict.tier)
            assertEquals("TAP_APPROVAL", verdict.code)
        }
        assertEquals("TAP_XY_APPROVAL", evaluate(tap.copy(approvalMode = ApprovalMode.STRICT, toolName = "phone_tap_xy")).code)
        assertEquals("TYPE_APPROVAL", evaluate(search.copy(approvalMode = ApprovalMode.STRICT)).code)
    }

    @Test
    fun `balanced taps safe labels including nonclickable titles and search metadata`() {
        for (label in listOf("跳过广告", "首页", "搜索", "推荐", "返回", "展开", "关闭", "Recall details", "Browse Bookmarked Articles", "Browse Posters")) {
            val verdict = evaluate(tap.copy(targetText = label))
            assertEquals(label, Tier.AUTONOMOUS, verdict.tier)
            assertEquals("BALANCED_BROWSE_TAP_AUTONOMOUS", verdict.code)
        }
        assertEquals(Tier.AUTONOMOUS, evaluate(tap.copy(targetText = "轻便雨伞", targetClickable = false, targetBrowsingContent = true)).tier)
        assertEquals(Tier.AUTONOMOUS, evaluate(tap.copy(targetResourceId = "searchIcon")).tier)
        assertEquals(Tier.AUTONOMOUS, evaluate(search.copy(toolName = "phone_tap")).tier)
    }

    @Test
    fun `outward high risk and state changing controls require approval`() {
        val labels = listOf(
            "发送", "发布", "评论", "分享", "删除", "确认", "确定", "关注", "登录", "授权", "加入购物车",
            "预约", "开通", "允许", "领券", "注销", "清空", "点赞", "Confirm", "Always allow", "Add to cart",
            "Call", "Sign-in", "Follow", "Apply", "Report", "Remove", "Unsubscribe", "Repost", "OK", "Continue",
        )
        for (label in labels) {
            assertEquals(label, Tier.REQUIRE_APPROVAL, evaluate(tap.copy(targetText = label)).tier)
        }
        assertEquals("OUTWARD_ACTION_APPROVAL", evaluate(tap.copy(targetResourceId = "btnSendMessage")).code)
        assertEquals(Tier.REQUIRE_APPROVAL, evaluate(tap.copy(targetText = "Next", targetDescription = "grant permission")).tier)
    }

    @Test
    fun `balanced tap fails closed on unknown and sensitive targets`() {
        val home = tap.copy(targetText = "首页")
        val cases = listOf(
            tap.copy(targetClassName = "android.widget.Button"),
            home.copy(targetResolved = false),
            home.copy(targetEditable = true),
            home.copy(screenSensitive = true),
            home.copy(screenSensitiveReason = ""),
            home.copy(screenPackage = "com.android.settings", sensitiveScreenPackage = true),
        )
        for (ctx in cases) assertEquals(ctx.toString(), Tier.REQUIRE_APPROVAL, evaluate(ctx).tier)
        assertEquals("TAP_XY_APPROVAL", evaluate(home.copy(toolName = "phone_tap_xy", targetText = "分享")).code)
        // R16 iron rule: password targets are hard-denied with no approval channel.
        assertEquals("PASSWORD_FIELD_BLOCKED", evaluate(home.copy(targetPassword = true)).code)
        assertEquals(Tier.HARD_DENY, evaluate(home.copy(targetPassword = true)).tier)
    }

    @Test
    fun `balanced short queries use clearly marked editable search boxes`() {
        val cases = listOf(
            search,
            search.copy(targetHintText = null, targetResourceId = "search_src_text"),
            search.copy(targetHintText = null, targetResourceId = "search_bar"),
            search.copy(targetHintText = null, targetResourceId = null, targetClassName = "android.widget.SearchView"),
            search.copy(targetHintText = null, targetResourceId = null, targetDescription = "Query"),
            search.copy(targetHintText = null, targetResourceId = null, targetText = "找商品", targetTextIsHint = true),
            search.copy(arguments = mapOf("element" to "n3", "text" to "a".repeat(120))),
        )
        for (ctx in cases) {
            assertEquals(ctx.toString(), Tier.AUTONOMOUS, evaluate(ctx).tier)
            assertEquals("BALANCED_SEARCH_TYPE_AUTONOMOUS", evaluate(ctx).code)
        }
    }

    @Test
    fun `unknown conflicting sensitive and unbounded input requires approval`() {
        val cases = listOf(
            search.copy(targetHintText = "聊天", targetResourceId = "chat_input"),
            search.copy(targetDescription = "输入评论"),
            search.copy(targetHintText = "搜索手机号"),
            search.copy(targetHintText = "Email address"),
            search.copy(targetResourceId = "contactFormSearch"),
            search.copy(targetEditable = false),
            search.copy(targetHintText = null, targetResourceId = null),
            search.copy(targetHintText = "Research notes", targetResourceId = null),
            search.copy(targetText = "Search for hotels", targetHintText = null, targetResourceId = "note_editor"),
            search.copy(arguments = search.arguments + ("requireApproval" to true)),
            search.copy(targetResolved = false, arguments = mapOf("text" to "雨伞")),
            search.copy(screenSensitive = true),
            search.copy(screenSensitiveReason = "sensitive screen"),
            search.copy(sensitiveScreenPackage = true),
        ) + listOf("", "  ", "a\nb", "a\rb", "a b", "x".repeat(121)).map {
            search.copy(arguments = mapOf("element" to "n3", "text" to it))
        }
        for (ctx in cases) {
            val verdict = evaluate(ctx)
            assertEquals(ctx.toString(), Tier.REQUIRE_APPROVAL, verdict.tier)
            assertEquals("TYPE_APPROVAL", verdict.code)
        }
        assertEquals("PASSWORD_FIELD_BLOCKED", evaluate(search.copy(targetPassword = true)).code)
    }

    @Test
    fun `executor passes the decision that authorized the exact call to the tool`() {
        val tool = object : AgentTool {
            override val spec = ToolSpec("phone_type", "test", emptyMap())
            override val risk = ToolRisk.PHONE
            override fun execute(call: ToolCall): ToolOutput = error("missing safety verdict")
            override fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict) =
                ToolOutput(ToolStatus.OK, verdict.tier.name)
        }
        var approvals = 0
        val executor = ActionExecutor(
            registry = ToolRegistry(listOf(tool)),
            approvals = ApprovalGate { approvals++; ApprovalDecision.ALLOW_ONCE },
            safetyPolicy = { _, call -> evaluate(search.copy(arguments = call.arguments)) },
        )
        val query = ToolCall("query", "phone_type", search.arguments)
        assertEquals(Tier.AUTONOMOUS.name, executor.execute("run", query).content)
        assertEquals(0, approvals)
        val form = ToolCall("form", "phone_type", search.arguments + ("text" to "multi\nline"))
        assertEquals(Tier.REQUIRE_APPROVAL.name, executor.execute("run", form).content)
        assertEquals(1, approvals)
    }

    @Test
    fun `payment package target metadata query and reason always take precedence`() {
        val cases = listOf(
            tap.copy(screenPackage = "com.eg.android.AlipayGphone", screenSensitive = true),
            tap.copy(targetText = "立即支付"),
            tap.copy(targetResourceId = "checkoutButton"),
            tap.copy(targetHintText = "Pay now"),
            search.copy(screenPackage = "com.venmo"),
            search.copy(screenSensitiveReason = "payment screen"),
            search.copy(arguments = mapOf("text" to "转账"), targetResolved = false),
            search.copy(arguments = mapOf("element" to "n3", "text" to "Please pay now")),
        )
        for (mode in ApprovalMode.entries) {
            for (ctx in cases) {
                val verdict = evaluate(ctx.copy(approvalMode = mode))
                assertEquals(ctx.toString(), Tier.HARD_DENY, verdict.tier)
                assertEquals("PAYMENT_HARD_DENIED", verdict.code)
            }
        }
    }
}
