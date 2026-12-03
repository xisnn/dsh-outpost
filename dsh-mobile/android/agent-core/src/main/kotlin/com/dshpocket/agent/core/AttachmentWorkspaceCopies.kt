package com.dshpocket.agent.core

import java.io.File
import java.io.InputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.StandardOpenOption.WRITE
import java.nio.file.attribute.BasicFileAttributes
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.UUID

/** Tracks copies published in uploads/ using private records beside the staged originals. */
class AttachmentWorkspaceCopies(
    private val workspace: Workspace,
    private val attachmentsRoot: File,
    private val publishLink: (Path, Path) -> Unit = { destination, anchor -> Files.createLink(destination, anchor) },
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

    fun markCollectedScreen(sessionDir: File, id: String) {
        require(ATTACHMENT_ID.matches(id))
        Files.createFile(sessionDir.toPath().resolve(".screen-$id"))
    }

    fun reapCollectedScreens(retained: Set<String>) = synchronized(workspace) {
        for (session in attachmentsRoot.listFiles().orEmpty()) {
            if (!session.isDirectory || Files.isSymbolicLink(session.toPath())) continue
            for (marker in session.listFiles().orEmpty()) {
                if (!marker.name.startsWith(".screen-")) continue
                val id = marker.name.removePrefix(".screen-")
                if (ATTACHMENT_ID.matches(id) && id !in retained) removeAttachmentIn(session, id)
            }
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
        if (sessionDir.list().orEmpty().none { it.startsWith(id + "_") || it == "model_$id.jpg" }) {
            if (File(sessionDir, ".screen-$id").delete()) deleted = true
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
    private data class Record(val name: String, val fingerprint: Fingerprint, val copyIdentity: String? = null)

    private fun writeAnchor(owner: Path, input: InputStream): Fingerprint = input.use { source ->
        val digest = MessageDigest.getInstance("SHA-256")
        val size = Files.newOutputStream(owner.resolve(ANCHOR), CREATE_NEW, WRITE).use { target ->
            DigestInputStream(source, digest).copyTo(target)
        }
        Fingerprint(size, digest.digest().toHex())
    }

    private fun publish(owner: Path, name: String, fingerprint: Fingerprint): Boolean {
        SoulPersonaPolicy.checkPath(name)
        val destination = uploadPath(name)
        // The anchor and its record precede publication so a successful link always has provenance.
        writeRecord(owner, Record(name, fingerprint))
        return try {
            publishLink(destination, owner.resolve(ANCHOR))
            true
        } catch (_: FileAlreadyExistsException) {
            false
        } catch (_: FileSystemException) {
            publishCopy(owner, destination, fingerprint)
        } catch (_: UnsupportedOperationException) {
            publishCopy(owner, destination, fingerprint)
        }
    }

    private fun publishCopy(owner: Path, destination: Path, fingerprint: Fingerprint): Boolean {
        val staged = owner.resolve("publish.tmp")
        try {
            // Android may prohibit hard links in app data. Write the complete
            // copy and record its identity before moving it under uploads/.
            Files.copy(owner.resolve(ANCHOR), staged)
            writeRecord(owner, Record(destination.fileName.toString(), fingerprint, fileIdentity(staged) ?: UNKNOWN_IDENTITY))
            Files.move(staged, destination)
            return true
        } catch (_: FileAlreadyExistsException) {
            return false
        } finally {
            Files.deleteIfExists(staged)
        }
    }

    private fun writeRecord(owner: Path, record: Record) {
        val lines = listOfNotNull(record.fingerprint.size.toString(), record.fingerprint.hash, record.name, record.copyIdentity)
        StorageMigrator.atomicWriteBytes(owner.resolve(RECORD), lines.joinToString("\n").toByteArray(Charsets.UTF_8))
    }

    private fun readRecord(owner: Path): Record? {
        val record = owner.resolve(RECORD)
        if (!Files.isRegularFile(record, NOFOLLOW_LINKS)) return null
        val parts = runCatching { Files.readAllLines(record, Charsets.UTF_8) }.getOrNull() ?: return null
        if (parts.size !in 3..4 || !HASH.matches(parts[1]) || !isUploadName(parts[2])) return null
        val size = parts[0].toLongOrNull()?.takeIf { it >= 0 } ?: return null
        val identity = parts.getOrNull(3)
        if (identity != null && identity != UNKNOWN_IDENTITY && !HASH.matches(identity)) return null
        return Record(parts[2], Fingerprint(size, parts[1]), identity)
    }

    private fun stillOwned(owner: Path, record: Record): Boolean = runCatching {
        val target = uploadPath(record.name)
        val anchor = owner.resolve(ANCHOR)
        val matchesIdentity = if (record.copyIdentity == null) {
            Files.isRegularFile(anchor, NOFOLLOW_LINKS) && Files.isSameFile(anchor, target)
        } else {
            fileIdentity(target) == record.copyIdentity
        }
        Files.isRegularFile(target, NOFOLLOW_LINKS) && matchesIdentity &&
            Files.size(target) == record.fingerprint.size && hash(target) == record.fingerprint.hash
    }.getOrDefault(false)

    private fun fileIdentity(file: Path): String? {
        val attrs = Files.readAttributes(file, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
        val key = attrs.fileKey() ?: return null
        val identity = "$key\n${attrs.creationTime()}\n${attrs.lastModifiedTime()}"
        return MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8)).toHex()
    }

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
        private const val UNKNOWN_IDENTITY = "unverified-copy"
    }
}
