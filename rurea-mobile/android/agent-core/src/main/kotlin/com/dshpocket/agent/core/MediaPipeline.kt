package com.dshpocket.agent.core

import java.io.InputStream
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.util.Locale

enum class MediaKind {
    VIDEO, IMAGE, AUDIO, DOCUMENT, ANY;

    companion object {
        val wireValues = entries.map { it.name.lowercase(Locale.ROOT) }

        fun parse(value: Any?): MediaKind = entries.firstOrNull { it.name.equals(value as? String, true) }
            ?: throw IllegalArgumentException("kind must be one of " + wireValues.joinToString())

        fun ofMime(mime: String): MediaKind? = when (mime.substringBefore('/').lowercase(Locale.ROOT)) {
            "video" -> VIDEO
            "image" -> IMAGE
            "audio" -> AUDIO
            "application", "text" -> DOCUMENT
            else -> null
        }
    }
}

data class MediaOutput(
    val uri: String,
    val name: String,
    val mime: String,
    val sizeBytes: Long,
    val modifiedEpochMs: Long,
    val durationMs: Long? = null,
    val width: Int? = null,
    val height: Int? = null,
) {
    fun isReady(kind: MediaKind, sinceEpochMs: Long, pending: Boolean, trashed: Boolean = false): Boolean {
        val actual = MediaKind.ofMime(mime) ?: return false
        return !pending && !trashed && !name.startsWith('.') && !name.endsWith(".pending", true) &&
            sizeBytes > 0 && modifiedEpochMs > sinceEpochMs && (kind == MediaKind.ANY || kind == actual)
    }
}

object MediaPipeline {
    const val MAX_BYTES = 256L * 1024 * 1024

    private val mediaTypes = mapOf(
        "mp4" to "video/mp4", "mov" to "video/quicktime", "m4v" to "video/x-m4v",
        "webm" to "video/webm", "mkv" to "video/x-matroska", "3gp" to "video/3gpp",
        "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "webp" to "image/webp",
        "gif" to "image/gif", "heic" to "image/heic", "heif" to "image/heif", "bmp" to "image/bmp",
        "mp3" to "audio/mpeg", "m4a" to "audio/mp4", "wav" to "audio/wav", "aac" to "audio/aac",
        "ogg" to "audio/ogg", "opus" to "audio/opus", "flac" to "audio/flac",
    )

    fun mime(name: String): String? = mediaTypes[name.substringAfterLast('.', "").lowercase(Locale.ROOT)]

    fun source(workspace: Workspace, relative: String): Path {
        require(relative.split('/').none { it == ".." } && '\\' !in relative && ':' !in relative) { "invalid workspace path" }
        val file = workspace.storageForRead(relative).resolve(relative)
        require(mime(file.fileName.toString()) != null) { "unsupported media extension" }
        require(Files.isRegularFile(file, NOFOLLOW_LINKS)) { "media file not found" }
        require(Files.size(file) in 1..MAX_BYTES) { "media file must be between 1 byte and 256 MiB" }
        val header = ByteArray(16)
        val count = Files.newInputStream(file, NOFOLLOW_LINKS).use { it.read(header) }
        require(matchesHeader(file.fileName.toString(), header, count)) { "media header does not match the filename" }
        return file
    }

    private fun matchesHeader(name: String, header: ByteArray, count: Int): Boolean {
        fun byte(offset: Int) = if (offset < count) header[offset].toInt() and 255 else -1
        fun at(offset: Int, signature: String) = signature.indices.all { byte(offset + it) == signature[it].code }
        val isoContainer = listOf("ftyp", "moov", "mdat", "wide", "free", "skip").any { at(4, it) }
        return when (name.substringAfterLast('.').lowercase(Locale.ROOT)) {
            "mp4", "mov", "m4v", "3gp", "m4a" -> isoContainer
            "webm", "mkv" -> byte(0) == 26 && byte(1) == 69 && byte(2) == 223 && byte(3) == 163
            "jpg", "jpeg" -> byte(0) == 255 && byte(1) == 216 && byte(2) == 255
            "png" -> byte(0) == 137 && at(1, "PNG") && byte(4) == 13 && byte(5) == 10
            "webp" -> at(0, "RIFF") && at(8, "WEBP")
            "gif" -> at(0, "GIF87a") || at(0, "GIF89a")
            "heic", "heif" -> at(4, "ftyp")
            "bmp" -> at(0, "BM")
            "mp3" -> at(0, "ID3") || at(0, "APETAGEX") || byte(0) == 255 && byte(1) >= 224
            "wav" -> listOf("RIFF", "RIFX", "RF64").any { at(0, it) } && at(8, "WAVE")
            "aac" -> at(0, "ADIF") || at(0, "ID3") || byte(0) == 255 && byte(1) >= 240
            "ogg", "opus" -> at(0, "OggS")
            "flac" -> at(0, "fLaC") || at(0, "ID3")
            else -> false
        }
    }

    fun importName(name: String): String {
        require(name.isNotBlank() && name.length <= 120 && !name.startsWith('.') &&
            name.none { it.isISOControl() || it in "\\/:*?\"<>|" }) { "invalid workspace file name" }
        return name
    }

    fun copy(input: InputStream, output: OutputStream, limit: Long = MAX_BYTES, cancelled: () -> Boolean = { false }): Long {
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        var total = 0L
        while (true) {
            if (cancelled()) throw InterruptedException("CANCELLED")
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            require(total <= limit) { "media file exceeds the size limit" }
            output.write(buffer, 0, count)
        }
        require(total > 0) { "media file is empty" }
        return total
    }
}

/** Local polling state. Its clock and observations can be exercised without Android. */
class PhoneWait(
    private val nowMs: () -> Long,
    private val pause: (Long) -> Unit,
) {
    private fun <T> observe(read: () -> T?): T? = try {
        read()
    } catch (_: java.io.IOException) {
        null
    }

    data class Options(
        val timeoutSeconds: Long,
        val expectText: String?,
        val goneText: String?,
        val expectNewMedia: Boolean,
    ) {
        init {
            require(timeoutSeconds in 3..60) { "timeoutSeconds must be in 3..60" }
            require(expectText != null || goneText != null || expectNewMedia) { "at least one wait condition is required" }
        }
    }

    data class Screen(val labels: List<String>, val complete: Boolean, val summary: String)
    data class Result(val code: String, val elapsedMs: Long, val screen: Screen? = null, val media: MediaOutput? = null)

    fun await(
        options: Options,
        check: () -> String?,
        screen: () -> Screen?,
        media: () -> MediaOutput?,
        startedAt: Long = nowMs(),
    ): Result {
        val start = startedAt
        val timeout = options.timeoutSeconds * 1_000
        var previous: MediaOutput? = null
        var lastScreen: Screen? = null
        fun elapsed() = (nowMs() - start).coerceAtLeast(0)
        fun result(code: String, output: MediaOutput? = null) = Result(code, elapsed(), lastScreen, output)
        while (true) {
            check()?.let { return result(it) }
            if (elapsed() >= timeout) return result("TIMEOUT")
            lastScreen = observe(screen)
            check()?.let { return result(it) }
            if (elapsed() >= timeout) return result("TIMEOUT")
            val observed = lastScreen
            if (observed != null) {
                val labels = observed.labels
                if (options.expectText?.let { text -> labels.any { it.contains(text, true) } } == true) {
                    return result("TEXT_FOUND")
                }
                if (observed.complete && options.goneText?.let { text -> labels.none { it.contains(text, true) } } == true) {
                    return result("TEXT_GONE")
                }
            }
            if (options.expectNewMedia) {
                val current = observe(media)
                check()?.let { return result(it) }
                if (elapsed() >= timeout) return result("TIMEOUT")
                if (current != null && current == previous) return result("NEW_MEDIA", current)
                previous = current
            }
            try {
                val nextPoll = minOf(timeout, elapsed() + 300L)
                while (true) {
                    check()?.let { return result(it) }
                    val remaining = nextPoll - elapsed()
                    if (remaining <= 0L) break
                    pause(remaining.coerceAtMost(50))
                }
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return result("CANCELLED")
            }
        }
    }
}
