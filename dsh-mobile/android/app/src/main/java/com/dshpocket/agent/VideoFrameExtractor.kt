package com.dshpocket.agent

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.os.Build
import android.util.Base64
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.VideoInspectPolicy
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * Native Android local video frame extractor built solely on Android SDK [MediaMetadataRetriever]
 * and [Bitmap] with zero third-party dependencies.
 */
object VideoFrameExtractor {
    fun inspect(
        file: File,
        relativePath: String,
        frames: Int = VideoInspectPolicy.DEFAULT_FRAMES,
        startSec: Double? = null,
        endSec: Double? = null,
    ): ToolOutput {
        if (!file.isFile) {
            return ToolOutput(ToolStatus.ERROR, "VIDEO_NOT_FOUND: '$relativePath' does not exist.")
        }
        val fileSize = file.length()
        if (fileSize <= 0L || fileSize > VideoInspectPolicy.MAX_BYTES) {
            return ToolOutput(
                ToolStatus.ERROR,
                "VIDEO_TOO_LARGE: '$relativePath' must be between 1 byte and ${VideoInspectPolicy.MAX_BYTES / (1024 * 1024)} MiB.",
            )
        }
        val clampedFrames = frames.coerceIn(VideoInspectPolicy.MIN_FRAMES, VideoInspectPolicy.MAX_FRAMES)
        val retriever = MediaMetadataRetriever()
        return try {
            try {
                retriever.setDataSource(file.absolutePath)
            } catch (error: Exception) {
                return ToolOutput(
                    ToolStatus.ERROR,
                    "VIDEO_UNREADABLE: failed to open '$relativePath' (${error.message ?: error.javaClass.simpleName}).",
                )
            }

            val hasVideoFlag = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO)
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L
            val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()?.takeIf { it > 0 }
            val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()?.takeIf { it > 0 }
            val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            val hasAudio = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO)?.equals("yes", ignoreCase = true) == true

            if (hasVideoFlag != null && hasVideoFlag.equals("no", ignoreCase = true)) {
                return ToolOutput(ToolStatus.ERROR, "VIDEO_NO_FRAMES: '$relativePath' contains no video track.")
            }

            val samples = VideoInspectPolicy.sampleTimestampsUs(durationMs, clampedFrames, startSec, endSec)
            val jpegQuality = if (clampedFrames > 6) VideoInspectPolicy.COMPACT_JPEG_QUALITY else VideoInspectPolicy.DEFAULT_JPEG_QUALITY
            val perFrameBudget = (VideoInspectPolicy.MAX_TOTAL_JPEG_BYTES / samples.size.coerceAtLeast(1)).coerceAtLeast(128 * 1024)

            val images = mutableListOf<ModelImagePart>()
            val extractedSamples = mutableListOf<VideoInspectPolicy.SamplePoint>()
            var totalBytes = 0

            for (sample in samples) {
                val frame = extractScaledFrame(retriever, sample.timestampUs, VideoInspectPolicy.MAX_FRAME_SIDE_PX)
                    ?: continue
                val encoded = try {
                    compressBoundedJpeg(frame, jpegQuality, perFrameBudget)
                } finally {
                    frame.recycle()
                }
                if (encoded.isEmpty()) continue
                if (totalBytes + encoded.size > VideoInspectPolicy.MAX_TOTAL_JPEG_BYTES && images.isNotEmpty()) {
                    break
                }
                totalBytes += encoded.size
                images += ModelImagePart(
                    mimeType = "image/jpeg",
                    base64Data = Base64.encodeToString(encoded, Base64.NO_WRAP),
                )
                extractedSamples += sample.copy(index = images.size)
            }

            if (images.isEmpty()) {
                return ToolOutput(
                    ToolStatus.ERROR,
                    "VIDEO_NO_FRAMES: could not decode any video frame from '$relativePath'.",
                )
            }

            val meta = VideoInspectPolicy.VideoMetadata(
                relativePath = relativePath,
                sizeBytes = fileSize,
                durationMs = durationMs,
                width = width,
                height = height,
                rotation = rotation,
                hasAudio = hasAudio,
            )
            ToolOutput(
                status = ToolStatus.OK,
                content = VideoInspectPolicy.formatSummary(meta, extractedSamples, images.size, startSec, endSec),
                images = images,
            )
        } finally {
            runCatching { retriever.release() }
        }
    }

    private fun extractScaledFrame(
        retriever: MediaMetadataRetriever,
        timestampUs: Long,
        maxSidePx: Int,
    ): Bitmap? {
        val raw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            runCatching {
                retriever.getScaledFrameAtTime(
                    timestampUs,
                    MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                    maxSidePx,
                    maxSidePx,
                )
            }.getOrNull() ?: runCatching {
                retriever.getScaledFrameAtTime(
                    timestampUs,
                    MediaMetadataRetriever.OPTION_CLOSEST,
                    maxSidePx,
                    maxSidePx,
                )
            }.getOrNull()
        } else {
            runCatching {
                retriever.getFrameAtTime(timestampUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
            }.getOrNull() ?: runCatching {
                retriever.getFrameAtTime(timestampUs, MediaMetadataRetriever.OPTION_CLOSEST)
            }.getOrNull()
        } ?: return null

        val maxDim = maxOf(raw.width, raw.height)
        if (maxDim <= maxSidePx || maxDim <= 0) return raw

        val scale = maxSidePx.toFloat() / maxDim.toFloat()
        val targetW = (raw.width * scale).toInt().coerceAtLeast(1)
        val targetH = (raw.height * scale).toInt().coerceAtLeast(1)
        return try {
            val scaled = Bitmap.createScaledBitmap(raw, targetW, targetH, true)
            if (scaled !== raw) raw.recycle()
            scaled
        } catch (_: Throwable) {
            raw
        }
    }

    private fun compressBoundedJpeg(bitmap: Bitmap, initialQuality: Int, maxBytes: Int): ByteArray {
        val out = ByteArrayOutputStream()
        var quality = initialQuality.coerceIn(45, 92)
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        while (out.size() > maxBytes && quality > 48) {
            out.reset()
            quality = (quality - 14).coerceAtLeast(45)
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        }
        return out.toByteArray()
    }
}
