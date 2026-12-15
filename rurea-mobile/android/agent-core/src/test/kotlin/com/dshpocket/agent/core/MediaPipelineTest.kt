package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.nio.file.Files

class MediaPipelineTest {
    @Test fun pollingOwnsOneBudgetAndOrdinaryReadsStillRetry() {
        var clock = 0L
        var probes = 0
        var attempts = 0
        var ready = false
        val polling = object : DeadlinePollingTool {
            override val spec = ToolSpec("phone_wait_for", "wait")
            override val risk = ToolRisk.READ
            override fun execute(call: ToolCall): ToolOutput {
                attempts++
                val result = PhoneWait({ clock }, { clock += it }).await(
                    PhoneWait.Options(3, "done", null, false), { null }, {
                        if (++probes == 1) throw java.io.IOException("temporary")
                        PhoneWait.Screen(listOf(if (ready) "done" else "pending"), true, "fixture")
                    }, { null },
                )
                return ToolOutput(if (result.code == "TEXT_FOUND") ToolStatus.OK else ToolStatus.ERROR, result.code)
            }
        }
        var ordinaryAttempts = 0
        val ordinary = object : AgentTool {
            override val spec = ToolSpec("ordinary", "read")
            override val risk = ToolRisk.READ
            override fun execute(call: ToolCall) = if (++ordinaryAttempts == 1) ToolOutput(ToolStatus.ERROR, "timeout")
                else ToolOutput(ToolStatus.OK, "ok")
        }
        val executor = ActionExecutor(ToolRegistry(listOf(polling, ordinary)), ApprovalGate { ApprovalDecision.REJECT })
        assertEquals("TIMEOUT", executor.execute("run", ToolCall("1", polling.spec.name)).content)
        assertEquals(1, attempts)
        assertEquals(3000L, clock)
        assertEquals(10, probes)
        ready = true
        probes = 0
        assertEquals("TEXT_FOUND", executor.execute("run", ToolCall("2", polling.spec.name)).content)
        assertEquals(3300L, clock)
        assertEquals(ToolStatus.OK, executor.execute("run", ToolCall("3", ordinary.spec.name)).status)
        assertEquals(2, ordinaryAttempts)
    }

    @get:Rule val temporary = TemporaryFolder()
    private val file = MediaOutput("content://media/external/video/media/2", "out.mp4", "video/mp4", 42, 2_000)

    @Test
    fun outputMustBeNewVisibleFinishedAndNonempty() {
        assertTrue(file.isReady(MediaKind.VIDEO, 1_999, pending = false))
        assertTrue(file.isReady(MediaKind.ANY, 0, pending = false))
        assertFalse(file.isReady(MediaKind.VIDEO, 2_000, pending = false))
        assertFalse(file.isReady(MediaKind.IMAGE, 1_000, pending = false))
        assertFalse(file.isReady(MediaKind.VIDEO, 1_000, pending = true))
        assertFalse(file.isReady(MediaKind.VIDEO, 1_000, pending = false, trashed = true))
        assertFalse(file.copy(sizeBytes = 0).isReady(MediaKind.VIDEO, 1_000, pending = false))
        for (name in listOf(".pending-36-out.mp4", "out.mp4.pending", ".hidden.mp4")) {
            assertFalse(file.copy(name = name).isReady(MediaKind.VIDEO, 1_000, pending = false))
        }
        assertTrue(file.copy(name = "out.pdf", mime = "application/pdf").isReady(MediaKind.DOCUMENT, 0, pending = false))
    }

    @Test
    fun exportRequiresSafeWorkspaceMediaPathAndPositiveBoundedSize() {
        val ws = Workspace(temporary.root.toPath())
        val input = Files.write(ws.root.resolve("clip.MOV"), byteArrayOf(0, 0, 0, 16) + "ftypqt  ".toByteArray())
        assertEquals(input, MediaPipeline.source(ws, "clip.MOV"))
        assertEquals("video/quicktime", MediaPipeline.mime("clip.MOV"))
        for (extension in listOf("mp4", "jpg", "png", "webp", "mp3", "m4a", "wav")) {
            assertNotNull(MediaPipeline.mime("test." + extension))
        }
        Files.createFile(ws.root.resolve("empty.mp4"))
        Files.write(ws.root.resolve("renamed.mp4"), "not a video".toByteArray())
        for (path in listOf("/clip.MOV", "../clip.MOV", "child/../clip.MOV", "C:clip.MOV", "clip.exe", "empty.mp4", "missing.mp4", "renamed.mp4")) {
            assertThrows(IllegalArgumentException::class.java) { MediaPipeline.source(ws, path) }
        }
        java.io.RandomAccessFile(ws.root.resolve("large.mp4").toFile(), "rw").use { it.setLength(MediaPipeline.MAX_BYTES + 1) }
        assertThrows(IllegalArgumentException::class.java) { MediaPipeline.source(ws, "large.mp4") }
    }

    @Test
    fun importUsesSafeLeafAndChecksActualByteCountAndCancellation() {
        assertEquals("成片.mp4", MediaPipeline.importName("成片.mp4"))
        for (name in listOf("../video.mp4", "/video.mp4", ".pending", ".", "file:video.mp4", "", "a".repeat(121))) {
            assertThrows(IllegalArgumentException::class.java) { MediaPipeline.importName(name) }
        }
        val bytes = byteArrayOf(1, 2, 3)
        val output = ByteArrayOutputStream()
        assertEquals(3L, MediaPipeline.copy(bytes.inputStream(), output, 3))
        assertArrayEquals(bytes, output.toByteArray())
        assertThrows(IllegalArgumentException::class.java) { MediaPipeline.copy(bytes.inputStream(), ByteArrayOutputStream(), 2) }
        assertThrows(IllegalArgumentException::class.java) { MediaPipeline.copy(byteArrayOf().inputStream(), ByteArrayOutputStream()) }
        assertThrows(InterruptedException::class.java) {
            MediaPipeline.copy(bytes.inputStream(), ByteArrayOutputStream(), cancelled = { true })
        }
    }

    @Test
    fun waitReturnsOnTextOrKnownDisappearanceEvenWhenMediaIsRequested() {
        var elapsed = 0L
        val wait = PhoneWait({ elapsed }, { elapsed += it })
        val visible = PhoneWait.Screen(listOf("Export in progress"), true, "studio")
        val finished = PhoneWait.Screen(listOf("Export complete"), true, "studio")
        val appeared = wait.await(PhoneWait.Options(3, "complete", null, true), { null },
            { if (elapsed == 0L) visible else finished }, { null })
        assertEquals("TEXT_FOUND", appeared.code)
        assertEquals(300L, appeared.elapsedMs)
        elapsed = 0L
        val gone = wait.await(PhoneWait.Options(3, null, "in progress", false), { null }, {
            when (elapsed) {
                0L -> visible
                300L -> finished.copy(complete = false)
                else -> finished
            }
        }, { null })
        assertEquals("TEXT_GONE", gone.code)
        assertEquals(600L, gone.elapsedMs)
    }

    @Test
    fun waitRequiresTwoConsistentMediaObservationsAndReturnsLastScreenOnTimeout() {
        var elapsed = 0L
        val wait = PhoneWait({ elapsed }, { elapsed += it })
        val screen = PhoneWait.Screen(listOf("Rendering"), true, "studio")
        val stable = wait.await(PhoneWait.Options(3, null, null, true), { null }, { screen }, {
            if (elapsed < 300L) file.copy(sizeBytes = 1) else file
        })
        assertEquals("NEW_MEDIA", stable.code)
        assertEquals(file, stable.media)
        assertEquals(600L, stable.elapsedMs)
        val timeout = wait.await(PhoneWait.Options(3, "Saved", null, false), { null }, { screen }, { null })
        assertEquals("TIMEOUT", timeout.code)
        assertEquals(3_000L, timeout.elapsedMs)
        assertEquals(screen, timeout.screen)
    }

    @Test
    fun waitChecksStopAndDisplayLossBetweenPollsAndHandlesInterruption() {
        for (code in listOf("CANCELLED", "BACKGROUND_DISPLAY_LOST")) {
            var elapsed = 0L
            val wait = PhoneWait({ elapsed }, { elapsed += it })
            val result = wait.await(PhoneWait.Options(60, "saved", null, false),
                { code.takeIf { elapsed >= 50 } }, { null }, { null })
            assertEquals(code, result.code)
            assertEquals(50L, result.elapsedMs)
        }
        try {
            val interrupted = PhoneWait({ 0L }, { throw InterruptedException() })
                .await(PhoneWait.Options(60, "Saved", null, false), { null }, { null }, { null })
            assertEquals("CANCELLED", interrupted.code)
            assertTrue(Thread.currentThread().isInterrupted)
        } finally {
            Thread.interrupted()
        }
        for (seconds in listOf(2L, 61L)) {
            assertThrows(IllegalArgumentException::class.java) { PhoneWait.Options(seconds, "done", null, false) }
        }
    }
}
