package com.dshpocket.agent.core

import java.nio.file.Files
import java.time.LocalTime
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class HotaruTransferTest {
    @get:Rule val temp = TemporaryFolder()
    private val workspace get() = Workspace(temp.root.toPath())
    private fun call(tool: AgentTool, text: String) = ToolCall("call", tool.spec.name, mapOf("path" to "周报.md", "content" to text))

    @Test fun previewRejectionAndExactCommit() {
        val tool = WorkspaceWriteTool(workspace)
        val file = workspace.resolve("周报.md")
        Files.write(file, "截止周四\n".toByteArray())
        for (decision in listOf(ApprovalDecision.REJECT, ApprovalDecision.ALLOW_ONCE)) {
            val executor = ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate { req ->
                assertEquals("截止周四\n", Files.readString(file))
                val diff = requireNotNull(req.fileDiff)
                assertEquals(listOf(ChangeLine("del", "截止周四"), ChangeLine("add", "截止周五")), diff.lines)
                assertEquals(1, diff.added); assertEquals(1, diff.removed)
                decision
            })
            executor.execute("run", call(tool, "截止周五\n"))
            assertEquals(if (decision == ApprovalDecision.REJECT) "截止周四\n" else "截止周五\n", Files.readString(file))
        }
    }

    @Test fun appendAndCreationDetectDrift() {
        val tool = WorkspaceAppendTool(workspace)
        val file = workspace.resolve("周报.md")
        val create = tool.prepareWrite(call(tool, "新增\n"))
        assertFalse(Files.exists(file)); assertEquals(1, create.preview.added)
        Files.writeString(file, "旁人的笔记\n")
        assertEquals(ToolStatus.DENIED, create.commit().status)
        val append = tool.prepareWrite(call(tool, "新增\n"))
        assertEquals(1, append.preview.added); assertEquals(0, append.preview.removed)
        assertEquals(ToolStatus.OK, append.commit().status)
        assertEquals("旁人的笔记\n新增\n", Files.readString(file))
    }

    @Test fun binaryAndLargePreviewsAreBounded() {
        val tool = WorkspaceWriteTool(workspace)
        Files.write(workspace.resolve("周报.md"), byteArrayOf(0, -1))
        assertTrue(tool.prepareWrite(call(tool, "a")).preview.note!!.contains("非文本"))
        Files.delete(workspace.resolve("周报.md"))
        val many = tool.prepareWrite(call(tool, "line\n".repeat(500))).preview
        assertEquals(500, many.added); assertEquals(12, many.lines.size); assertTrue(many.note!!.contains("截断"))
    }

    @Test fun quietHoursUseLocalTimeAndUserOrigin() {
        val hours = QuietHours(true)
        fun muted(at: String) = hours.silenceScheduledResult(LocalTime.parse(at), false)
        assertTrue(muted("23:00")); assertTrue(muted("06:59")); assertFalse(muted("07:00")); assertFalse(muted("22:59"))
        assertFalse(hours.silenceScheduledResult(LocalTime.MIDNIGHT, true))
        assertFalse(QuietHours().silenceScheduledResult(LocalTime.MIDNIGHT, false))
        assertTrue(QuietHours(true, LocalTime.MIN, LocalTime.NOON).silenceScheduledResult(LocalTime.MIN, false))
    }

    @Test fun projectScopeFailsClosedAndLegacyIsGlobal() {
        for (project in listOf("A", "B", null)) {
            assertTrue(MemoryScope.matches(null, null, project)); assertTrue(MemoryScope.matches("global", null, project))
            assertEquals(project == "A", MemoryScope.matches("project", "A", project))
            assertFalse(MemoryScope.matches("project", null, project)); assertFalse(MemoryScope.matches("invalid", null, project))
        }
    }
}
