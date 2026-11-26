package com.dshpocket.agent.core

import java.io.File
import java.io.InputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.StandardOpenOption.WRITE
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.UUID

/** Tracks copies published in uploads/ using private records beside the staged originals. */
class AttachmentWorkspaceCopies(
    private val workspace: Workspace,
    private val attachmentsRoot: File,
) {
    fun <T> stageBatch(sessionDir: File, stage: (newId: () -> String) -> T): T {
        require(!Files.isSymbolicLink(sessionDir.toPath())) { "INVALID_ATTACHMENT_SESSION_DIRECTORY" }
        Files.createDirectories(sessionDir.toPath())
        val started = mutableListOf<String>()
        try {
            return stage {
                ("att-" + UUID.randomUUID().toString().replace("-", "").take(12)).also { started += it }
            }
        } catch (error: Exception) {
            for (id in started.asReversed()) {
                try {
                    removeAttachmentIn(sessionDir, id)
                } catch (cleanupError: Exception) {
                    error.addSuppressed(cleanupError)
                }
            }
            throw error
        }
    }

    fun upload(sessionDir: File, id: String, name: String, source: File): String = synchronized(workspace) {
        val uploads = workspace.resolve("uploads")
        Files.createDirectories(uploads)
        val owner = ownerDirectory(sessionDir, id).resolve("upload")
        Files.createDirectories(owner.parent)
        Files.createDirectory(owner)
        val fingerprint = writeAnchor(owner, source.inputStream())
        var candidate = name
        while (!publish(owner, candidate, fingerprint)) {
            val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
            candidate = "${name.take(dot)}_${UUID.randomUUID().toString().take(8)}${name.substring(dot)}"
        }
        "uploads/$candidate"
    }

    fun mirror(sessionDir: File, id: String, workspacePath: String?, suffix: String, bytes: ByteArray) {
        require(suffix == ".txt" || suffix == ".tsv")
        synchronized(workspace) {
            val owner = ownerDirectory(sessionDir, id)
            val uploadOwner = owner.resolve("upload")
            val upload = readRecord(uploadOwner) ?: return
            if (workspacePath != "uploads/${upload.name}") return
            val name = upload.name + suffix
            val mirror = owner.resolve("mirror$suffix")
            if (Files.exists(mirror, NOFOLLOW_LINKS) || Files.exists(uploadPath(name), NOFOLLOW_LINKS)) return
            if (!stillOwned(uploadOwner, upload)) return
            Files.createDirectory(mirror)
            try {
                if (!publish(mirror, name, writeAnchor(mirror, bytes.inputStream()))) {
                    mirror.toFile().deleteRecursively()
                }
            } catch (error: Exception) {
                // An unpublished sidecar must not block a later extraction attempt.
                mirror.toFile().deleteRecursively()
                throw error
            }
        }
    }

    fun removeAttachment(id: String): Boolean = synchronized(workspace) {
        if (!ATTACHMENT_ID.matches(id)) return@synchronized false
        var deleted = false
        for (dir in attachmentsRoot.listFiles().orEmpty()) {
            if (Files.isDirectory(dir.toPath(), NOFOLLOW_LINKS) && removeAttachmentIn(dir, id)) deleted = true
        }
        deleted
    }

    fun deleteSessionAttachments(sessionDir: File, removedIds: Set<String>, retainedIds: Set<String>) = synchronized(workspace) {
        val localIds = if (Files.isDirectory(sessionDir.toPath(), NOFOLLOW_LINKS)) ids(sessionDir) else emptySet()
        for (id in localIds - retainedIds) removeAttachmentIn(sessionDir, id)
        // Messages can use drafts originally staged under a different session.
        for (id in removedIds - retainedIds - localIds) removeAttachment(id)
    }

    /** Only a recorded file with the same identity and unmodified content can be removed from uploads/. */
    private fun removeAttachmentIn(sessionDir: File, id: String): Boolean = synchronized(workspace) {
        val directory = ownerDirectory(sessionDir, id)
        var deleted = false
        for (part in listOf("upload", "mirror.txt", "mirror.tsv")) {
            val owner = directory.resolve(part)
            val record = readRecord(owner) ?: continue
            if (stillOwned(owner, record) && Files.deleteIfExists(uploadPath(record.name))) deleted = true
        }
        if (Files.isDirectory(directory, NOFOLLOW_LINKS)) {
            directory.toFile().deleteRecursively()
            directory.parent.toFile().delete()
        }
        for (file in sessionDir.listFiles().orEmpty()) {
            if (file.name.startsWith("${id}_") || file.name == "model_$id.jpg") {
                if (file.delete()) deleted = true
            }
        }
        if (deleted) sessionDir.delete() // Succeeds only when all other attachments have been removed.
        deleted
    }

    private fun ids(sessionDir: File): Set<String> = buildSet {
        for (name in File(sessionDir, OWNERS_DIR).list().orEmpty()) {
            if (ATTACHMENT_ID.matches(name)) add(name)
        }
        for (name in sessionDir.list().orEmpty()) {
            val id = if (name.startsWith("model_")) name.removePrefix("model_").substringBefore('.')
                else name.substringBefore('_')
            if (ATTACHMENT_ID.matches(id)) add(id)
        }
    }

    private fun ownerDirectory(sessionDir: File, id: String): Path {
        require(ATTACHMENT_ID.matches(id)) { "INVALID_ATTACHMENT_ID" }
        return sessionDir.toPath().resolve(OWNERS_DIR).resolve(id)
    }

    private fun uploadPath(name: String): Path {
        require(isUploadName(name)) { "INVALID_UPLOAD_NAME" }
        return workspace.resolve("uploads").resolve(name)
    }

    private fun isUploadName(name: String): Boolean =
        name.isNotBlank() && name !in listOf(".", "..") && name.none { it in "/\\:\r\n" }

    private data class Fingerprint(val size: Long, val hash: String)
    private data class Record(val name: String, val fingerprint: Fingerprint)

    private fun writeAnchor(owner: Path, input: InputStream): Fingerprint = input.use { source ->
        val digest = MessageDigest.getInstance("SHA-256")
        val size = Files.newOutputStream(owner.resolve(ANCHOR), CREATE_NEW, WRITE).use { target ->
            DigestInputStream(source, digest).copyTo(target)
        }
        Fingerprint(size, digest.digest().toHex())
    }

    private fun publish(owner: Path, name: String, fingerprint: Fingerprint): Boolean {
        val destination = uploadPath(name)
        // The anchor and its record precede publication so a successful link always has provenance.
        StorageMigrator.atomicWriteBytes(
            owner.resolve(RECORD),
            "${fingerprint.size}\n${fingerprint.hash}\n$name".toByteArray(Charsets.UTF_8),
        )
        return try {
            // An exclusive link publishes complete bytes and keeps a private identity reference.
            Files.createLink(destination, owner.resolve(ANCHOR))
            true
        } catch (_: FileAlreadyExistsException) {
            false
        }
    }

    private fun readRecord(owner: Path): Record? {
        val record = owner.resolve(RECORD)
        if (!Files.isRegularFile(record, NOFOLLOW_LINKS)) return null
        val parts = runCatching { Files.readAllLines(record, Charsets.UTF_8) }.getOrNull() ?: return null
        if (parts.size != 3 || !HASH.matches(parts[1]) || !isUploadName(parts[2])) return null
        val size = parts[0].toLongOrNull()?.takeIf { it >= 0 } ?: return null
        return Record(parts[2], Fingerprint(size, parts[1]))
    }

    private fun stillOwned(owner: Path, record: Record): Boolean = runCatching {
        val target = uploadPath(record.name)
        val anchor = owner.resolve(ANCHOR)
        Files.isRegularFile(target, NOFOLLOW_LINKS) && Files.isRegularFile(anchor, NOFOLLOW_LINKS) &&
            Files.isSameFile(anchor, target) && Files.size(anchor) == record.fingerprint.size &&
            hash(anchor) == record.fingerprint.hash
    }.getOrDefault(false)

    private fun hash(file: Path): String {
        val digest = MessageDigest.getInstance("SHA-256")
        Files.newInputStream(file).use { source ->
            val buffer = ByteArray(16 * 1024)
            while (true) {
                val count = source.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().toHex()
    }

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

    private companion object {
        val ATTACHMENT_ID = Regex("att-[a-f0-9]{12}")
        private val HASH = Regex("[a-f0-9]{64}")
        private const val OWNERS_DIR = ".workspace-copies"
        private const val RECORD = "record"
        private const val ANCHOR = "original"
    }
}
