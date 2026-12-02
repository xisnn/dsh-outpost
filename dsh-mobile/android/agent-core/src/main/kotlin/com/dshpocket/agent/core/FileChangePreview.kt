package com.dshpocket.agent.core

import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.security.MessageDigest

data class PreparedWrite(val version: String, val preview: FileChangePreview, val commit: () -> ToolOutput)
data class ChangeLine(val kind: String, val text: String)
data class FileChangePreview(val path: String, val added: Int?, val removed: Int?, val lines: List<ChangeLine>, val note: String?)

internal data class FileBase(val version: String, val bytes: ByteArray?, val exists: Boolean)

internal fun fileBase(path: Path): FileBase {
    if (Files.notExists(path, NOFOLLOW_LINKS)) return FileBase("missing", byteArrayOf(), false)
    require(Files.isRegularFile(path, NOFOLLOW_LINKS)) { "not a regular file" }
    val hash = MessageDigest.getInstance("SHA-256")
    val bytes = java.io.ByteArrayOutputStream()
    var total = 0L
    Files.newInputStream(path, NOFOLLOW_LINKS).use { stream ->
        val buffer = ByteArray(8192)
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            total += count
            hash.update(buffer, 0, count)
            if (total <= 256 * 1024) bytes.write(buffer, 0, count)
        }
    }
    return FileBase(hash.digest().joinToString("") { "%02x".format(it) }, if (total <= 256 * 1024) bytes.toByteArray() else null, true)
}

internal fun previewWrite(path: String, base: FileBase, content: String, append: Boolean): FileChangePreview {
    val bytes = base.bytes ?: return FileChangePreview(path, null, null, emptyList(), "原文件较大，已省略行级预览")
    val before = runCatching { Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString() }.getOrNull()
    if (before == null || '\u0000' in before || '\u0000' in content) return FileChangePreview(path, null, null, emptyList(), "非文本文件，无法显示行级预览")
    // Include line endings in comparisons, including an absent final newline.
    fun lines(text: String) = Regex("[^\n]*\n|[^\n]+$").findAll(text).map { it.value }.toList()
    val old = lines(before)
    val next = lines(if (append) before + content else content)
    var first = 0
    while (first < minOf(old.size, next.size) && old[first] == next[first]) first++
    var suffix = 0
    while (suffix < minOf(old.size, next.size) - first && old[old.lastIndex - suffix] == next[next.lastIndex - suffix]) suffix++
    val a = old.subList(first, old.size - suffix)
    val b = next.subList(first, next.size - suffix)
    val bounded = a.size.toLong() * b.size <= 160000 && a.size <= 1000 && b.size <= 1000
    val lcs = if (bounded) Array(a.size + 1) { IntArray(b.size + 1) } else null
    if (lcs != null) for (i in a.indices.reversed()) for (j in b.indices.reversed()) {
        lcs[i][j] = if (a[i] == b[j]) 1 + lcs[i + 1][j + 1] else maxOf(lcs[i + 1][j], lcs[i][j + 1])
    }
    val rows = mutableListOf<ChangeLine>()
    var clipped = false
    var added = 0
    var removed = 0
    fun row(kind: String, line: String) {
        if (kind == "add") added++ else if (kind == "del") removed++
        if (rows.size >= 12) { clipped = true; return }
        val text = line.removeSuffix("\n").replace("\r", "␍") + if (!line.endsWith("\n")) " ↵缺失" else ""
        rows += ChangeLine(kind, text)
    }
    for (line in old.subList(maxOf(0, first - 2), first)) row("ctx", line)
    var i = 0
    var j = 0
    while (i < a.size || j < b.size) {
        when {
            i < a.size && j < b.size && a[i] == b[j] -> { row("ctx", a[i++]); j++ }
            i < a.size && (j == b.size || lcs == null || lcs[i + 1][j] >= lcs[i][j + 1]) -> row("del", a[i++])
            else -> row("add", b[j++])
        }
    }
    for (line in old.subList(old.size - suffix, old.size - suffix + minOf(2, suffix))) row("ctx", line)
    val note = listOfNotNull(if (!base.exists) "新建文件" else null, if (clipped || rows.any { it.text.length > 240 }) "预览已截断" else null).joinToString(" · ").ifEmpty { null }
    return FileChangePreview(path, added, removed, rows, note)
}
