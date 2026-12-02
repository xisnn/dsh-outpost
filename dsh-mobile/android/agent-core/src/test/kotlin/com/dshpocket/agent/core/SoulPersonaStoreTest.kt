package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class SoulPersonaStoreTest {
    @get:Rule val files = TemporaryFolder()
    @Test fun reopenReadsTheCompleteRevisionIncludingDisabledDraft() {
        val dir = files.newFolder().toPath()
        val store = SoulPersonaStore(dir)
        assertEquals(SoulPersonaStore.default(), store.read())
        val old = store.save(false, "  # 称呼\n搭子 🌿\n")
        assertEquals(old, SoulPersonaStore(dir).read())
        assertThrows(IllegalArgumentException::class.java) { store.save(true, "z".repeat(2501)) }
        assertEquals(old, store.read())
        assertEquals(listOf("SOUL.md"), dir.toFile().list()!!.toList())
    }
    @Test fun importIsBoundedAndRejectsInvalidUtf8() {
        assertEquals("你好", SoulPersonaStore.importMarkdown("\uFEFF你好".byteInputStream()))
        assertThrows(IllegalArgumentException::class.java) { SoulPersonaStore.importMarkdown("界".repeat(5000).byteInputStream()) }
        assertThrows(java.nio.charset.CharacterCodingException::class.java) { SoulPersonaStore.importMarkdown(byteArrayOf(0xff.toByte()).inputStream()) }
    }
    @Test fun bothWorkspaceResolversRejectReservedPaths() {
        val ws = Workspace(files.newFolder().toPath())
        Files.writeString(ws.root.resolve("SOUL.md"), "legacy workspace copy")
        for (path in listOf("SOUL.md", "x/Soul.md", "../persona/SOUL.md", "x\\SOUL.md")) {
            assertThrows(IllegalArgumentException::class.java) { ws.resolve(path) }
            assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolveOutbound(ws, path) }
            assertThrows(IllegalArgumentException::class.java) { OfficeFiles.textAppendPath(ws, path) }
        }
        assertEquals("legacy workspace copy", Files.readString(ws.root.resolve("SOUL.md")))
    }
}
