package com.dshpocket.agent.core

import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PublishedWorkspaceTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun publishedFilesAreVisibleToReadersAndAbsentFromTheGuest() {
        val published = Workspace(temporary.newFolder("published").toPath())
        val guest = Workspace(temporary.newFolder("guest").toPath(), published = published)
        val directory = Files.createDirectory(published.resolve("sandbox-outputs"))
        Files.write(directory.resolve("notes.txt"), "ordinary document".toByteArray())
        assertEquals(listOf("sandbox-outputs"), guest.list(".").map { it.fileName.toString() })
        assertEquals(listOf("notes.txt"), guest.list("./sandbox-outputs").map { it.fileName.toString() })
        val relative = "sandbox-outputs\\notes.txt"
        assertEquals("ordinary document", Files.readString(OfficeFiles.resolveOutbound(guest, relative)))
        assertSame(published, guest.storageForRead(relative))
        assertTrue(runCatching { guest.resolve(relative) }.isFailure)
        assertFalse(Files.exists(guest.root.resolve("sandbox-outputs")))
        val picture = directory.resolve("cloud.gif")
        Files.write(picture, "GIF89a".toByteArray())
        assertEquals(picture, MediaPipeline.source(guest, "sandbox-outputs/cloud.gif"))
    }

    @Test fun sameDirectoryPublicationKeepsOriginalReadableAndBlocksWorkspaceWrites() {
        val storage = Workspace(temporary.newFolder("shared").toPath())
        val workspace = Workspace(storage.root, published = storage)
        assertTrue(workspace.list(".").isEmpty())
        val snapshot = "sandbox-outputs/session/run/note.md"
        val original = storage.resolve(snapshot)
        Files.createDirectories(original.parent)
        Files.writeString(original, "The original note")
        assertEquals(listOf("sandbox-outputs"), workspace.list(".").map { it.fileName.toString() })
        val read = WorkspaceReadTool(workspace)
        val write = WorkspaceWriteTool(workspace)
        val append = WorkspaceAppendTool(workspace)
        assertEquals("The original note", read.execute(ToolCall("read", read.spec.name, mapOf("path" to snapshot))).content)
        val alias = "./sandbox-outputs/session/../session/run/note.md"
        val readOnly = "published outputs are read-only. To save a revision, choose a new filename in the workspace root, with no directory prefix."
        val originalWrite = ToolCall("overwrite", write.spec.name, mapOf("path" to alias, "content" to "Unexpected change"))
        assertEquals(readOnly, runCatching { write.prepareWrite(originalWrite) }.exceptionOrNull()?.message)
        assertEquals(readOnly, runCatching { write.execute(originalWrite) }.exceptionOrNull()?.message)
        val originalAppend = ToolCall("append", append.spec.name, mapOf("path" to snapshot, "content" to "Unexpected change"))
        assertEquals(readOnly, runCatching { append.execute(originalAppend) }.exceptionOrNull()?.message)
        val revision = ToolCall("revision", write.spec.name, mapOf("path" to "revised.md", "content" to "A revised note"))
        assertEquals(ToolStatus.OK, write.execute(revision).status)
        assertEquals("A revised note", Files.readString(workspace.resolve("revised.md")))
        assertEquals("The original note", Files.readString(original))
    }
}
