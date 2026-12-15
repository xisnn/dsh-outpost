package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class BatchStepRunnerTest {
    @Test fun onlyDistinctVerifiedScrollsCanShareTheSettlingWait() {
        val steps = BatchStepRunner.parse(listOf("page2", "page3").map { label ->
            mapOf("tool" to "phone_scroll", "arguments" to mapOf("direction" to "down"), "expect" to label, "wait_stable" to true)
        })
        assertTrue(BatchStepRunner.verifiesScrolls(steps))
        assertFalse(BatchStepRunner.verifiesScrolls(listOf(steps.first(), steps.first())))
        assertFalse(BatchStepRunner.verifiesScrolls(steps.map { it.copy(wait = it.wait.copy(stable = false)) }))
        assertFalse(BatchStepRunner.verifiesScrolls(steps.map { it.copy(tool = "phone_tap") }))
        var page = 1
        var clock = 0L
        fun current() = screen.copy(fingerprint = "id" + page, labels = listOf("page" + page))
        val rows = BatchStepRunner.run(steps, ::current, { null }, { _, _, _ -> page++; null }, { step, before ->
            step.wait.await(before, ::current, { null }, { clock }, { 1L }, { _, ms -> clock += ms })
        })
        assertEquals(3, page)
        assertTrue(rows.size == 2 && rows.all { it.executed && it.status == "completed" })
        assertEquals(700L, clock)
    }

    private val screen = StepScreen("example.app", 0, 1, "a", emptyList(), true)
    private val tap = mapOf("tool" to "phone_tap", "arguments" to mapOf("element" to "n1"))
    @Test fun validatesEntireListBeforeExecution() {
        for (value in listOf(emptyList(), List(9) { tap }, listOf(tap,mapOf("tool" to "phone_do_steps")), listOf(mapOf("tool" to "phone_wait_for"))))
            assertTrue(runCatching { BatchStepRunner.parse(value) }.isFailure)
        assertEquals(8, BatchStepRunner.parse(List(8) { tap }).size)
    }
    @Test fun exactAbortAndSkipForEveryGate() {
        for (code in listOf("PAYMENT_HARD_DENIED", "APP_BLOCKED", "PASSWORD_FIELD_BLOCKED", "SELF_UI_WRITE_DENIED", "APPROVAL_REQUIRED")) {
            val calls = mutableListOf<Int>()
            val rows = BatchStepRunner.run(BatchStepRunner.parse(List(3){tap}), { screen }, { null }, { index,_,_ ->
                calls += index; if (index == 1) code else null }, { _,_ -> null })
            assertEquals(listOf(0,1),calls); assertEquals(listOf("completed","aborted","skipped"), rows.map { it.status }); assertEquals(code, rows[1].reason)
        }
    }
    @Test fun firstStepChecksTheWindowObservedByTheModel() {
        val steps = BatchStepRunner.parse(List(2) { mapOf("tool" to "phone_scroll", "arguments" to mapOf("direction" to "down")) })
        val rows = BatchStepRunner.run(steps, { screen.copy(window = 2) }, { null },
            { _, _, _ -> error("unexpected execution") }, { _, _ -> null }, observed = screen)
        assertEquals(listOf("aborted", "skipped"), rows.map { it.status })
        assertEquals("UNEXPECTED_WINDOW", rows.first().reason)
    }
    @Test fun interruptedWaitPreservesActionReceipt() {
        val rows = BatchStepRunner.run(BatchStepRunner.parse(List(2){tap}), { screen }, { null }, { _,_,_ -> null }, { _,_ -> "skipped_for_new_message" })
        assertTrue(rows.first().executed); assertFalse(rows.last().executed)
    }
    @Test fun allChildrenPassPreExecuteAndLiveVerdict() {
        var executed = 0; var vetted = 0; var reads = 0
        val tool = object : AgentTool {
            override val spec = ToolSpec("phone_type", "", emptyMap()); override val risk = ToolRisk.PHONE
            override fun execute(call: ToolCall): ToolOutput { executed++; return ToolOutput(ToolStatus.OK,"done") }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate { error("batch requested approval") },
            preExecute = { _,_ -> vetted++; null }, safetyPolicy = { _,_ -> reads++; ActionSafetyPolicy.Verdict(
                if (reads == 2) ActionSafetyPolicy.Tier.REQUIRE_APPROVAL else ActionSafetyPolicy.Tier.AUTONOMOUS, "MODE", "") })
        val result = executor.execute("r", ToolCall("c",tool.spec.name,emptyMap()), batchGuard = { null })
        assertEquals("APPROVAL_REQUIRED",result.content); assertEquals(1,vetted); assertEquals(0,executed)
    }
}
