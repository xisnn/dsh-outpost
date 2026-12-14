package com.dshpocket.agent.core

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SkillPackageImporterTest {
    @Test
    fun previewsMarkdownAndZipPackagesWithAttachedFiles() {
        val importer = SkillPackageImporter()
        val markdown = skillMarkdown("review-notes")
        val single = importer.previewMarkdown(markdown.byteInput(), "SKILL.md")
        assertEquals("review-notes", single.slug)
        assertEquals("Review notes", single.description)
        assertEquals(setOf("SKILL.md"), single.files.keys)

        val zip = zipOf(
            "upload/review-notes/SKILL.md" to markdown.toByteArray(),
            "upload/review-notes/references/format.md" to "Use short sections.".toByteArray(),
            "upload/review-notes/scripts/check.py" to "print('ok')".toByteArray(),
            "upload/unrelated.txt" to "ignored by package selection".toByteArray(),
        )
        val packageResult = importer.previewZip(zip.byteInput())
        assertEquals(setOf("SKILL.md", "references/format.md", "scripts/check.py"), packageResult.files.keys)
        assertEquals("Use short sections.", packageResult.files.getValue("references/format.md").toString(Charsets.UTF_8))
        assertEquals("print('ok')", packageResult.files.getValue("scripts/check.py").toString(Charsets.UTF_8))
    }

    @Test
    fun rejectsUnsafeZipPathsLinksCorruptionAndExpandedBudget() {
        val importer = SkillPackageImporter()
        val markdown = skillMarkdown("safe-skill")

        val slip = zipOf("SKILL.md" to markdown.toByteArray(), "../outside.txt" to "harmless".toByteArray())
        assertFailureContains("SKILL_ARCHIVE_PATH_INVALID") { importer.previewZip(slip.byteInput()) }

        val symlink = zipOf("SKILL.md" to markdown.toByteArray(), "references/linked.md" to "local test target".toByteArray())
            .markFirstFileAsSymlink()
        assertFailureContains("SKILL_ARCHIVE_LINK_REJECTED") { importer.previewZip(symlink.byteInput()) }

        val crcFailure = zipOf("SKILL.md" to markdown.toByteArray()).corruptCentralCrc()
        assertFailureContains("SKILL_ARCHIVE_CRC_INVALID") { importer.previewZip(crcFailure.byteInput()) }

        val smallBudget = SkillPackageImporter(limits = SkillPackageImportLimits(
            maxArchiveBytes = 1024 * 1024,
            maxFileBytes = 128,
            maxExpandedBytes = 150,
            maxEntries = 8,
        ))
        val overBudget = zipOf(
            "SKILL.md" to skillMarkdown("budget-skill").toByteArray(),
            "references/extra.md" to "x".repeat(120).toByteArray(),
        )
        assertFailureContains("SKILL_EXPANDED_SIZE_LIMIT") { smallBudget.previewZip(overBudget.byteInput()) }
    }

    @Test
    fun resolvesRepositoryTreeAndRawLinksThroughConfiguredLoopbackEndpoints() {
        val files = linkedMapOf(
            "skills/brief/SKILL.md" to skillMarkdown("quick-brief").toByteArray(StandardCharsets.UTF_8),
            "skills/brief/references/terms.md" to "Keep the terms consistent.".toByteArray(StandardCharsets.UTF_8),
        )
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api") { exchange ->
            val path = exchange.requestURI.path
            val body = when {
                path == "/api/repos/example/demo" -> """{"default_branch":"main"}""".toByteArray()
                path == "/api/repos/example/demo/git/trees/main" -> treeJson(files)
                else -> ByteArray(0)
            }
            val status = if (body.isNotEmpty()) 200 else 404
            exchange.sendResponseHeaders(status, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/raw") { exchange ->
            val path = exchange.requestURI.path.removePrefix("/raw/example/demo/main/")
            val body = files[path]
            val status = if (body != null) 200 else 404
            exchange.sendResponseHeaders(status, (body?.size ?: 0).toLong())
            exchange.responseBody.use { if (body != null) it.write(body) }
        }
        server.start()
        try {
            val base = "http://127.0.0.1:${server.address.port}"
            val importer = SkillPackageImporter(endpoints = SkillPackageRemoteEndpoints("$base/api", "$base/raw"))
            val repository = importer.previewUrl("https://github.com/example/demo")
            val folder = importer.previewUrl("https://github.com/example/demo/tree/main/skills/brief")
            val raw = importer.previewUrl("https://raw.githubusercontent.com/example/demo/main/skills/brief/SKILL.md")

            for (result in listOf(repository, folder, raw)) {
                assertEquals("quick-brief", result.slug)
                assertEquals(setOf("SKILL.md", "references/terms.md"), result.files.keys)
            }
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun copiesVisibleSkillFilesIntoGuestAndSealsTheWholeGuestRoot() {
        val base = Files.createTempDirectory("skill-sandbox-mount-")
        val rootfs = Files.createDirectories(base.resolve("guest/rootfs"))
        assertTrue(SandboxPackPolicy.snapshotSkills(rootfs, listOf(
            SandboxSkillMount("quick-brief", mapOf(
                "SKILL.md" to skillMarkdown("quick-brief").toByteArray(StandardCharsets.UTF_8),
                "scripts/check.py" to "print('ok')".toByteArray(StandardCharsets.UTF_8),
            )),
        )))
        val guestScript = rootfs.resolve("skills/quick-brief/scripts/check.py")
        assertTrue(Files.isRegularFile(guestScript, LinkOption.NOFOLLOW_LINKS))
        assertTrue(guestScript.toFile().canExecute())
        if (Files.getFileStore(base).supportsFileAttributeView("posix")) {
            SandboxPackPolicy.sealGuestReadOnly(rootfs)
            for (path in listOf(rootfs, guestScript.parent, guestScript)) {
                assertTrue(Files.getPosixFilePermissions(path).none { it.name.endsWith("_WRITE") })
            }
            assertTrue(guestScript.toFile().canExecute())
        } else {
            assertFailureContains(SandboxPackPolicy.SANDBOX_POLICY_DENIED) { SandboxPackPolicy.sealGuestReadOnly(rootfs) }
        }

        val spec = SandboxPackPolicy.launchSpec(
            manifestForTest(), base.resolve("guest"), Files.createDirectories(base.resolve("workspace")),
            listOf("/bin/sh", "-c", "python3 /skills/quick-brief/scripts/check.py"), false,
            base.resolve("tmp"), readOnlyGuest = true,
        )
        assertTrue(spec.readOnlyGuest)
        assertTrue(spec.argv.contains("python3 /skills/quick-brief/scripts/check.py"))
    }

    @Test
    fun rejectsUnsafeSnapshotPathsBeforeCreatingGuestSnapshot() {
        val base = Files.createTempDirectory("skill-sandbox-link-")
        val rootfs = Files.createDirectories(base.resolve("guest/rootfs"))
        val error = runCatching {
            SandboxPackPolicy.snapshotSkills(rootfs, listOf(SandboxSkillMount("linked-skill", mapOf(
                "SKILL.md" to skillMarkdown("linked-skill").toByteArray(StandardCharsets.UTF_8),
                "references/../outside.md" to "safe test data".toByteArray(StandardCharsets.UTF_8),
            ))))
        }.exceptionOrNull()
        assertNotNull(error)
        assertFalse(Files.exists(rootfs.resolve("skills/linked-skill/references/outside.md"), LinkOption.NOFOLLOW_LINKS))
    }

    private fun treeJson(files: Map<String, ByteArray>): ByteArray {
        val nodes = linkedMapOf<String, TestTreeNode>()
        for ((path, bytes) in files) {
            nodes[path] = TestTreeNode("100644", "blob", gitBlobSha(bytes), bytes.size.toLong())
        }
        val directories = files.keys.flatMap { file ->
            val parents = mutableListOf<String>()
            var parent = file.substringBeforeLast('/', "")
            while (parent.isNotEmpty()) {
                parents += parent
                parent = parent.substringBeforeLast('/', "")
            }
            parents
        }.distinct().sortedByDescending { it.count { char -> char == '/' } }
        for (directory in directories) {
            nodes[directory] = TestTreeNode("040000", "tree", treeObjectSha(directory, nodes), null)
        }
        val rootSha = treeObjectSha("", nodes)
        val rows = nodes.toSortedMap().entries.joinToString(",") { (path, node) ->
            val size = node.size?.let { ",\"size\":$it" }.orEmpty()
            """{"path":"$path","mode":"${node.mode}","type":"${node.type}","sha":"${node.sha}"$size}"""
        }
        return """{"sha":"$rootSha","truncated":false,"tree":[$rows]}""".toByteArray()
    }

    private fun skillMarkdown(name: String) = """---
name: $name
description: Review notes
metadata:
  author: Cindy
---
Follow the instructions in this skill.
"""

    private fun gitBlobSha(bytes: ByteArray): String {
        return gitObjectSha("blob", bytes)
    }

    private fun treeObjectSha(directory: String, nodes: Map<String, TestTreeNode>): String {
        val children = nodes.filterKeys { it.substringBeforeLast('/', "") == directory }
            .toSortedMap(compareBy { path ->
                val node = nodes.getValue(path)
                path.substringAfterLast('/') + if (node.type == "tree") "/" else "\u0000"
            })
        val content = java.io.ByteArrayOutputStream()
        for ((path, node) in children) {
            content.write(node.mode.trimStart('0').toByteArray(StandardCharsets.US_ASCII))
            content.write(' '.code)
            content.write(path.substringAfterLast('/').toByteArray(StandardCharsets.UTF_8))
            content.write(0)
            content.write(node.sha.chunked(2).map { it.toInt(16).toByte() }.toByteArray())
        }
        return gitObjectSha("tree", content.toByteArray())
    }

    private fun gitObjectSha(type: String, content: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-1")
        digest.update("$type ${content.size}\u0000".toByteArray(StandardCharsets.US_ASCII))
        digest.update(content)
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun zipOf(vararg files: Pair<String, ByteArray>): ByteArray {
        val output = java.io.ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            for ((name, content) in files) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(content)
                zip.closeEntry()
            }
        }
        return output.toByteArray()
    }

    private fun ByteArray.markFirstFileAsSymlink(): ByteArray = copyOf().also { bytes ->
        val offset = centralDirectoryOffset(bytes)
        bytes[offset + 5] = 3
        bytes[offset + 40] = 0xed.toByte()
        bytes[offset + 41] = 0xa1.toByte()
    }

    private fun ByteArray.corruptCentralCrc(): ByteArray = copyOf().also { bytes ->
        val offset = centralDirectoryOffset(bytes)
        bytes[offset + 16] = (bytes[offset + 16].toInt() xor 1).toByte()
    }

    private fun centralDirectoryOffset(bytes: ByteArray): Int {
        for (index in 0..bytes.size - 46) {
            if (bytes[index] == 0x50.toByte() && bytes[index + 1] == 0x4b.toByte() &&
                bytes[index + 2] == 0x01.toByte() && bytes[index + 3] == 0x02.toByte()) return index
        }
        error("central directory missing")
    }

    private fun String.byteInput() = toByteArray(StandardCharsets.UTF_8).byteInput()
    private fun ByteArray.byteInput() = java.io.ByteArrayInputStream(this)

    private fun assertFailureContains(expected: String, action: () -> Unit) {
        val error = runCatching(action).exceptionOrNull()
        assertNotNull("expected $expected", error)
        assertTrue("expected $expected in ${error?.message}", error?.message.orEmpty().contains(expected))
    }

    private fun manifestForTest() = SandboxPackManifest(
        id = "test-pack",
        version = "1",
        abi = "x86_64",
        sha256 = "0".repeat(64),
        sizeBytes = 1,
    )

    private data class TestTreeNode(val mode: String, val type: String, val sha: String, val size: Long?)
}
