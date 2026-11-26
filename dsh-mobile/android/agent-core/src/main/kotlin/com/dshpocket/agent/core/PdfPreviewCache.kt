package com.dshpocket.agent.core

import java.io.File
import java.io.OutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.attribute.FileTime

/** Disk-backed LRU for rendered preview page sets. */
class PdfPreviewCache(
    private val root: File,
    private val maxEntries: Int = 24,
    private val maxBytes: Long = 64L * 1024 * 1024,
) {
    init {
        require(maxEntries > 0 && maxBytes > 0)
    }

    @Synchronized
    fun <T> useEntry(key: String, render: (File) -> T): T {
        require(KEY.matches(key))
        Files.createDirectories(root.toPath())
        val directory = root.toPath().resolve(key)
        val existed = Files.isDirectory(directory, NOFOLLOW_LINKS)
        if (!existed) Files.createDirectory(directory)
        val result = try {
            render(directory.toFile())
        } catch (error: Exception) {
            if (!existed) runCatching { deleteEntry(directory) }
            throw error
        }
        // Keep all pages in the response available, including an entry larger than the byte budget.
        // A later successful access can evict it once a different entry becomes current.
        runCatching { trim(directory) }
        return result
    }

    fun writePage(file: File, write: (OutputStream) -> Unit) {
        val target = file.toPath()
        val temp = Files.createTempFile(target.parent, ".page-", ".tmp")
        try {
            Files.newOutputStream(temp).use(write)
            check(Files.size(temp) > 0L) { "EMPTY_PDF_PREVIEW_PAGE" }
            try {
                Files.move(temp, target, ATOMIC_MOVE, REPLACE_EXISTING)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(temp, target, REPLACE_EXISTING)
            }
        } finally {
            Files.deleteIfExists(temp)
        }
    }

    private data class Entry(val path: Path, val accessedAt: Long, val bytes: Long)

    private fun trim(current: Path) {
        val entries = Files.newDirectoryStream(root.toPath()).use { directories ->
            directories.filter { KEY.matches(it.fileName.toString()) && Files.isDirectory(it, NOFOLLOW_LINKS) }
                .map { directory ->
                    Entry(directory, Files.getLastModifiedTime(directory, NOFOLLOW_LINKS).toMillis(), entryBytes(directory))
                }
        }
        val lastAccess = entries.maxOfOrNull { it.accessedAt } ?: 0L
        Files.setLastModifiedTime(current, FileTime.fromMillis(maxOf(System.currentTimeMillis(), lastAccess + 1)))
        var entryCount = entries.size
        var totalBytes = entries.sumOf { it.bytes }
        for (entry in entries.sortedWith(compareBy(Entry::accessedAt, { it.path.fileName.toString() }))) {
            if (entryCount <= maxEntries && totalBytes <= maxBytes) break
            if (entry.path == current || !runCatching { deleteEntry(entry.path) }.isSuccess) continue
            entryCount--
            totalBytes -= entry.bytes
        }
    }

    private fun entryBytes(directory: Path): Long = Files.walk(directory).use { paths ->
        paths.filter { Files.isRegularFile(it, NOFOLLOW_LINKS) }.mapToLong { Files.size(it) }.sum()
    }

    private fun deleteEntry(directory: Path) {
        Files.walk(directory).use { paths ->
            paths.sorted(Comparator.reverseOrder()).forEach { Files.delete(it) }
        }
    }

    private companion object {
        val KEY = Regex("[a-f0-9]{20}")
    }
}
