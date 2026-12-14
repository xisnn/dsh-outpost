package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class BatchConfigurationTest {
    @get:Rule val tmp = TemporaryFolder()
    private fun batch(name: String = "workspace_write") = ToolCall("batch", "do_each", mapOf("items" to listOf("a", "b", "c"),
        "instruction" to mapOf("tool" to name, "arguments" to mapOf("path" to "{{item}}.txt"))))
    @Test fun failureIsLocalAndTransitionsArePublished() {
        val events = mutableListOf<DoEachTool.Progress>(); val calls = mutableListOf<ToolCall>()
        DoEachTool({false}, events::add) { calls += it; if (calls.size == 2) ToolStatus.DENIED else ToolStatus.OK }.execute(batch())
        assertEquals(listOf("a.txt", "b.txt", "c.txt"), calls.map { it.arguments["path"] }); assertEquals(3, calls.map { it.id }.distinct().size)
        assertEquals(listOf("pending", "pending", "pending"), events.first().statuses)
        assertTrue(events.all { it.item == "第 " + it.current + " 项" })
        assertEquals(listOf("running", "pending", "pending"), events[1].statuses)
        assertEquals(listOf("completed", "failed", "completed"), events.last().statuses)
    }
    @Test fun stopKeepsReceiptsAndRedactsInputLabels() {
        var count = 0; val events = mutableListOf<DoEachTool.Progress>()
        DoEachTool({count > 0}, events::add) { count++; ToolStatus.OK }.execute(batch("phone_type"))
        assertEquals(1, count); assertEquals(listOf("completed", "skipped", "skipped"), events.last().statuses)
        assertTrue(events.all { it.item.startsWith("第 ") })
    }
    @Test fun fullBatchProgressSurvivesEventStorage() {
        val statuses = List(32) { "completed" }
        val detail = DoEachTool.Progress(statuses, 32, "token=private").json()
        assertTrue(detail.length > 120)
        assertFalse(detail.contains("private"))
        val store = FileRunStore(tmp.newFolder().toPath())
        store.begin(RunSpec("run", "batch"))
        store.recordEvent("run", RunEventRecord(1, "batch_progress", detail = detail))
        assertEquals(detail, store.snapshot("run")!!.events.single().detail)
    }
    @Test fun nestedBatchesRejectedBeforeFirstItem() {
        assertThrows(IllegalArgumentException::class.java) { DoEachTool({false}, {}) { error("must not execute") }.execute(batch("do_each")) }
    }
    @Test fun everyItemGoesThroughTheExecutorAndKeepsItsOwnDecision() {
        val writes = mutableListOf<String>(); val prompts = mutableListOf<String>()
        val child = object : AgentTool {
            override val spec = ToolSpec("workspace_write", "write")
            override val risk = ToolRisk.WRITE
            override fun execute(call: ToolCall): ToolOutput { writes += call.arguments["path"].toString(); return ToolOutput(ToolStatus.OK, "done") }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(child)), ApprovalGate {
            prompts += it.call.id
            if (it.call.arguments["path"] == "b.txt") ApprovalDecision.REJECT else ApprovalDecision.ALLOW_ONCE
        })
        val events = mutableListOf<DoEachTool.Progress>()
        DoEachTool({false}, events::add) { executor.execute("test", it).status }.execute(batch())
        assertEquals(listOf("batch.0", "batch.1", "batch.2"), prompts)
        assertEquals(listOf("a.txt", "c.txt"), writes); assertEquals(listOf("completed", "failed", "completed"), events.last().statuses)
    }
    @Test fun systemWritesAlwaysRequireApprovalAndPhoneSeat() {
        for (name in SystemControlPolicy.writes) for (mode in ActionSafetyPolicy.ApprovalMode.values()) {
            val context = ActionSafetyPolicy.ActionContext(name, ToolRisk.WRITE, emptyMap(), approvalMode = mode)
            assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(context).tier)
            assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, ActionSafetyPolicy.evaluate(context.copy(unattended = true)).tier)
            assertTrue(BackgroundKeepAlivePolicy.needsPhoneSeat(name, ToolRisk.WRITE))
        }
    }
    @Test fun rejectsInvalidWindowsAndOutOfRangeValues() {
        assertEquals(1, SystemControlPolicy.days(emptyMap())); assertEquals(7, SystemControlPolicy.days(mapOf("days" to 7)))
        assertThrows(IllegalArgumentException::class.java) { SystemControlPolicy.days(mapOf("days" to 2)) }
        for (bad in listOf(-1, 101, 1.5, "50")) assertThrows(IllegalArgumentException::class.java) { SystemControlPolicy.integer(mapOf("n" to bad), "n", 0..100) }
        assertEquals(8, SystemControlPolicy.percent(50, 15))
    }
    @Test fun libraryUsesRecordedFilesAndGuardsAllAccess() {
        val root = tmp.newFolder().toPath(); val ws = Workspace(root); val index = tmp.root.toPath().resolve("index.json")
        for (name in listOf("a.txt", "input.png", "SOUL.md")) Files.write(root.resolve(name), byteArrayOf(1))
        val lib = OutputLibrary(ws, index); lib.record("a.txt"); Files.write(root.resolve("a.txt"), byteArrayOf(1,2)); lib.record("a.txt")
        assertEquals(2L, OutputLibrary(ws, index).list().single().sizeBytes)
        for (name in listOf("SOUL.md", "dir/../SOUL.md", "../index.json")) assertThrows(IllegalArgumentException::class.java) { lib.record(name) }
        assertThrows(IllegalArgumentException::class.java) { lib.remove("input.png") }; lib.remove("a.txt"); assertTrue(lib.list().isEmpty()); assertTrue(Files.exists(root.resolve("SOUL.md")))
    }
    @Test fun pauseDoesNotClaimOrReplayMissedWindows() {
        val store = ScheduledTaskStore(tmp.newFolder().toPath()); val plan = ScheduledTask("p", "test", "read", "room", TaskSchedule.Interval(15, 900000), 0)
        store.create(plan, 0); assertTrue(store.claimDue(900000, true).isEmpty()); assertNull(store.get("p")!!.pending)
        store.advancePastPause(900001); assertEquals(1800000L, store.get("p")!!.nextRunAt); assertTrue(store.claimDue(900001).isEmpty()); assertEquals(1, store.claimDue(1800000).size)
    }
    @Test fun authenticatedBackupRejectsWrongPasswordTamperAndUnknownVersion() {
        val plain = "记忆与偏好".toByteArray(); val pw = "迁移 password".toCharArray()
        val sealed = EncryptedConfiguration.encrypt(plain, pw)
        assertFalse(sealed.contentEquals(EncryptedConfiguration.encrypt(plain, pw))); assertArrayEquals(plain, EncryptedConfiguration.decrypt(sealed, pw))
        assertThrows(IllegalArgumentException::class.java) { EncryptedConfiguration.decrypt(sealed, "wrong".toCharArray()) }
        assertThrows(IllegalArgumentException::class.java) { EncryptedConfiguration.decrypt(sealed.clone().also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() }, pw) }
        assertThrows(IllegalArgumentException::class.java) { EncryptedConfiguration.decrypt(sealed.clone().also { it[12] = 2 }, pw) }
    }
}
