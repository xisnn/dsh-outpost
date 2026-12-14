package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.attribute.BasicFileAttributes
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class AttachmentStorageTest {
    @Rule
    @JvmField
    val temporary = TemporaryFolder()

    private val attachments by lazy { temporary.newFolder("attachments") }
    private val workspace by lazy { Workspace(temporary.newFolder("workspace").toPath()) }
    private val copies by lazy { AttachmentWorkspaceCopies(workspace, attachments) }

    private data class Attachment(val id: String, val original: File, val workspacePath: String)

    private fun stage(session: File, name: String, text: String, storage: AttachmentWorkspaceCopies = copies): Attachment = storage.stageBatch(session) { newId ->
        val id = newId()
        val original = File(session, "${id}_$name").apply { writeText(text) }
        Attachment(id, original, storage.upload(session, id, name, original))
    }

    private fun workspaceFile(path: String): File = workspace.resolve(path).toFile()

    @Test
    fun `attachments stage when the filesystem disallows hard links`() {
        val storage = AttachmentWorkspaceCopies(workspace, attachments) { destination, _ ->
            throw FileSystemException(destination.toString(), null, "Operation not permitted")
        }
        val session = File(attachments, "session")
        val owned = stage(session, "video.mp4", "attachment bytes", storage)
        val replaced = stage(session, "video.mp4", "same bytes", storage)
        val upload = workspaceFile(owned.workspacePath)
        val replacement = workspaceFile(replaced.workspacePath).toPath()
        assertEquals("uploads/video.mp4", owned.workspacePath)
        assertTrue(owned.workspacePath != replaced.workspacePath)
        assertEquals("attachment bytes", upload.readText())
        val identityAvailable = Files.readAttributes(upload.toPath(), BasicFileAttributes::class.java).fileKey() != null
        StorageMigrator.atomicWriteBytes(replacement, "same bytes".toByteArray())

        AttachmentWorkspaceCopies(workspace, attachments).deleteSessionAttachments(session, emptySet(), emptySet())

        assertEquals(!identityAvailable, upload.exists())
        assertEquals("same bytes", Files.readString(replacement))
        assertFalse(owned.original.exists())
        assertFalse(replaced.original.exists())
    }

    @Test
    fun `discard removes owned upload, generated mirror and local copies after reopening`() {
        val session = File(attachments, "session")
        val attachment = stage(session, "report.docx", "document")
        val model = File(session, "model_${attachment.id}.jpg").apply { writeText("model") }
        val mirror = workspaceFile("${attachment.workspacePath}.txt")
        assertEquals("uploads/report.docx", attachment.workspacePath)
        copies.mirror(session, attachment.id, attachment.workspacePath, ".txt", "extracted".toByteArray())
        assertEquals("extracted", mirror.readText())

        val reopened = AttachmentWorkspaceCopies(workspace, attachments)
        assertTrue(reopened.removeAttachment(attachment.id))
        assertFalse(reopened.removeAttachment(attachment.id))
        assertFalse(model.exists())
        assertFalse(attachment.original.exists())
        assertFalse(workspaceFile(attachment.workspacePath).exists())
        assertFalse(mirror.exists())
    }

    @Test
    fun `cleanup preserves user replacements even with identical bytes and preserves in-place edits`() {
        val session = File(attachments, "session")
        val replaced = stage(session, "one.txt", "same bytes")
        val edited = stage(session, "two.txt", "old bytes")
        StorageMigrator.atomicWriteBytes(workspace.resolve(replaced.workspacePath), "same bytes".toByteArray())
        workspaceFile(edited.workspacePath).writeText("new bytes")

        copies.deleteSessionAttachments(session, emptySet(), emptySet())

        assertEquals("same bytes", workspaceFile(replaced.workspacePath).readText())
        assertEquals("new bytes", workspaceFile(edited.workspacePath).readText())
        assertFalse(replaced.original.exists())
        assertFalse(edited.original.exists())
    }

    @Test
    fun `legacy files with matching names and bytes stay in workspace`() {
        val session = File(attachments, "legacy").apply { mkdirs() }
        val id = "att-000000000001"
        val original = File(session, "${id}_report.docx").apply { writeText("document") }
        val upload = workspaceFile("uploads/report.docx").apply {
            parentFile.mkdirs()
            writeText("document")
        }
        val mirror = workspaceFile("uploads/report.docx.txt").apply { writeText("older extraction") }
        copies.mirror(session, id, "uploads/report.docx", ".txt", "new extraction".toByteArray())

        copies.deleteSessionAttachments(session, setOf(id), emptySet())

        assertFalse(original.exists())
        assertEquals("document", upload.readText())
        assertEquals("older extraction", mirror.readText())
    }

    @Test
    fun `mirrors preserve existing user files and replacements on extraction retries`() {
        val session = File(attachments, "session")
        val doc = stage(session, "report.docx", "document")
        val sheet = stage(session, "table.xlsx", "sheet")
        val docMirror = workspaceFile("uploads/report.docx.txt").apply { writeText("user text") }
        val sheetMirror = workspaceFile("uploads/table.xlsx.tsv")
        copies.mirror(session, doc.id, doc.workspacePath, ".txt", "extraction".toByteArray())
        copies.mirror(session, sheet.id, sheet.workspacePath, ".tsv", "first".toByteArray())
        assertEquals("first", sheetMirror.readText())
        StorageMigrator.atomicWriteBytes(sheetMirror.toPath(), "user table".toByteArray())
        copies.mirror(session, sheet.id, sheet.workspacePath, ".tsv", "retry".toByteArray())
        copies.deleteSessionAttachments(session, emptySet(), emptySet())

        assertEquals("user text", docMirror.readText())
        assertEquals("user table", sheetMirror.readText())
        assertFalse(workspaceFile(doc.workspacePath).exists())
        assertFalse(workspaceFile(sheet.workspacePath).exists())
    }

    @Test
    fun `session cleanup honors remaining references and can clean a draft staged elsewhere`() {
        val first = File(attachments, "first")
        val second = File(attachments, "second")
        val shared = stage(first, "shared.txt", "shared")
        val onlyFirst = stage(first, "first.txt", "first")
        val onlySecond = stage(second, "second.txt", "second")

        copies.deleteSessionAttachments(first, setOf(onlyFirst.id), setOf(shared.id, onlySecond.id))
        assertFalse(onlyFirst.original.exists())
        assertFalse(workspaceFile(onlyFirst.workspacePath).exists())
        assertTrue(shared.original.isFile)
        assertTrue(workspaceFile(shared.workspacePath).isFile)
        assertTrue(onlySecond.original.isFile)

        copies.deleteSessionAttachments(second, setOf(shared.id, onlySecond.id), emptySet())
        assertFalse(shared.original.exists())
        assertFalse(workspaceFile(shared.workspacePath).exists())
        assertFalse(onlySecond.original.exists())
        assertFalse(workspaceFile(onlySecond.workspacePath).exists())
    }

    @Test
    fun `failed batch rolls back completed and partial items and can retry the same names`() {
        val session = File(attachments, "session")
        val earlier = stage(session, "earlier.txt", "keep")
        val userFile = workspaceFile("uploads/user.txt").apply { writeText("user") }
        val error = assertThrows(IOException::class.java) {
            copies.stageBatch(session) { newId ->
                val first = newId()
                val source = File(session, "${first}_failed.txt").apply { writeText("complete") }
                File(session, "model_$first.jpg").writeText("model")
                copies.upload(session, first, "failed.txt", source)
                val second = newId()
                File(session, "${second}_partial.txt").writeText("partial")
                throw IOException("source stream failed")
            }
        }
        assertEquals("source stream failed", error.message)
        assertEquals(listOf(earlier.original.name), session.listFiles().orEmpty().filter { it.isFile }.map { it.name })
        assertEquals(setOf("earlier.txt", "user.txt"), userFile.parentFile.list().orEmpty().toSet())
        assertEquals("uploads/failed.txt", stage(session, "failed.txt", "retry").workspacePath)
    }

    @Test
    fun `concurrent uploads sharing a name own distinct copies and leave a user file intact`() {
        val originalName = workspaceFile("uploads/shared.txt").apply {
            parentFile.mkdirs()
            writeText("user")
        }
        val start = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(2)
        try {
            val futures = (1..2).map { index ->
                executor.submit(Callable {
                    assertTrue(start.await(5, TimeUnit.SECONDS))
                    stage(File(attachments, "session-$index"), "shared.txt", "upload $index")
                })
            }
            start.countDown()
            val (first, second) = futures.map { it.get(5, TimeUnit.SECONDS) }
            assertTrue(first.workspacePath != second.workspacePath)
            assertEquals("upload 1", workspaceFile(first.workspacePath).readText())
            assertEquals("upload 2", workspaceFile(second.workspacePath).readText())
            assertTrue(copies.removeAttachment(first.id))
            assertEquals("upload 2", workspaceFile(second.workspacePath).readText())
            assertEquals("user", originalName.readText())
        } finally {
            executor.shutdownNow()
        }
    }

    private fun key(index: Int): String = "%020x".format(index)

    private fun cachePage(cache: PdfPreviewCache, index: Int, bytes: Int = 1): File = cache.useEntry(key(index)) { dir ->
        File(dir, "page_1.jpg").also { page ->
            if (!page.exists()) cache.writePage(page) { it.write(ByteArray(bytes)) }
        }
    }

    @Test
    fun `preview cache evicts the least recently used entry across cache instances`() {
        val root = temporary.newFolder("pdf-cache")
        val unrelated = File(root, "other").apply { mkdir() }
        val cache = PdfPreviewCache(root, maxEntries = 2, maxBytes = 100)
        val first = cachePage(cache, 1)
        val second = cachePage(cache, 2)
        assertEquals(first, cachePage(cache, 1))

        val reopened = PdfPreviewCache(root, maxEntries = 2, maxBytes = 100)
        val newest = cachePage(reopened, 3)
        assertTrue(first.isFile)
        assertFalse(second.exists())
        assertTrue(newest.isFile)
        assertTrue(unrelated.isDirectory)
    }

    @Test
    fun `preview byte cap evicts old sets without invalidating returned pages`() {
        val cache = PdfPreviewCache(temporary.newFolder("pdf-cache"), maxEntries = 10, maxBytes = 5)
        val first = cachePage(cache, 1, 3)
        val second = cachePage(cache, 2, 3)
        assertFalse(first.exists())
        assertEquals(3L, second.length())

        val large = cache.useEntry(key(3)) { dir ->
            (1..2).map { index ->
                File(dir, "page_$index.jpg").also { page -> cache.writePage(page) { it.write(ByteArray(4)) } }
            }
        }
        assertFalse(second.exists())
        assertTrue(large.all { it.isFile && it.length() == 4L })
        assertTrue(cachePage(cache, 4).isFile)
        assertTrue(large.none { it.exists() })
    }

    @Test
    fun `preview write failure preserves prior page and discards a failed new entry`() {
        val root = temporary.newFolder("pdf-cache")
        val cache = PdfPreviewCache(root, maxEntries = 1)
        val prior = cachePage(cache, 1, 3)
        assertThrows(IOException::class.java) {
            cache.useEntry(key(1)) {
                cache.writePage(prior) { out ->
                    out.write(1)
                    throw IOException("encoding failed")
                }
            }
        }
        assertEquals(3L, prior.length())
        assertEquals(listOf(prior.name), prior.parentFile.list().orEmpty().toList())
        assertThrows(IOException::class.java) {
            cache.useEntry(key(2)) { dir ->
                cache.writePage(File(dir, "page_1.jpg")) { it.write(1) }
                throw IOException("next page failed")
            }
        }
        assertTrue(prior.isFile)
        assertFalse(File(root, key(2)).exists())
    }
}
