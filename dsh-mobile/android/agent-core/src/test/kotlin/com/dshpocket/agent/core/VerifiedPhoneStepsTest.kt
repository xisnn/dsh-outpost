package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class VerifiedPhoneStepsTest {
    @get:Rule val tmp = TemporaryFolder()
    private val pkg = "com.example.guides"
    private val rule = mapOf("name" to "采集", "startCondition" to "攻略目录", "target" to "查看", "resourceId" to "entry",
        "context" to "{{item}}", "postCheck" to "采集完成 {{item}}", "stopCondition" to "需要接管",
        "idempotencyCheck" to "已收录 {{item}}", "retryCondition" to "可采集 {{item}}", "evidenceId" to "body")
    private fun plan(item: String) = VerifiedPhoneSteps.parse(mapOf("route" to mapOf("package" to pkg, "item" to item, "source" to "手册"),
        "steps" to listOf(mapOf("tool" to "phone_tap", "rule" to rule)))) { _, _ -> null }
    private fun page(labels: List<String>, window: Int = 2) = RoutePage(StepScreen(pkg, 7, window, labels.toString(), labels + "手册", true),
        listOf(RouteControl("n2", "entry", listOf("查看", "A1"), false, true),
            RouteControl("n9", "entry", listOf("查看详情", "A2"), false, true),
            RouteControl("n10", "body", listOf("本地攻略原文"), false, false)), labels.toString(), false)

    @Test fun relocationAndChangedWindowVerifyThenResumeWithoutDispatch() {
        val directory = tmp.newFolder().toPath(); val ledger = CheckpointLedger(directory, "r")
        var live = page(listOf("攻略目录")); var clicks = 0
        fun runner(journal: CheckpointLedger) = VerifiedPhoneSteps(journal, { live }, { null }) { _, tool, args, _, mark ->
            assertEquals("n9", args["element"]); assertNull(mark()); clicks++
            live = page(listOf("采集完成 A2", "已收录 A2"), window = 4)
            ToolResult("c", tool, ToolStatus.OK, "TAPPED", "")
        }
        assertNull(runner(ledger).run(plan("A2")).failure)
        assertEquals("本地攻略原文", ledger.entries().single().evidence)
        val resumed = CheckpointLedger(directory, "r2", "r")
        assertEquals("already_completed", runner(resumed).run(plan("A2")).receipts.single().status)
        assertEquals(1, clicks); assertFalse(CheckpointLedger(directory, "unrelated").active())
    }

    @Test fun unconfirmedEffectIsObservedTwiceAndNeverBlindlyRepeated() {
        val ledger = CheckpointLedger(tmp.newFolder().toPath(), "r"); var clicks = 0
        var live = page(listOf("攻略目录")); val reads = mutableListOf<Boolean>()
        val runner = VerifiedPhoneSteps(ledger, { ocr -> reads += ocr; live }, { null }) { _, tool, _, _, mark ->
            assertNull(mark()); clicks++; ToolResult("c", tool, ToolStatus.OK, "TAPPED", "")
        }
        assertEquals("POSTCHECK_UNCONFIRMED", runner.run(plan("A1")).failure?.reason)
        assertEquals(listOf(false, false, true), reads); assertFalse(ledger.entries().single().completed)
        assertEquals("RESULT_UNCERTAIN", runner.run(plan("A1")).failure?.reason)
        live = page(listOf("已收录 A1", "采集完成 A1"))
        assertEquals("already_applied", runner.run(plan("A1")).receipts.single().status)
        assertEquals(1, clicks); assertNull(ledger.stopReason())
    }

    @Test fun readableStopReasonAndHardBoundariesPrecedeDispatch() {
        val ledger = CheckpointLedger(tmp.newFolder().toPath(), "r"); val safe = page(listOf("攻略目录"))
        var live = safe.copy(controls = safe.controls + safe.controls.first().copy(id = "n8"))
        val runner = VerifiedPhoneSteps(ledger, { live }, { null }) { _, _, _, _, _ -> error("unexpected dispatch") }
        assertEquals("AMBIGUOUS_TARGET", runner.run(plan("A1")).failure?.reason)
        assertTrue(ledger.summary().contains("攻略目录"))
        live = safe.copy(obscured = true); assertEquals("WINDOW_OBSCURED", runner.run(plan("A1")).failure?.reason)
        for (code in listOf("BACKGROUND_DISPLAY_LOST", "PAYMENT_HARD_DENIED", "PASSWORD_FIELD_BLOCKED", "SELF_UI_WRITE_DENIED")) {
            live = safe.copy(screen = safe.screen.copy(denial = code)); assertEquals(code, runner.run(plan("A1")).failure?.reason)
            assertFalse(ledger.summary().contains("攻略目录"))
        }
    }

    @Test fun wordSaveReconcilesThePublishedBytesAndDetectsReplacement() {
        val workspace = Workspace(tmp.newFolder().toPath()); val journal = CheckpointLedger(tmp.newFolder().toPath(), "r")
        journal.confirm(CheckpointLedger.Item("山径", "A1", "采集"), "v1", "正文")
        val tool = DocCreateWordTool(workspace, journal)
        val args = mapOf("path" to "攻略.docx", "title" to "攻略", "blocks" to listOf(mapOf("type" to "paragraph", "text" to "正文")))
        val call = ToolCall("first", tool.spec.name, args); val first = tool.execute(call)
        val path = OfficeFiles.resolve(workspace, "攻略.docx"); val oldTime = Files.getLastModifiedTime(path)
        val retry = tool.execute(call.copy(id = "retry", arguments = args + ("path" to "攻略2.docx")))
        assertEquals(first.deliverable, retry.deliverable); assertEquals(oldTime, Files.getLastModifiedTime(path))
        assertFalse(Files.exists(path.resolveSibling("攻略2.docx")))
        Files.write(path, byteArrayOf(1)); assertEquals(ToolStatus.DENIED, tool.execute(call).status)
    }

    @Test fun conflictingEvidenceAndDisappearanceBehindADialogStayPending() {
        val ledger = CheckpointLedger(tmp.newFolder().toPath(), "run.1")
        var live = page(listOf("攻略目录", "查看", "可采集 A1", "已收录 A1")); var clicks = 0
        val runner = VerifiedPhoneSteps(ledger, { live }, { null }) { _, tool, _, _, mark ->
            assertNull(mark()); clicks++; live = page(listOf("遮挡提示"), 3)
            ToolResult("c", tool, ToolStatus.OK, "TAPPED", "")
        }
        assertEquals("CONFLICTING_RESULT", runner.run(plan("A1")).failure?.reason)
        assertEquals(0, clicks)
        live = page(listOf("攻略目录", "查看", "可采集 A1"))
        val route = plan("A1"); val step = route.actions.single()
        val gone = step.copy(rule = step.rule.copy(postCheck = "", postGone = "查看", evidenceId = ""))
        assertEquals("POSTCHECK_UNCONFIRMED", runner.run(route.copy(actions = listOf(gone))).failure?.reason)
        assertEquals(1, clicks); assertFalse(ledger.entries().single().completed)
        assertFalse(ledger.bindDisplay(0))
    }

    @Test fun failedDispatchedBatchChildStopsBeforeTheNextItemAndRetainsIntent() {
        val ledger = CheckpointLedger(tmp.newFolder().toPath(), "batch"); var calls = 0
        val tool = DoEachTool({ false }, {}, ledger) { _, mark -> mark(); calls++; ToolStatus.ERROR }
        val batch = ToolCall("b", "do_each", mapOf("items" to listOf("A", "B"), "instruction" to mapOf(
            "tool" to "workspace_write", "arguments" to mapOf("path" to "{{item}}.txt", "content" to "sample"))))
        assertEquals(ToolStatus.DENIED, tool.execute(batch).status)
        assertEquals(ToolStatus.DENIED, tool.execute(batch.copy(id = "retry")).status)
        assertEquals(1, calls); assertFalse(ledger.entries().single().completed)
    }

    @Test fun contradictoryPostActionSignalsAreObservedAgainWithoutConfirmingOrRedispatching() {
        val ledger = CheckpointLedger(tmp.newFolder().toPath(), "conflict")
        var live = page(listOf("攻略目录"))
        var clicks = 0
        val reads = mutableListOf<Boolean>()
        val runner = VerifiedPhoneSteps(ledger, { ocr -> reads += ocr; live }, { null }) { _, tool, _, _, mark ->
            assertNull(mark())
            clicks++
            live = page(listOf("采集完成 A1", "可采集 A1", "已收录 A1"))
            ToolResult("c", tool, ToolStatus.OK, "TAPPED", "")
        }
        assertEquals("CONFLICTING_RESULT", runner.run(plan("A1")).failure?.reason)
        assertEquals(listOf(false, false, true), reads)
        assertFalse(ledger.entries().single().completed)
        assertEquals("CONFLICTING_RESULT", runner.run(plan("A1")).failure?.reason)
        assertEquals(1, clicks)
    }

    @Test fun aLongerItemIdCannotAuthorizeAnotherAttemptOnAPendingRow() {
        val ledger = CheckpointLedger(tmp.newFolder().toPath(), "ids")
        val original = plan("A1")
        val step = original.actions.single()
        val route = original.copy(actions = listOf(step.copy(rule = step.rule.copy(retryCondition = "可采集 A10"))))
        val live = page(listOf("攻略目录", "可采集 A10"))
        var attempts = 0
        val runner = VerifiedPhoneSteps(ledger, { live }, { null }) { _, tool, _, _, mark ->
            assertNull(mark())
            attempts++
            ToolResult("c", tool, ToolStatus.OK, "TAPPED", "")
        }
        assertEquals("POSTCHECK_UNCONFIRMED", runner.run(route).failure?.reason)
        assertEquals("RESULT_UNCERTAIN", runner.run(route).failure?.reason)
        assertEquals(1, attempts)
    }
}
