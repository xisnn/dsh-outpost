package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.attribute.BasicFileAttributes
import java.util.GregorianCalendar
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

data class OfficeDeliverable(
    val relativePath: String,
    val name: String,
    val kind: String,
    val sizeBytes: Long,
    val summary: String,
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("relativePath", relativePath)
        put("name", name)
        put("kind", kind)
        put("sizeBytes", sizeBytes)
        put("summary", summary)
    }

    fun toJsonString(): String = toJson().toString()

    companion object {
        fun fromJsonString(raw: String): OfficeDeliverable? {
            if (raw.length > 16_384) return null
            val value = runCatching { Json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return null
            return fromJson(value)
        }

        fun fromJson(value: JsonObject): OfficeDeliverable? {
            fun text(key: String, max: Int): String? = (value[key] as? JsonPrimitive)
                ?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() && it.length <= max && officeXml(it) == it }
            val path = text("relativePath", 512) ?: return null
            val name = text("name", 255) ?: return null
            val kind = text("kind", 4)?.takeIf { it in setOf("docx", "xlsx", "pptx", "pdf") } ?: return null
            val size = (value["sizeBytes"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull
                ?.takeIf { it in 1..OfficeFiles.MAX_FILE_BYTES } ?: return null
            val summary = text("summary", 512) ?: return null
            val parts = runCatching { officePathParts(path) }.getOrNull() ?: return null
            if (parts.last() != name || !name.substringAfterLast('.', "").equals(kind, ignoreCase = true)) return null
            return OfficeDeliverable(path, name, kind, size, summary)
        }
    }
}

object OfficeFiles {
    const val MAX_FILE_BYTES = 16L * 1024 * 1024
    private val documentExtensions = setOf("docx", "xlsx", "pptx")

    /** Resolves an existing regular Office file for preview or export. */
    fun resolve(workspace: Workspace, relativePath: String): Path =
        existing(workspace, relativePath, documentExtensions, MAX_FILE_BYTES)

    internal fun existing(workspace: Workspace, relativePath: String, extensions: Set<String>, maxBytes: Long): Path {
        val parts = officePathParts(relativePath)
        require(parts.last().substringAfterLast('.', "").lowercase() in extensions) { "unsupported file extension" }
        val path = checkedPath(workspace, parts)
        val attributes = attributes(path)
        require(attributes?.isRegularFile == true) { "file not found: $relativePath" }
        require(attributes.size() in 1..maxBytes) { "file is empty or exceeds $maxBytes bytes" }
        return path
    }

    internal fun readImage(workspace: Workspace, relativePath: String, maxBytes: Long): OfficeImage {
        val path = existing(workspace, relativePath, setOf("png", "jpg", "jpeg"), maxBytes)
        val extension = if (path.fileName.toString().endsWith(".png", ignoreCase = true)) "png" else "jpeg"
        val bytes = Files.newInputStream(path, NOFOLLOW_LINKS).use { stream ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                require(output.size() + count <= maxBytes) { "image exceeds $maxBytes bytes" }
                output.write(buffer, 0, count)
            }
            output.toByteArray()
        }
        val (width, height) = imageDimensions(bytes, extension)
        require(width in 1..8192 && height in 1..8192) { "image dimensions must be 1–8192 pixels" }
        return OfficeImage(extension, bytes, width, height)
    }

    internal fun create(
        workspace: Workspace,
        requestedPath: String,
        extension: String,
        summary: String,
        write: (OfficePackage) -> Unit,
    ): ToolOutput = synchronized(workspace) {
        val requestedParts = officePathParts(requestedPath)
        val name = requestedParts.last()
        val parts = if ('.' in name) {
            require(name.substringAfterLast('.').equals(extension, ignoreCase = true)) { "expected .$extension output" }
            requestedParts
        } else {
            officePathParts(requestedParts.joinToString("/") + ".$extension")
        }
        val path = checkedPath(workspace, parts, createParents = true)
        require(attributes(path) == null) { "destination already exists; choose another path" }
        val temporary = Files.createTempFile(path.parent, ".office-", ".tmp")
        try {
            ZipOutputStream(Files.newOutputStream(temporary)).use { write(OfficePackage(it)) }
            val size = Files.size(temporary)
            require(size in 1..MAX_FILE_BYTES) { "Office file exceeds $MAX_FILE_BYTES bytes" }
            require(checkedPath(workspace, parts) == path) { "workspace changed while creating Office file" }
            try {
                // A same-directory hard link publishes complete bytes atomically and fails if the
                // destination exists, including files created after the initial check.
                Files.createLink(path, temporary)
            } catch (_: FileAlreadyExistsException) {
                throw IllegalArgumentException("destination already exists; choose another path")
            }
            val deliverable = OfficeDeliverable(parts.joinToString("/"), parts.last(), extension, size, summary)
            ToolOutput(ToolStatus.OK, deliverable.toJson().toString(), deliverable = deliverable)
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    private fun checkedPath(workspace: Workspace, parts: List<String>, createParents: Boolean = false): Path {
        require(attributes(workspace.root)?.isDirectory == true) { "workspace must be a directory" }
        var current = workspace.root.toRealPath()
        for ((index, part) in parts.withIndex()) {
            current = current.resolve(part)
            val parent = index < parts.lastIndex
            var info = attributes(current)
            if (info == null && parent && createParents) {
                try {
                    Files.createDirectory(current)
                } catch (_: FileAlreadyExistsException) {
                    // A concurrent creator may have supplied the directory. Check its type below.
                }
                info = attributes(current) ?: throw IOException("workspace directory disappeared")
            }
            if (info == null) continue
            require(!info.isSymbolicLink) { "symlink is not allowed in Office paths" }
            require(if (parent) info.isDirectory else info.isRegularFile) { "invalid Office file path" }
            require(current.toRealPath() == current) { "redirected Office path is not allowed" }
        }
        return current
    }

    private fun attributes(path: Path): BasicFileAttributes? = try {
        Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
    } catch (_: NoSuchFileException) {
        null
    }
}

private val windowsDevice = Regex("(?i)^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$")

private fun officePathParts(relativePath: String): List<String> {
    require(relativePath.isNotBlank() && relativePath.length <= 512) { "invalid Office path length" }
    val parts = relativePath.replace('\\', '/').split('/')
    require(parts.size <= 24 && parts.all { part ->
        part.isNotEmpty() && part.length <= 255 && part != "." && part != ".." &&
            !part.endsWith('.') && !part.endsWith(' ') && !windowsDevice.matches(part.substringBefore('.')) &&
            officeXml(part) == part && part.none { it < ' ' || it in ":*?\"<>|" }
    }) { "Office paths must be relative workspace paths without traversal" }
    return parts
}

internal const val OFFICE_XML_HEADER = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
internal const val OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
private const val PACKAGE_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
private const val CONTENT_TYPE_NS = "http://schemas.openxmlformats.org/package/2006/content-types"

internal class OfficePackage(private val zip: ZipOutputStream) {
    private var unpackedBytes = 0L
    private val timestamp = GregorianCalendar(2000, 0, 1).timeInMillis

    fun xml(path: String, content: String) = entry(path, (OFFICE_XML_HEADER + content).toByteArray(Charsets.UTF_8))

    fun entry(path: String, bytes: ByteArray) {
        unpackedBytes += bytes.size
        require(unpackedBytes <= 32L * 1024 * 1024) { "Office package content exceeds 32 MiB" }
        zip.putNextEntry(ZipEntry(path).apply { time = timestamp })
        zip.write(bytes)
        zip.closeEntry()
    }

    fun types(overrides: Map<String, String>, additionalDefaults: Map<String, String> = emptyMap()) {
        xml("[Content_Types].xml", buildString {
            append("<Types xmlns=\"$CONTENT_TYPE_NS\">")
            append("<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>")
            append("<Default Extension=\"xml\" ContentType=\"application/xml\"/>")
            for ((ext, type) in additionalDefaults) append("<Default Extension=\"$ext\" ContentType=\"$type\"/>")
            for ((part, type) in overrides) append("<Override PartName=\"/$part\" ContentType=\"$type\"/>")
            append("</Types>")
        })
    }

    fun relationships(path: String, relationships: List<OfficeRelationship>) {
        xml(path, buildString {
            append("<Relationships xmlns=\"$PACKAGE_REL_NS\">")
            for ((id, type, target) in relationships) append("<Relationship Id=\"$id\" Type=\"$type\" Target=\"$target\"/>")
            append("</Relationships>")
        })
    }
}

internal data class OfficeRelationship(val id: String, val type: String, val target: String)

internal fun officeRelationship(id: String, type: String, target: String) = OfficeRelationship(id, "$OFFICE_REL_NS/$type", target)

/** Removes invalid XML 1.0 code points, including lone UTF-16 surrogates. */
internal fun officeXml(value: String): String = buildString(value.length) {
    var i = 0
    while (i < value.length) {
        val cp = value.codePointAt(i)
        if (cp == 9 || cp == 10 || cp == 13 || cp in 0x20..0xD7FF || cp in 0xE000..0xFFFD || cp in 0x10000..0x10FFFF) {
            appendCodePoint(cp)
        }
        i += Character.charCount(cp)
    }
}

internal fun officeEscape(value: String): String = buildString(value.length) {
    for (char in officeXml(value)) {
        when (char) {
            '&' -> append("&amp;")
            '<' -> append("&lt;")
            '>' -> append("&gt;")
            '"' -> append("&quot;")
            '\'' -> append("&apos;")
            '\r' -> append("&#13;")
            '\n' -> append("&#10;")
            '\t' -> append("&#9;")
            else -> append(char)
        }
    }
}

internal class OfficeInput {
    private var textLength = 0

    fun text(value: Any?, field: String, max: Int = 32_767): String {
        require(value is String) { "$field must be text" }
        require(value.length <= max) { "$field exceeds $max characters" }
        textLength += value.length
        require(textLength <= 1_000_000) { "Office text exceeds 1,000,000 characters" }
        return officeXml(value)
    }

    fun optionalText(value: Any?, field: String, max: Int = 32_767): String? = value?.let { text(it, field, max) }

    fun list(value: Any?, field: String, max: Int): List<*> {
        require(value is List<*>) { "$field must be an array" }
        require(value.size <= max) { "$field exceeds $max items" }
        return value
    }
}

internal fun officeObject(value: Any?, field: String): Map<*, *> {
    require(value is Map<*, *>) { "$field must be an object" }
    return value
}

internal fun officeBoolean(value: Any?, field: String, default: Boolean = false): Boolean {
    require(value == null || value is Boolean) { "$field must be a boolean" }
    return value as? Boolean ?: default
}

internal fun officeNumber(value: Any?, field: String): Double {
    require(value is Number) { "$field must be a number" }
    return value.toDouble().also { require(it.isFinite()) { "$field must be finite" } }
}

internal fun officeStringSchema(description: String) = mapOf("type" to "string", "description" to description)

internal data class OfficeImage(val extension: String, val bytes: ByteArray, val width: Int, val height: Int)

private val PNG_SIGNATURE = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
private val JPEG_SOF = setOf(0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf)

private fun imageDimensions(bytes: ByteArray, extension: String): Pair<Int, Int> {
    fun byte(offset: Int) = bytes[offset].toInt() and 0xff
    fun short(offset: Int) = (byte(offset) shl 8) or byte(offset + 1)
    fun int(offset: Int) = (short(offset) shl 16) or short(offset + 2)
    if (extension == "png") {
        require(bytes.size >= 33 && PNG_SIGNATURE.indices.all { bytes[it] == PNG_SIGNATURE[it] } &&
            int(8) == 13 && int(12) == 0x49484452) { "invalid PNG image" }
        return int(16) to int(20)
    }
    require(bytes.size >= 12 && short(0) == 0xffd8) { "invalid JPEG image" }
    var offset = 2
    while (offset < bytes.size && byte(offset) == 0xff) {
        while (offset < bytes.size && byte(offset) == 0xff) offset++
        if (offset >= bytes.size) break
        val marker = byte(offset++)
        if (marker == 0xda || marker == 0xd9 || offset + 2 > bytes.size) break
        if (marker == 0x01 || marker in 0xd0..0xd7) continue
        val length = short(offset)
        if (length < 2 || offset + length > bytes.size) break
        if (marker in JPEG_SOF && length >= 8) return short(offset + 5) to short(offset + 3)
        offset += length
    }
    throw IllegalArgumentException("invalid JPEG image dimensions")
}
