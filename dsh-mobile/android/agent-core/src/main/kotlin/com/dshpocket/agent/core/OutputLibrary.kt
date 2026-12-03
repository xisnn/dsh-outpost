package com.dshpocket.agent.core

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import kotlinx.serialization.json.*

class OutputLibrary(private val workspace: Workspace, private val index: Path, private val history: () -> List<OfficeDeliverable> = { emptyList() }) {
    private fun source(path: String): Path {
        val parts = path.split('/', '\\')
        require(parts.all { it.isNotBlank() && it != "." && it != ".." && !it.startsWith('.') })
        return workspace.resolve(path).also { require(Files.isRegularFile(it, NOFOLLOW_LINKS)) { "文件已移除" } }
    }
    private fun saved(): MutableMap<String, OfficeDeliverable> {
        val rows = if (Files.notExists(index)) history() else Json.parseToJsonElement(Files.readAllBytes(index).toString(Charsets.UTF_8)).jsonArray.mapNotNull { OfficeDeliverable.fromJson(it.jsonObject) }
        return rows.associateByTo(linkedMapOf()) { it.relativePath }
    }
    private fun save(rows: Map<String, OfficeDeliverable>) = StorageMigrator.atomicWriteBytes(index,
        JsonArray(rows.values.map { it.toJson() }).toString().toByteArray(), ".outputs-")
    @Synchronized fun record(path: String, document: OfficeDeliverable? = null): OfficeDeliverable {
        val file = source(path)
        val relative = workspace.root.relativize(file).joinToString("/")
        val row = document ?: OfficeDeliverable(relative, file.fileName.toString(), "file", Files.size(file), "工作区文件")
        save(saved().apply { put(relative, row) }); return row
    }
    @Synchronized fun list(): List<OfficeDeliverable> = saved().values.mapNotNull { row ->
        runCatching { row.copy(sizeBytes = Files.size(source(row.relativePath))) }.getOrNull()
    }.asReversed()
    @Synchronized fun resolve(path: String): Path {
        require(path in saved()) { "文件未收录" }; return source(path)
    }
    @Synchronized fun remove(path: String) {
        val rows = saved(); require(rows.remove(path) != null)
        Files.delete(source(path)); save(rows)
    }
}
