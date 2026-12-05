package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.OutputLibrary
import com.dshpocket.agent.core.SoulPersonaStore
import com.dshpocket.agent.core.Workspace
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption
import java.util.UUID

private val cacheMigrationLock = Any()
private var oldCachesCleared = false

/** Cached previews and outgoing copies are disposable. Older versions mixed owners in these folders. */
internal fun documentCache(app: Context, owner: String? = null): File = synchronized(cacheMigrationLock) {
    if (!oldCachesCleared) {
        for (name in listOf("office-layout", "agent-pdf-pages")) {
            com.dshpocket.agent.core.SandboxPackPolicy.removeTree(File(app.cacheDir, name).toPath())
        }
        File(app.cacheDir, AgentWorkspaceDocuments.STAGING_DIRECTORY).listFiles()?.filter { it.name.startsWith("document-") }?.forEach {
            com.dshpocket.agent.core.SandboxPackPolicy.removeTree(it.toPath())
        }
        oldCachesCleared = true
    }
    if (owner != null) BuddyFiles.directory(app, owner)
    File(File(app.cacheDir, "document-scopes"), owner ?: "public").also { check(it.isDirectory || it.mkdirs()) }
}

internal class BuddyFiles(app: Context, val id: String, policy: () -> Pair<String, (String) -> Boolean>) : AutoCloseable {
    val directory = directory(app, id)
    val cache = documentCache(app, id)
    private val renderer = AndroidOfficeRenderer(app, cache)
    val published = Workspace(File(directory, "published").toPath(), renderer).also { storage ->
        val target = storage.resolve("sandbox-outputs")
        if (Files.notExists(target, NOFOLLOW_LINKS)) {
            val legacy = Workspace(File(directory, "workspace").toPath()).resolve(".").resolve("sandbox-outputs")
            val staging = storage.resolve(".legacy-output")
            when {
                Files.isDirectory(legacy, NOFOLLOW_LINKS) -> Files.move(legacy, target, StandardCopyOption.ATOMIC_MOVE)
                Files.isRegularFile(legacy, NOFOLLOW_LINKS) || Files.isDirectory(staging, NOFOLLOW_LINKS) -> {
                    Files.createDirectories(staging)
                    if (Files.isRegularFile(legacy, NOFOLLOW_LINKS)) {
                        Files.move(legacy, staging.resolve(OutputLibrary.LEGACY_OUTPUT_FILE.substringAfterLast('/')), StandardCopyOption.ATOMIC_MOVE)
                    }
                    Files.move(staging, target, StandardCopyOption.ATOMIC_MOVE)
                }
                else -> Files.createDirectory(target)
            }
        }
    }
    val workspace = Workspace(File(directory, "workspace").toPath(), renderer, published)
    val soul = SoulPersonaStore(File(directory, "persona").toPath())
    val memory = AgentMemoryStore(app, directory)
    val topics = BuddyTopics(app, directory, policy)
    val attachments = AgentAttachmentStore(app, workspace, File(directory, "attachments"), cache)
    val outputs = OutputLibrary(workspace, File(directory, "outputs.json").toPath()).also {
        if (Files.isRegularFile(published.resolve(OutputLibrary.LEGACY_OUTPUT_FILE), NOFOLLOW_LINKS)) it.migrateLegacyOutput()
    }
    val documents = AgentWorkspaceDocuments(app, attachments, outputs, cache)

    fun preserve(public: Workspace, library: OutputLibrary) {
        for (item in outputs.list()) {
            val relative = "保留的产出/" + id + "/" + item.relativePath
            val target = public.resolve(relative)
            Files.createDirectories(target.parent)
            val source = outputs.resolve(item.relativePath)
            if (Files.exists(target, NOFOLLOW_LINKS)) {
                require(target.toFile().length() == source.toFile().length() && sameBytes(target.toFile(), source.toFile())) { "公共文件库已有同名文件" }
            } else {
                val stage = Files.createTempFile(target.parent, ".retain-", ".tmp")
                try {
                    Files.copy(source, stage, StandardCopyOption.REPLACE_EXISTING, NOFOLLOW_LINKS)
                    Files.move(stage, target, StandardCopyOption.ATOMIC_MOVE)
                } finally { Files.deleteIfExists(stage) }
            }
            library.record(relative, item.copy(relativePath = relative))
        }
    }
    override fun close() { topics.close(); documents.close() }
    companion object {
        fun directory(app: Context, id: String): File {
            require(id == "buddy-" + UUID.fromString(id.removePrefix("buddy-"))) { "伙伴标识无效" }
            val base = File(app.filesDir, "buddies")
            val dir = File(base, id)
            require(!Files.isSymbolicLink(base.toPath()) && !Files.isSymbolicLink(dir.toPath()))
            return dir
        }
        private fun sameBytes(a: File, b: File): Boolean {
            fun digest(file: File): ByteArray {
                val hash = java.security.MessageDigest.getInstance("SHA-256")
                file.inputStream().use { input -> val buf = ByteArray(8192); while (true) {
                    val n = input.read(buf); if (n < 0) break; hash.update(buf, 0, n)
                } }
                return hash.digest()
            }
            return digest(a).contentEquals(digest(b))
        }
    }
}
