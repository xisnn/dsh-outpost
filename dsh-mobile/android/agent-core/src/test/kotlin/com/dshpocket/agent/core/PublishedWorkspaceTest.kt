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
}
