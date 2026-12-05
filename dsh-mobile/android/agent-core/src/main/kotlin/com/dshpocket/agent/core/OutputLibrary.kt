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
        val ext = file.fileName.toString().substringAfterLast('.', "").lowercase()
        val checked = if (ext in setOf("docx", "pptx", "xlsx")) workspace.officeRenderer?.check(workspace, file, ext, 1) else null
        val row = if (checked == null) document ?: OfficeDeliverable(relative, file.fileName.toString(), "file", Files.size(file), "工作区文件")
        else OfficeDeliverable(relative, file.fileName.toString(), ext, Files.size(file),
            document?.summary?.takeIf { it.contains("排版自检") } ?: checked.detail(), checked.pages)
        save(saved().apply { put(relative, row) }); return row
    }
    @Synchronized fun recordSandboxFile(path: String): OfficeDeliverable {
        val file = source(path)
        val name = file.fileName.toString()
        val kind = name.substringAfterLast('.', "").lowercase()
        val entry = when (kind) {
            "docx" -> "word/document.xml"
            "xlsx" -> "xl/workbook.xml"
            "pptx" -> "ppt/presentation.xml"
            else -> null
        }
        val recognized = when {
            entry != null -> runCatching { java.util.zip.ZipFile(file.toFile()).use {
                it.getEntry("[Content_Types].xml") != null && it.getEntry(entry) != null
            } }.getOrDefault(false)
            kind == "pdf" -> Files.newInputStream(file).use { input -> "%PDF-".all { input.read() == it.code } }
            else -> false
        }
        val document = if (recognized) OfficeDeliverable(path, name, kind, Files.size(file), "沙箱产出") else null
        return record(path, document)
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
