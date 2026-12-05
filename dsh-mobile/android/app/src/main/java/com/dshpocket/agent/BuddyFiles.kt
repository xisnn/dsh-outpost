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

internal class BuddyFiles(app: Context, val id: String) : AutoCloseable {
    val directory = directory(app, id)
    val workspace = Workspace(File(directory, "workspace").toPath(), AndroidOfficeRenderer(app))
    val soul = SoulPersonaStore(File(directory, "persona").toPath())
    val memory = AgentMemoryStore(app, directory)
    val topics = BuddyTopics(app, directory)
    val attachments = AgentAttachmentStore(app, workspace, File(directory, "attachments"))
    val documents = AgentWorkspaceDocuments(app, workspace)
    val outputs = OutputLibrary(workspace, File(directory, "outputs.json").toPath())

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
