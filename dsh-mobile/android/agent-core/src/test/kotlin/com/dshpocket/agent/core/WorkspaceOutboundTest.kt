package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class WorkspaceOutboundTest {
    @get:Rule val files = TemporaryFolder()

    @Test
    fun appendCreatesParentsAndPreservesExactUtf8Bytes() {
        val workspace = Workspace(files.newFolder().toPath())
        val tool = WorkspaceAppendTool(workspace)
        val path = "notes/reading.md"
        assertEquals(ToolStatus.OK, tool.execute(append(path, "# 书单\n")).status)
        assertEquals(ToolStatus.OK, tool.execute(append(path, "- 第二篇\n")).status)
        assertEquals("# 书单\n- 第二篇\n", Files.readString(workspace.resolve(path)))
        assertEquals(workspace.resolve(path), OfficeFiles.resolveOutbound(workspace, path))
        assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, path) }
    }

    @Test
    fun appendEnforcesBothByteLimitsWithoutChangingTheFile() {
        val workspace = Workspace(files.newFolder().toPath())
        val tool = WorkspaceAppendTool(workspace)
        val path = "notes.TXT"
        assertThrows(IllegalArgumentException::class.java) { tool.execute(append(path, "文".repeat(11_000))) }
        assertThrows(IllegalArgumentException::class.java) { tool.execute(append(path, " \n")) }
        assertTrue(Files.notExists(workspace.resolve(path)))
        val block = "a".repeat(32 * 1024)
        repeat(8) { tool.execute(append(path, block)) }
        assertThrows(IllegalArgumentException::class.java) { tool.execute(append(path, "x")) }
        assertEquals(block.repeat(8), Files.readString(workspace.resolve(path)))
    }

    @Test
    fun appendAndOutboundRejectEscapesUnsupportedAndMissingFiles() {
        val workspace = Workspace(files.newFolder().toPath())
        val tool = WorkspaceAppendTool(workspace)
        for (path in listOf("../escape.md", "notes/../escape.md", "C:/notes.md", "notes\\..\\escape.md", "/notes.md", "bad.exe", ".", "")) {
            assertThrows(path, IllegalArgumentException::class.java) { tool.execute(append(path, "content")) }
            assertThrows(path, IllegalArgumentException::class.java) { OfficeFiles.resolveOutbound(workspace, path) }
        }
        Files.createDirectory(workspace.resolve("directory.md"))
        Files.createFile(workspace.resolve("empty.txt"))
        for (path in listOf("directory.md", "empty.txt", "missing.docx")) {
            assertThrows(path, IllegalArgumentException::class.java) { OfficeFiles.resolveOutbound(workspace, path) }
        }
        assertThrows(IllegalArgumentException::class.java) { tool.execute(append("directory.md", "content")) }
        for (extension in listOf("md", "txt", "docx", "xlsx", "pptx", "pdf")) {
            val file = workspace.resolve("sample.$extension")
            Files.writeString(file, "file bytes")
            assertEquals(file, OfficeFiles.resolveOutbound(workspace, file.fileName.toString()))
        }
    }

    @Test
    fun appendAndOutboundDoNotFollowRedirectedWorkspacePaths() {
        val workspace = Workspace(files.newFolder().toPath())
        val outside = files.newFolder().toPath()
        val original = Files.writeString(outside.resolve("sample.md"), "private")
        val link = workspace.root.resolve("link")
        if (java.io.File.separatorChar == '\\') {
            // Creating a junction does not require Windows Developer Mode.
            val process = ProcessBuilder("cmd.exe", "/d", "/c", "mklink", "/J", link.toString(), outside.toString())
                .redirectErrorStream(true).start()
            val output = process.inputStream.bufferedReader().use { it.readText() }
            assertEquals(output, 0, process.waitFor())
        } else {
            Files.createSymbolicLink(link, outside)
        }
        try {
            val tool = WorkspaceAppendTool(workspace)
            val path = "link/sample.md"
            assertThrows(IllegalArgumentException::class.java) { tool.execute(append(path, "new")) }
            assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolveOutbound(workspace, path) }
        } finally {
            Files.delete(link)
        }
        assertEquals("private", Files.readString(original))
    }

    private fun append(path: String, content: String) =
        ToolCall("note", "workspace_append", mapOf("path" to path, "content" to content))
}
