package com.dshpocket.agent.core

import java.nio.file.Files
import java.time.LocalTime
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FileTransferRegressionTest {
    @get:Rule val temp = TemporaryFolder()
    private val workspace get() = Workspace(temp.root.toPath())
    private fun call(tool: AgentTool, text: String) = ToolCall("call", tool.spec.name, mapOf("path" to "周报.md", "content" to text))

    @Test fun quotedCredentialsAreMaskedBeforeClipping() {
        val text = """{"password":"example two words","access_token":"example-value","visible":true}"""
        val safe = redactRunCredentials(text)
        for (scheme in listOf("Bearer", "Basic", "Token")) {
            assertFalse(redactRunCredentials("Authorization: $scheme synthetic-value").contains("synthetic-value"))
        }
        assertFalse(safe.contains("example")); assertTrue(safe.contains("visible"))
    }

    @Test fun reservedAttachmentRollsBackTheBatch() {
        val ws = Workspace(temp.newFolder("workspace").toPath())
        val attachments = temp.newFolder("attachments")
        val owns = AttachmentWorkspaceCopies(ws, attachments)
        val session = attachments.resolve("session")
        val source = temp.newFile("input.md").apply { writeText("example") }
        assertThrows(IllegalArgumentException::class.java) {
            owns.stageBatch(session) { id -> owns.upload(session, id(), "SOUL.md", source) }
        }
        assertFalse(ws.root.resolve("uploads/SOUL.md").toFile().exists())
        assertTrue(SoulPersonaPolicy.reserved("notes/SOUL.md. "))
    }

    @Test fun approvalAndExecutionShareAnImmutableSnapshot() {
        val tool = WorkspaceWriteTool(workspace)
        val nested = mutableListOf("original")
        val args = mutableMapOf<String, Any?>("path" to "note.md", "content" to "approved", "labels" to nested)
        val executor = ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate { request ->
            args["content"] = "changed"; nested += "later"
            assertEquals("approved", request.call.arguments["content"])
            assertEquals(listOf("original"), request.call.arguments["labels"])
            ApprovalDecision.ALLOW_ONCE
        })
        assertEquals(ToolStatus.OK, executor.execute("run", ToolCall("id", tool.spec.name, args)).status)
        assertEquals("approved", Files.readString(workspace.resolve("note.md")))
    }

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
