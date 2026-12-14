package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VideoInspectPolicyTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun whitelistCoversSixSupportedVideoFormatsAndRejectsOthers() {
        for (ext in listOf("mp4", "mov", "m4v", "webm", "mkv", "3gp")) {
            assertTrue(VideoInspectPolicy.isVideoExtension(ext))
            assertTrue(VideoInspectPolicy.isVideoPath("uploads/clip.$ext"))
            assertNotNull(VideoInspectPolicy.mimeForPath("uploads/clip.$ext"))
        }
        for (bad in listOf("uploads/photo.jpg", "uploads/doc.pdf", "uploads/note.txt", "uploads/archive.zip")) {
            assertFalse(VideoInspectPolicy.isVideoPath(bad))
        }
    }

    @Test fun sampleTimestampsAvoidBlackEdgeFramesAndClampRange() {
        // Single frame picks exact midpoint
        val single = VideoInspectPolicy.sampleTimestampsUs(durationMs = 20_000L, frames = 1)
        assertEquals(1, single.size)
        assertEquals(10_000_000L, single.single().timestampUs)
        assertEquals("00:10", single.single().label)

        // Multi-frame spans [5%, 95%] evenly
        val six = VideoInspectPolicy.sampleTimestampsUs(durationMs = 100_000L, frames = 6)
        assertEquals(6, six.size)
        assertEquals(5_000_000L, six.first().timestampUs)
        assertEquals(95_000_000L, six.last().timestampUs)
        assertEquals("00:05", six.first().label)
        assertEquals("01:35", six.last().label)
        assertTrue(six.zipWithNext().all { (a, b) -> a.timestampUs < b.timestampUs })

        // Range clamping to [0, durationSec]
        val zoomed = VideoInspectPolicy.sampleTimestampsUs(durationMs = 60_000L, frames = 4, startSec = 10.0, endSec = 120.0)
        assertEquals(4, zoomed.size)
        assertTrue(zoomed.first().timestampUs > 10_000_000L)
        assertTrue(zoomed.last().timestampUs < 60_000_000L)

        // Zero-duration fallback
        val zero = VideoInspectPolicy.sampleTimestampsUs(durationMs = 0L, frames = 6)
        assertEquals(1, zero.size)
        assertEquals(0L, zero.single().timestampUs)
        assertEquals("00:00", zero.single().label)
    }

    @Test fun parseArgumentsEnforcesBoundsAndSecurityChecks() {
        val valid = VideoInspectPolicy.parseArguments(
            mapOf("path" to "uploads/demo.mp4", "frames" to 8, "start_sec" to 2.5, "end_sec" to 12.5),
        )
        assertEquals("uploads/demo.mp4", valid.relativePath)
        assertEquals(8, valid.frames)
        assertEquals(2.5, valid.startSec!!, 0.001)
        assertEquals(12.5, valid.endSec!!, 0.001)

        val defaultFrames = VideoInspectPolicy.parseArguments(mapOf("path" to "uploads/clip.mov"))
        assertEquals(VideoInspectPolicy.DEFAULT_FRAMES, defaultFrames.frames)

        for (bad in listOf(
            mapOf("path" to "../secret.mp4"),
            mapOf("path" to "/etc/passwd.mp4"),
            mapOf("path" to "uploads\\win.mp4"),
            mapOf("path" to "SOUL.md"),
            mapOf("path" to "uploads/doc.pdf"),
            mapOf("path" to "uploads/demo.mp4", "frames" to 0),
            mapOf("path" to "uploads/demo.mp4", "frames" to 13),
            mapOf("path" to "uploads/demo.mp4", "start_sec" to -1.0),
            mapOf("path" to "uploads/demo.mp4", "start_sec" to 20.0, "end_sec" to 10.0),
        )) {
            assertTrue("Expected failure for $bad", runCatching { VideoInspectPolicy.parseArguments(bad) }.isFailure)
        }
    }

    @Test fun videoInspectToolIsReadOnlyAutonomousAndPackScopedForPromptCache() {
        val workspace = Workspace(temp.newFolder("ws-vid").toPath())
        val mp4 = workspace.resolve("uploads/sample.mp4").toFile().apply { parentFile.mkdirs() }
        mp4.writeBytes(byteArrayOf(0, 0, 0, 24, 'f'.code.toByte(), 't'.code.toByte(), 'y'.code.toByte(), 'p'.code.toByte()))

        val frame = ModelImagePart("image/jpeg", "AQID")
        val videoTool = VideoInspectTool(workspace) { _, params ->
            val samples = VideoInspectPolicy.sampleTimestampsUs(30_000L, params.frames, params.startSec, params.endSec)
            val meta = VideoInspectPolicy.VideoMetadata(params.relativePath, mp4.length(), 30_000L, 1920, 1080, 90, true)
            ToolOutput(
                ToolStatus.OK,
                VideoInspectPolicy.formatSummary(meta, samples, samples.size, params.startSec, params.endSec),
                List(samples.size) { frame },
            )
        }
        assertEquals(ToolRisk.READ, videoTool.risk)
        assertEquals("media", ToolPacks.owner(videoTool.spec.name))

        // Verify Prompt Cache prefix invariance: video_inspect stays hidden until media pack is mounted
        val baseRead = WorkspaceReadTool(workspace)
        var mounted = emptyList<String>()
        val packs = SessionToolPacks(
            listOf(baseRead, videoTool),
            selection = { PackSelection(emptyMap(), mounted) },
            change = { p, add -> mounted = if (add) (mounted + p).distinct() else mounted - p; PackSelection(emptyMap(), mounted) },
        )
        val registry = ToolRegistry(listOf(baseRead, videoTool) + packs.controls(), packs)
        val executor = ActionExecutor(registry, ApprovalGate { error("READ video_inspect must never request approval") })
        assertFalse(registry.specs.any { it.name == "video_inspect" })
        assertEquals(ToolStatus.DENIED, executor.execute("r1", ToolCall("c0", "video_inspect", mapOf("path" to "uploads/sample.mp4"))).status)

        assertEquals(ToolStatus.OK, executor.execute("r1", ToolCall("m1", "use_pack", mapOf("pack" to "media"))).status)
        assertTrue(registry.specs.any { it.name == "video_inspect" })

        // Verify AgentLoop preserves all 6 video frames without clipping to 4
        var step = 0
        var deliveredImages = 0
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply = when (step++) {
                0 -> ModelReply.Calls(listOf(ToolCall("v1", "video_inspect", mapOf("path" to "uploads/sample.mp4", "frames" to 6))))
                else -> {
                    deliveredImages = request.messages.filterIsInstance<AgentMessage.Tool>().single().images.size
                    ModelReply.Text("已看懂全部 6 帧关键画面。")
                }
            }
        }
        val runResult = AgentLoop(model, executor, MemoryRunStore()).run(RunSpec("r-vid", "看看这个视频"))
        assertEquals(RunPhase.COMPLETED, runResult.phase)
        assertEquals(6, deliveredImages)
        assertTrue(runResult.toolResults.single().content.contains("1080x1920"))
        assertTrue(runResult.toolResults.single().content.contains("Audio track: yes"))
    }
}
