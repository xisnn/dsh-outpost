package com.dshpocket.agent.core

import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path

/** Provider inputs use epoch milliseconds and numeric row IDs, never caller-supplied URIs. */
object PhoneDataPolicy {
    const val DAY = 86_400_000L
    const val MAX_BYTES = 20L * 1024 * 1024
    private const val LAST_MS = 253402300799999L // 9999-12-31 UTC

    data class Window(val start: Long, val end: Long, val limit: Int)
    data class Event(val title: String, val start: Long, val end: Long, val location: String)
    data class Search(val keyword: String, val limit: Int)
    data class Gallery(val since: Long, val album: String, val limit: Int)

    private fun integer(args: Map<String, Any?>, key: String, default: Long? = null): Long {
        if (key !in args && default != null) return default
        return (args[key] as? Number)?.toString()?.toLongOrNull()
            ?: throw IllegalArgumentException("$key must be an integer")
    }

    private fun time(args: Map<String, Any?>, key: String, default: Long? = null) =
        integer(args, key, default).also { require(it in 0..LAST_MS) { "$key must be epoch milliseconds" } }

    private fun limit(args: Map<String, Any?>, max: Int) = integer(args, "limit", max.toLong()).also {
        require(it in 1..max.toLong()) { "limit must be in 1..$max" }
    }.toInt()

    private fun field(args: Map<String, Any?>, key: String, max: Int, optional: Boolean = false): String {
        if (optional && key !in args) return ""
        val value = (args[key] as? String)?.trim() ?: throw IllegalArgumentException("$key must be text")
        require(optional || value.isNotEmpty()) { "$key must not be blank" }
        require(value.length <= max && value.none(Char::isISOControl)) { "invalid $key (maximum $max characters)" }
        return value
    }

    fun window(args: Map<String, Any?>, now: Long): Window {
        val start = time(args, "startMs", now)
        val end = time(args, "endMs", start + 7 * DAY)
        require(end - start in 1..90 * DAY) { "calendar window must be positive and at most 90 days" }
        return Window(start, end, limit(args, 50))
    }

    fun event(args: Map<String, Any?>): Event {
        val start = time(args, "startMs")
        val end = time(args, "endMs")
        require(end - start in 1..90 * DAY) { "event duration must be positive and at most 90 days" }
        return Event(field(args, "title", 200), start, end, field(args, "location", 500, true))
    }

    fun search(args: Map<String, Any?>) = Search(field(args, "keyword", 128), limit(args, 15))

    fun matchesContact(keyword: String, name: String, numbers: List<String>): Boolean {
        if (keyword.isBlank()) return false
        if (name.contains(keyword, true) || numbers.any { it.contains(keyword, true) }) return true
        fun digits(value: String) = value.filter(Char::isDigit)
        val dial = digits(keyword)
        return dial.isNotEmpty() && keyword.all { it.isDigit() || it in "+-(). " } && numbers.any { digits(it).contains(dial) }
    }

    fun gallery(args: Map<String, Any?>, now: Long) = Gallery(
        time(args, "sinceMs", (now - 30 * DAY).coerceAtLeast(0)), field(args, "album", 200, true), limit(args, 20),
    )

    fun imageId(args: Map<String, Any?>) = integer(args, "imageId").also { require(it > 0) { "invalid imageId" } }

    fun destination(workspace: Workspace, args: Map<String, Any?>): Path {
        val path = field(args, "path", 512)
        SoulPersonaPolicy.checkPath(path)
        path.split('/').forEach(MediaPipeline::importName)
        return workspace.resolve(path)
    }

    /** Publish complete bytes without overwriting even when two runs select the same destination. */
    fun copy(workspace: Workspace, args: Map<String, Any?>, size: Long?, open: () -> InputStream): Long {
        val target = destination(workspace, args)
        require(size == null || size in 1..MAX_BYTES) { "photo must be between 1 byte and 20 MiB" }
        Files.createDirectories(target.parent)
        val temporary = Files.createTempFile(target.parent, ".agent-gallery-", ".tmp")
        try {
            val count = open().use { input -> Files.newOutputStream(temporary).use { MediaPipeline.copy(input, it, MAX_BYTES) } }
            require(size == null || size == count) { "photo size changed during copy" }
            synchronized(workspace) {
                Files.move(temporary, destination(workspace, args))
            }
            return count
        } finally {
            Files.deleteIfExists(temporary)
        }
    }
}
