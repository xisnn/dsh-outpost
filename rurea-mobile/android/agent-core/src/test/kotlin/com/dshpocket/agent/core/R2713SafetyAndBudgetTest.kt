package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

/** R27.13: irreversible hard denial, page budget, screen diagnosis, stall breaker, execution order. */
class R2713SafetyAndBudgetTest {

    @Test fun everyNewIrreversibleWordIsHardDenied() {
        for (label in listOf(
            "评论", "回复", "转发", "关注", "分享", "私信", "下载", "踩", "AI 解析", "继续追问",
            "comment", "reply", "repost", "follow", "share", "download", "dislike",
        )) {
            assertTrue(label, IrreversibleActionPolicy.isIrreversibleLabel(label))
        }
        assertFalse(IrreversibleActionPolicy.isIrreversibleLabel("搜索"))
        assertFalse(IrreversibleActionPolicy.isIrreversibleLabel("返回"))
    }

    @Test fun irreversibleTargetIsDetectedFromAnyLabel() {
        assertTrue(IrreversibleActionPolicy.isIrreversibleTarget(listOf(null, "点赞", "关注 按钮")))
        assertFalse(IrreversibleActionPolicy.isIrreversibleTarget(listOf("搜索", "")))
    }

    @Test fun numericKeypadEditingOnPriceOrStockIsBlockedSeparately() {
        assertTrue(
            IrreversibleActionPolicy.isNumericKeypadEditing(
                editable = true,
                keypadPresent = true,
                labels = listOf("价格", "请输入价格"),
            ),
        )
        assertFalse(
            IrreversibleActionPolicy.isNumericKeypadEditing(
                editable = true,
                keypadPresent = true,
                labels = listOf("搜索", "请输入搜索词"),
            ),
        )
        assertFalse(
            IrreversibleActionPolicy.isNumericKeypadEditing(
                editable = false,
                keypadPresent = true,
                labels = listOf("库存"),
            ),
        )
        assertTrue(IrreversibleActionPolicy.keypadPresent(listOf("com.x.NumericKeyboard")))
    }

    @Test fun readOnlyRunKeepsOnlyReadOnlyTools() {
        val trimmed = IrreversibleActionPolicy.trimForReadOnly(
            listOf("phone_screen", "phone_tap", "phone_share", "workspace_write", "memory_save", "web_search"),
        )
        assertEquals(listOf("phone_screen", "phone_tap", "web_search"), trimmed)
    }

    @Test fun unattendedRunsRefusePaymentAndIrreversibleActions() {
        assertEquals(
            IrreversibleActionPolicy.PAYMENT_DENIED,
            IrreversibleActionPolicy.deniesForUnattended("phone_tap", listOf("搜索"), paymentPackage = true),
        )
        assertEquals(
            IrreversibleActionPolicy.IRREVERSIBLE_DENIED,
            IrreversibleActionPolicy.deniesForUnattended("phone_tap", listOf("关注"), paymentPackage = false),
        )
        assertEquals(
            IrreversibleActionPolicy.IRREVERSIBLE_DENIED,
            IrreversibleActionPolicy.deniesForUnattended("phone_share", emptyList(), paymentPackage = false),
        )
        assertNull(IrreversibleActionPolicy.deniesForUnattended("phone_scroll", listOf("搜索"), paymentPackage = false))
    }

    @Test fun readOnlyRunDeniesTheIrreversibleVocabularyOutright() {
        val ctx = ActionSafetyPolicy.ActionContext(
            toolName = "phone_tap",
            risk = ToolRisk.PHONE,
            targetText = "关注",
            targetDescription = "关注 按钮",
            targetClickable = true,
            targetResolved = true,
            screenVerified = true,
            readOnlyRun = true,
        )
        val verdict = ActionSafetyPolicy.evaluate(ctx)
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, verdict.tier)
        assertEquals(IrreversibleActionPolicy.IRREVERSIBLE_DENIED, verdict.code)
    }

    @Test fun outsideAReadOnlyRunTheApprovalContractIsUntouched() {
        val ctx = ActionSafetyPolicy.ActionContext(
            toolName = "phone_tap",
            risk = ToolRisk.PHONE,
            targetText = "关注",
            targetDescription = "关注 按钮",
            targetClickable = true,
            targetResolved = true,
            screenVerified = true,
            approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
        )
        val verdict = ActionSafetyPolicy.evaluate(ctx)
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, verdict.tier)
    }

    @Test fun longCardDescriptionIsNotAnActionTarget() {
        val long = "笔记 看到这种简历都是直接进垃圾桶的 来自紫砂 215赞 评论 56 收藏 12"
        assertTrue(IrreversibleActionPolicy.isIrreversibleLabel(long))
        assertFalse(IrreversibleActionPolicy.isIrreversibleActionTarget(listOf(long)))
        assertTrue(IrreversibleActionPolicy.isIrreversibleActionTarget(listOf("评论")))
    }

    @Test fun oneConsentReleasesExactlyTheNextMatchingStep() {
        val consent = IrreversibleActionPolicy.OneShotConsent()
        val args = mapOf("elementId" to "n3")
        consent.grant("phone_tap", args, "fp-1", at = 0L)
        assertNull(consent.consume("phone_tap", args, "fp-1", now = 1_000L))
        assertEquals(
            IrreversibleActionPolicy.IRREVERSIBLE_DENIED,
            consent.consume("phone_tap", args, "fp-1", now = 1_100L),
        )
    }

    @Test fun consentIsRefusedOnADifferentScreenOrDifferentCall() {
        val consent = IrreversibleActionPolicy.OneShotConsent()
        val args = mapOf("elementId" to "n3")
        consent.grant("phone_tap", args, "fp-1", at = 0L)
        assertEquals(
            IrreversibleActionPolicy.IRREVERSIBLE_DENIED,
            consent.consume("phone_tap", args, "fp-2", now = 1_000L),
        )
        consent.grant("phone_tap", args, "fp-1", at = 0L)
        assertEquals(
            IrreversibleActionPolicy.IRREVERSIBLE_DENIED,
            consent.consume("phone_tap", mapOf("elementId" to "n9"), "fp-1", now = 1_000L),
        )
    }

    @Test fun pageBudgetReturnsCodeWithUsedAndCap() {
        val budget = PageBudget(defaultPageCap = 2)
        assertNull(budget.visitPage("com.xingin.xhs"))
        assertNull(budget.visitPage("com.xingin.xhs"))
        val reached = budget.visitPage("com.xingin.xhs")
        assertNotNull(reached)
        assertEquals(PageBudget.PAGE_LIMIT, reached!!.code)
        assertEquals(3, reached.used)
        assertEquals(2, reached.cap)
        assertTrue(reached.content().contains("\"used\":3"))
        assertTrue(reached.content().contains("\"cap\":2"))
    }

    @Test fun budgetIsPerPackageAndScreenChangesAreCountedSeparately() {
        val budget = PageBudget(defaultPageCap = 1, defaultScreenCap = 1)
        assertNull(budget.visitPage("a"))
        assertNull(budget.visitPage("b"))
        assertNotNull(budget.visitPage("a"))
        assertNull(budget.changeScreen("a"))
        assertEquals(PageBudget.SCREEN_LIMIT, budget.changeScreen("a")?.code)
        assertEquals(1, budget.pagesUsed("b"))
    }

    @Test fun newUserMessageInterruptsTheDwellBeforeTurningThePage() {
        val budget = PageBudget()
        var calls = 0
        val outcome = budget.dwell(
            waitMs = 1_000L,
            signal = { if (calls++ == 0) PageBudget.Signal.NONE else PageBudget.Signal.USER_MESSAGE },
            sleep = { },
        )
        assertEquals(PageBudget.DwellOutcome.INTERRUPTED, outcome)
        val elapsed = budget.dwell(waitMs = 300L, signal = { PageBudget.Signal.NONE }, sleep = { })
        assertEquals(PageBudget.DwellOutcome.ELAPSED, elapsed)
        val cancelled = budget.dwell(waitMs = 300L, signal = { PageBudget.Signal.CANCELLED }, sleep = { })
        assertEquals(PageBudget.DwellOutcome.CANCELLED, cancelled)
    }

    @Test fun verificationCodePaymentAndPasswordAskForAPerson() {
        assertTrue(ScreenDiagnosis.diagnose(listOf("请输入验证码"), false).needsHuman)
        assertTrue(ScreenDiagnosis.diagnose(listOf("确认支付"), false).needsHuman)
        assertTrue(ScreenDiagnosis.diagnose(listOf("搜索"), hasPasswordNode = true).needsHuman)
        assertTrue(ScreenDiagnosis.diagnose(listOf("首页"), false, paymentPackage = true).needsHuman)
        assertFalse(ScreenDiagnosis.diagnose(listOf("首页", "搜索"), false).needsHuman)
        assertTrue(ScreenDiagnosis.diagnose(listOf("短信验证码 1234"), false).reason.contains("verification code"))
    }

    @Test fun webLoginAndRiskPagesAskForAPerson() {
        assertTrue(ScreenDiagnosis.diagnoseWeb("https://a.com/login", "登录", "请输入 password").needsHuman)
        assertTrue(ScreenDiagnosis.diagnoseWeb("https://a.com", "安全验证", "滑动验证").needsHuman)
        assertFalse(ScreenDiagnosis.diagnoseWeb("https://a.com", "首页", "文章正文").needsHuman)
    }

    @Test fun blackFrameIsNotEvidenceOfAProtectedScreen() {
        assertEquals("black_frame", ScreenDiagnosis.blackFrameVerdict(2.0, 1.0))
        assertEquals("dark_but_varied", ScreenDiagnosis.blackFrameVerdict(2.0, 50.0))
        assertEquals("content", ScreenDiagnosis.blackFrameVerdict(120.0, 900.0))
    }

    @Test fun stallBreakerTripsOnRepeatCirclingRereadAndFailure() {
        val breaker = StallBreaker(noEffectLimit = 2, circleLimit = 2, rereadLimit = 2, failureLimit = 2)
        assertNull(breaker.noteNoEffect("tap:n3"))
        assertEquals(StallBreaker.Kind.NO_EFFECT, breaker.noteNoEffect("tap:n3")?.kind)
        assertEquals("STALL_NO_EFFECT", breaker.noteNoEffect("tap:n3")?.code)
        assertNull(breaker.noteCircle("page-1"))
        assertEquals(StallBreaker.Kind.CIRCLING, breaker.noteCircle("page-1")?.kind)
        assertNull(breaker.noteReread("phone_screen"))
        assertEquals(StallBreaker.Kind.REREAD, breaker.noteReread("phone_screen")?.kind)
        assertNull(breaker.noteFailure("phone_tap"))
        assertEquals(StallBreaker.Kind.FAILURE, breaker.noteFailure("phone_tap")?.kind)
    }

    @Test fun realProgressClearsTheNoEffectCounter() {
        val breaker = StallBreaker(noEffectLimit = 2)
        assertNull(breaker.noteNoEffect("tap:n3"))
        breaker.noteProgress("tap:n3")
        assertNull(breaker.noteNoEffect("tap:n3"))
    }

    @Test fun executionEntryFollowsTheFixedOrder() {
        val recorder = ExecutionOrder.Recorder()
        ExecutionOrder.ORDER.forEach { recorder.record(it, "ok") }
        assertTrue(recorder.inOrder())
        assertTrue(recorder.complete())
        val skipped = ExecutionOrder.Recorder()
        skipped.record(ExecutionOrder.Stage.EXECUTE, "ok")
        skipped.record(ExecutionOrder.Stage.GUARDS, "ok")
        assertFalse(skipped.inOrder())
    }

    @Test fun appListIsCheckedBeforeAndAfterTheAction() {
        val allowed = setOf("com.xingin.xhs")
        assertNull(ExecutionOrder.appListCheck(allowed, "com.xingin.xhs", "com.xingin.xhs"))
        assertEquals(ExecutionOrder.APP_NOT_ALLOWED, ExecutionOrder.appListCheck(allowed, "com.other", null))
        assertEquals(ExecutionOrder.APP_NOT_ALLOWED, ExecutionOrder.appListCheck(allowed, "com.xingin.xhs", "com.other"))
    }

    @Test fun assistantNeverWritesItsOwnUiAndNeverTapsAnUnresolvedTarget() {
        assertEquals(ExecutionOrder.SELF_UI_DENIED, ExecutionOrder.selfUiCheck("com.dshoutpost.p1.p6next", "com.dshoutpost.p1.p6next"))
        assertNull(ExecutionOrder.selfUiCheck("com.xingin.xhs", "com.dshoutpost.p1.p6next"))
        assertEquals(ExecutionOrder.TARGET_UNRESOLVED, ExecutionOrder.resolvedTargetCheck(false))
        assertNull(ExecutionOrder.resolvedTargetCheck(true))
    }
}