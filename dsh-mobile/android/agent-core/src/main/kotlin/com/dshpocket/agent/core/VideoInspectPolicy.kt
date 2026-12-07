package com.dshpocket.agent.core

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.util.Locale
import kotlin.math.roundToLong

/**
 * Pure JVM contract, validation, and deterministic keyframe sampling policy for native local video inspection.
 */
object VideoInspectPolicy {
    val EXTENSIONS = setOf("mp4", "mov", "m4v", "webm", "mkv", "3gp")

    val MIME_BY_EXTENSION = mapOf(
        "mp4" to "video/mp4",
        "mov" to "video/quicktime",
        "m4v" to "video/x-m4v",
        "webm" to "video/webm",
        "mkv" to "video/x-matroska",
        "3gp" to "video/3gpp",
    )

    const val DEFAULT_FRAMES = 6
    const val MIN_FRAMES = 1
    const val MAX_FRAMES = 12
    const val MAX_BYTES = MediaPipeline.MAX_BYTES
    const val MAX_FRAME_SIDE_PX = 1024
    const val DEFAULT_JPEG_QUALITY = 80
    const val COMPACT_JPEG_QUALITY = 68
    const val MAX_TOTAL_JPEG_BYTES = 4 * 1024 * 1024

    data class RequestParams(
        val relativePath: String,
        val frames: Int = DEFAULT_FRAMES,
        val startSec: Double? = null,
        val endSec: Double? = null,
    )

    data class SamplePoint(
        val index: Int,
        val timestampUs: Long,
        val label: String,
    )

    data class VideoMetadata(
        val relativePath: String,
        val sizeBytes: Long,
        val durationMs: Long,
        val width: Int? = null,
        val height: Int? = null,
        val rotation: Int = 0,
        val hasAudio: Boolean = false,
    ) {
        val displayWidth: Int?
            get() = if (rotation % 180 == 90 || rotation % 180 == -90) height else width

        val displayHeight: Int?
            get() = if (rotation % 180 == 90 || rotation % 180 == -90) width else height
    }

    fun extensionOf(path: String?): String =
        path?.substringAfterLast('/')?.substringAfterLast('\\')
            ?.substringAfterLast('.', "")
            ?.lowercase(Locale.ROOT)
            .orEmpty()

    fun isVideoExtension(ext: String?): Boolean =
        ext?.trim()?.lowercase(Locale.ROOT) in EXTENSIONS

    fun isVideoPath(path: String?): Boolean =
        isVideoExtension(extensionOf(path))

    fun isVideoMime(mime: String?): Boolean =
        mime?.trim()?.lowercase(Locale.ROOT)?.startsWith("video/") == true

    fun mimeForPath(path: String?): String? =
        MIME_BY_EXTENSION[extensionOf(path)]

    fun parseArguments(arguments: Map<String, Any?>): RequestParams {
        val rawPath = (arguments["path"] as? String)?.trim().orEmpty()
        require(rawPath.isNotEmpty()) { "path is required" }
        require(rawPath.split('/').none { it == ".." } && '\\' !in rawPath && ':' !in rawPath && !rawPath.startsWith("/")) {
            "invalid workspace path"
        }
        SoulPersonaPolicy.checkPath(rawPath)
        require(isVideoPath(rawPath)) {
            "unsupported video format; supported: ${EXTENSIONS.sorted().joinToString(", ")}"
        }

        val frames = parseOptionalInt(arguments["frames"]) ?: DEFAULT_FRAMES
        require(frames in MIN_FRAMES..MAX_FRAMES) {
            "frames must be between $MIN_FRAMES and $MAX_FRAMES"
        }

        val startSec = parseOptionalDouble(arguments["start_sec"], "start_sec")
        val endSec = parseOptionalDouble(arguments["end_sec"], "end_sec")
        if (startSec != null) require(startSec >= 0.0) { "start_sec must be >= 0" }
        if (endSec != null) require(endSec >= 0.0) { "end_sec must be >= 0" }
        if (startSec != null && endSec != null) {
            require(endSec >= startSec) { "end_sec must be >= start_sec" }
        }
        return RequestParams(
            relativePath = rawPath,
            frames = frames,
            startSec = startSec,
            endSec = endSec,
        )
    }

    fun resolveWorkspaceVideo(workspace: Workspace, relativePath: String): Path {
        require(relativePath.isNotBlank()) { "path is required" }
        require(relativePath.split('/').none { it == ".." } && '\\' !in relativePath && ':' !in relativePath && !relativePath.startsWith("/")) {
            "invalid workspace path"
        }
        SoulPersonaPolicy.checkPath(relativePath)
        require(isVideoPath(relativePath)) {
            "unsupported video format; supported: ${EXTENSIONS.sorted().joinToString(", ")}"
        }
        val file = workspace.storageForRead(relativePath).resolve(relativePath)
        require(Files.isRegularFile(file, NOFOLLOW_LINKS)) { "video file not found: $relativePath" }
        val size = Files.size(file)
        require(size in 1L..MAX_BYTES) {
            "video file must be between 1 byte and ${MAX_BYTES / (1024 * 1024)} MiB"
        }
        return file
    }

    /**
     * Deterministically computes ascending keyframe sampling timestamps in microseconds.
     *
     * - Clamps `startSec` / `endSec` into `[0, durationSec]`.
     * - For a single frame, samples the midpoint of the effective range (avoiding opening/closing black frames).
     * - For multiple frames, distributes evenly across `[5%, 95%]` of the effective range.
     */
    fun sampleTimestampsUs(
        durationMs: Long,
        frames: Int = DEFAULT_FRAMES,
        startSec: Double? = null,
        endSec: Double? = null,
    ): List<SamplePoint> {
        require(frames in MIN_FRAMES..MAX_FRAMES) { "frames must be in $MIN_FRAMES..$MAX_FRAMES" }
        if (durationMs <= 0L) {
            return listOf(SamplePoint(1, 0L, formatTimestamp(0L)))
        }
        val durationSec = durationMs / 1000.0
        val clampedStart = (startSec ?: 0.0).coerceIn(0.0, durationSec)
        val clampedEnd = (endSec ?: durationSec).coerceIn(clampedStart, durationSec)
        val startUs = (clampedStart * 1_000_000.0).roundToLong().coerceIn(0L, durationMs * 1_000L)
        val endUs = (clampedEnd * 1_000_000.0).roundToLong().coerceIn(startUs, durationMs * 1_000L)
        val spanUs = endUs - startUs

        if (frames == 1 || spanUs <= 0L) {
            val midUs = startUs + spanUs / 2L
            return listOf(SamplePoint(1, midUs, formatTimestamp(midUs / 1_000L)))
        }

        val marginUs = (spanUs * 0.05).roundToLong()
        val firstUs = (startUs + marginUs).coerceAtMost(endUs)
        val lastUs = (endUs - marginUs).coerceAtLeast(firstUs)
        val effectiveSpan = lastUs - firstUs

        val points = mutableListOf<SamplePoint>()
        var lastTimestampUs = -1L
        for (i in 0 until frames) {
            val tsUs = if (effectiveSpan <= 0L) {
                firstUs
            } else {
                firstUs + ((effectiveSpan.toDouble() * i) / (frames - 1)).roundToLong()
            }
            if (tsUs != lastTimestampUs) {
                points += SamplePoint(points.size + 1, tsUs, formatTimestamp(tsUs / 1_000L))
                lastTimestampUs = tsUs
            }
        }
        return points
    }

    fun formatTimestamp(ms: Long): String {
        val totalSec = (ms.coerceAtLeast(0L) / 1000L)
        val hours = totalSec / 3600L
        val minutes = (totalSec % 3600L) / 60L
        val seconds = totalSec % 60L
        return if (hours > 0L) {
            String.format(Locale.US, "%d:%02d:%02d", hours, minutes, seconds)
        } else {
            String.format(Locale.US, "%02d:%02d", minutes, seconds)
        }
    }

    fun formatSummary(
        meta: VideoMetadata,
        samples: List<SamplePoint>,
        extractedCount: Int,
        startSec: Double? = null,
        endSec: Double? = null,
    ): String {
        val durationLabel = formatTimestamp(meta.durationMs)
        val durationSecStr = String.format(Locale.US, "%.1fs", meta.durationMs.coerceAtLeast(0L) / 1000.0)
        val dims = if (meta.displayWidth != null && meta.displayHeight != null) {
            "${meta.displayWidth}x${meta.displayHeight}"
        } else {
            "unknown"
        }
        val sizeStr = formatBytes(meta.sizeBytes)
        val audioStr = if (meta.hasAudio) "yes" else "no"
        val rangeLine = if (startSec != null || endSec != null) {
            val s = formatTimestamp(((startSec ?: 0.0) * 1000.0).roundToLong())
            val e = formatTimestamp(((endSec ?: (meta.durationMs / 1000.0)) * 1000.0).roundToLong())
            "\nRange: $s - $e"
        } else {
            ""
        }
        val sampleLines = samples.take(extractedCount).joinToString("\n") { pt ->
            "  - Frame ${pt.index}: ${pt.label} (${pt.timestampUs / 1000L}ms)"
        }
        return buildString {
            append("Inspected workspace video '${meta.relativePath}' ($sizeStr).\n")
            append("Duration: $durationLabel ($durationSecStr) | Resolution: $dims | Rotation: ${meta.rotation}° | Audio track: $audioStr")
            append(rangeLine)
            append("\nExtracted $extractedCount keyframe(s) in chronological order:\n")
            append(sampleLines)
            append("\nTip: To examine a specific segment more closely, mount pack 'media' via use_pack(\"media\") and call video_inspect(path, start_sec, end_sec, frames=1..12).")
        }
    }

    private fun formatBytes(bytes: Long): String = when {
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
        else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
    }

    private fun parseOptionalInt(raw: Any?): Int? {
        if (raw == null) return null
        return when (raw) {
            is Int -> raw
            is Long -> {
                require(raw in Int.MIN_VALUE..Int.MAX_VALUE) { "frames out of range" }
                raw.toInt()
            }
            is Number -> {
                val d = raw.toDouble()
                require(d.isFinite() && d == d.toInt().toDouble()) { "frames must be an integer" }
                d.toInt()
            }
            is String -> raw.trim().takeIf { it.isNotEmpty() }?.toIntOrNull()
                ?: throw IllegalArgumentException("frames must be an integer")
            else -> throw IllegalArgumentException("frames must be an integer")
        }
    }

    private fun parseOptionalDouble(raw: Any?, field: String): Double? {
        if (raw == null) return null
        val value = when (raw) {
            is Number -> raw.toDouble()
            is String -> raw.trim().takeIf { it.isNotEmpty() }?.toDoubleOrNull()
                ?: throw IllegalArgumentException("$field must be a number")
            else -> throw IllegalArgumentException("$field must be a number")
        }
        require(value.isFinite()) { "$field must be finite" }
        return value
    }
}

fun interface VideoFrameProvider {
    fun inspect(file: Path, params: VideoInspectPolicy.RequestParams): ToolOutput
}

class VideoInspectTool(
    private val workspace: Workspace,
    private val provider: VideoFrameProvider,
) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "video_inspect",
        description = "Inspect a local workspace video (.mp4/.mov/.m4v/.webm/.mkv/.3gp) by extracting metadata and evenly sampled keyframes. Supports optional start_sec/end_sec window and frames (1-12, default 6) to zoom into specific moments.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to mapOf(
                    "type" to "string",
                    "description" to "Workspace-relative path to the video file (e.g. 'uploads/demo.mp4').",
                ),
                "frames" to mapOf(
                    "type" to "integer",
                    "description" to "Number of keyframes to sample (1-12, default 6).",
                ),
                "start_sec" to mapOf(
                    "type" to "number",
                    "description" to "Optional start offset in seconds to begin sampling.",
                ),
                "end_sec" to mapOf(
                    "type" to "number",
                    "description" to "Optional end offset in seconds to stop sampling.",
                ),
            ),
            "required" to listOf("path"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val params = try {
            VideoInspectPolicy.parseArguments(call.arguments)
        } catch (e: IllegalArgumentException) {
            return ToolOutput(ToolStatus.ERROR, "VIDEO_INVALID_ARGS: ${e.message}")
        }
        val file = try {
            VideoInspectPolicy.resolveWorkspaceVideo(workspace, params.relativePath)
        } catch (e: IllegalArgumentException) {
            return ToolOutput(ToolStatus.ERROR, "VIDEO_NOT_AVAILABLE: ${e.message}")
        }
        return provider.inspect(file, params)
    }
}
