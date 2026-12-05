package com.dshpocket.agent.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.net.URI
import java.nio.file.Path
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.parsers.SAXParserFactory
import javax.xml.transform.TransformerFactory
import javax.xml.transform.dom.DOMSource
import javax.xml.transform.stream.StreamResult
import org.w3c.dom.Document
import org.w3c.dom.Element
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.SAXException
import org.xml.sax.SAXParseException
import org.xml.sax.ext.DefaultHandler2

abstract class OfficeEditTool internal constructor(
    protected val workspace: Workspace,
    private val extension: String,
    name: String,
    description: String,
    operations: List<Map<String, Any>>,
) : AgentTool {
    final override val risk = ToolRisk.WRITE
    final override val spec = ToolSpec(
        name = name,
        description = "$description Apply operations in order, then save to a new path.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "sourcePath" to officeStringSchema("Existing workspace-relative .$extension file."),
                "outputPath" to officeStringSchema("New workspace-relative .$extension path. A bare name gets .$extension."),
                "operations" to mapOf("type" to "array", "minItems" to 1, "maxItems" to 100, "items" to mapOf("anyOf" to operations)),
            ),
            "required" to listOf("sourcePath", "outputPath", "operations"),
        ),
    )

    final override fun execute(call: ToolCall): ToolOutput = synchronized(workspace) {
        val input = OfficeInput()
        val sourcePath = call.arguments["sourcePath"] as? String ?: throw IllegalArgumentException("sourcePath must be text")
        val outputPath = call.arguments["outputPath"] as? String ?: throw IllegalArgumentException("outputPath must be text")
        val source = OfficeFiles.existing(workspace, sourcePath, setOf(extension), OfficeFiles.MAX_FILE_BYTES)
        val output = OfficeFiles.outputParts(outputPath, extension).fold(workspace.root.toRealPath(), Path::resolve)
        require(source != output) { "outputPath must differ from sourcePath" }
        val ops = input.list(call.arguments["operations"], "operations", 100).map { officeObject(it, "operation") }
        require(ops.isNotEmpty()) { "operations must not be empty" }
        OfficeFiles.publish(workspace, outputPath, extension) { stream ->
            EditableOfficePackage.open(source).use { pkg ->
                val summary = edit(pkg, ops, input)
                ZipOutputStream(stream).use(pkg::write)
                DocumentSummary(summary)
            }
        }
    }

    internal abstract fun edit(packageFile: EditableOfficePackage, operations: List<Map<*, *>>, input: OfficeInput): String
}

internal fun editOperation(type: String, properties: Map<String, Any>, vararg required: String): Map<String, Any> = mapOf(
    "type" to "object",
    "properties" to (mapOf("type" to mapOf("type" to "string", "enum" to listOf(type))) + properties),
    "required" to (listOf("type") + required),
)

internal fun officeIndex(value: Any?, field: String, max: Int): Int {
    val number = officeNumber(value, field)
    val index = number.toInt()
    require(index in 1..max && index.toDouble() == number) { "$field must be a whole number in 1..$max" }
    return index - 1
}

internal data class OfficePartRelationship(val id: String, val kind: String, val part: String)

/** Keeps the original part bytes unless a caller explicitly saves a changed part. */
internal class EditableOfficePackage private constructor(private val zip: ZipFile) : Closeable {
    private val entries = linkedMapOf<String, ZipEntry>()
    private val parsed = mutableMapOf<String, Document>()
    private val changed = linkedMapOf<String, Document>()
    private val added = linkedMapOf<String, ByteArray>()
    private val removed = hashSetOf<String>()
    private var parsedBytes = 0L
    private val relationshipNamespace by lazy {
        val type = relationshipsRoot(relationshipPart("")).children(OPC_REL_NS, "Relationship")
            .firstOrNull { it.getAttribute("Type").endsWith("/officeDocument") }?.getAttribute("Type")
        if (type == "$STRICT_OFFICE_REL_NS/officeDocument") STRICT_OFFICE_REL_NS else OFFICE_REL_NS
    }

    init {
        require(zip.size() <= MAX_PACKAGE_PARTS) { "Office package has too many parts" }
        var total = 0L
        for (entry in zip.entries()) {
            val name = entry.name.removeSuffix("/")
            require(validPartName(name) && entries.putIfAbsent(entry.name, entry) == null) { "Invalid or duplicate Office part" }
            require(entry.size in 0..(MAX_PACKAGE_BYTES - total)) { "Office package exceeds expanded size limit" }
            total += entry.size
        }
    }

    fun mainPart(): String = requireNotNull(relationships("").singleOrNull { it.kind == "officeDocument" }) {
        "Expected one Office document relationship"
    }.part

    val partNames: Set<String> get() = entries.keys

    fun hasPart(part: String): Boolean = part !in removed && (part in changed || part in added || part in entries)

    fun xml(part: String): Document = changed[part] ?: parsed.getOrPut(part) {
        val raw = bytes(part, minOf(MAX_EDIT_XML_PART, MAX_EDIT_XML_TOTAL - parsedBytes))
        parsedBytes += raw.size
        parseOfficeXml(raw)
    }

    fun bytes(part: String, maxBytes: Long): ByteArray {
        require(hasPart(part)) { "Missing Office part: $part" }
        added[part]?.let {
            require(it.size <= maxBytes) { "Office part exceeds size limit" }
            return it
        }
        val entry = requireNotNull(entries[part]) { "Missing original Office part: $part" }
        require(!entry.isDirectory && entry.size in 0..maxBytes) { "Office part exceeds size limit" }
        val output = ByteArrayOutputStream(entry.size.toInt())
        copyEntry(entry, output)
        return output.toByteArray()
    }

    fun save(part: String, document: Document) {
        require(hasPart(part)) { "Missing Office part: $part" }
        changed[part] = document
    }

    fun addPart(part: String, document: Document, contentType: String) {
        addType(part, contentType)
        changed[part] = document
    }

    fun addBinaryPart(part: String, bytes: ByteArray, contentType: String) {
        addType(part, contentType)
        added[part] = bytes
    }

    fun uniquePart(preferred: String): String {
        var part = preferred
        var index = 2
        while (hasPart(part) || part in removed || hasPart(relationshipPart(part))) {
            part = "${preferred.substringBeforeLast('.')}-${index++}.${preferred.substringAfterLast('.')}"
        }
        return part
    }

    fun relationships(source: String): List<OfficePartRelationship> {
        val part = relationshipPart(source)
        if (!hasPart(part)) return emptyList()
        val root = relationshipsRoot(part)
        val ids = hashSetOf<String>()
        return root.children(OPC_REL_NS, "Relationship").mapNotNull { element ->
            val id = element.getAttribute("Id")
            require(id.isNotBlank() && ids.add(id)) { "Invalid or duplicate Office relationship ID" }
            val type = element.getAttribute("Type")
            // In-package relationships are resolved as ZIP part names only.
            if (element.getAttribute("TargetMode").equals("External", ignoreCase = true) ||
                type.substringBeforeLast('/') !in setOf(OFFICE_REL_NS, STRICT_OFFICE_REL_NS)
            ) return@mapNotNull null
            val target = resolveOfficeTarget(source, element.getAttribute("Target"))
            OfficePartRelationship(id, type.substringAfterLast('/'), target)
        }
    }

    fun incomingRelationships(targetPart: String): List<Pair<String, OfficePartRelationship>> = buildList {
        for (part in entries.keys + changed.keys) {
            if (!part.endsWith(".rels") || part in removed) continue
            val source = when {
                part.startsWith("_rels/") -> part.removePrefix("_rels/").removeSuffix(".rels")
                "/_rels/" in part -> part.replace("/_rels/", "/").removeSuffix(".rels")
                else -> continue
            }
            for (relationship in relationships(source)) {
                if (relationship.part == targetPart) add(source to relationship)
            }
        }
    }

    fun addRelationship(source: String, kind: String, targetPart: String): String {
        require(hasPart(targetPart)) { "Missing Office relationship target: $targetPart" }
        val part = relationshipPart(source)
        val root = if (hasPart(part)) relationshipsRoot(part) else {
            parseOfficeXml("<Relationships xmlns=\"$OPC_REL_NS\"/>").documentElement
        }
        val ids = root.children(OPC_REL_NS, "Relationship").mapTo(hashSetOf()) { it.getAttribute("Id") }
        val id = generateSequence(1) { it + 1 }.map { "rId$it" }.first { it !in ids }
        root.addElement(OPC_REL_NS, root.qualified("Relationship")).apply {
            setAttribute("Id", id)
            setAttribute("Type", "$relationshipNamespace/$kind")
            val base = source.split('/').dropLast(1)
            val target = targetPart.split('/')
            val common = base.zip(target).takeWhile { (left, right) -> left == right }.size
            val relative = "../".repeat(base.size - common) + target.drop(common).joinToString("/")
            setAttribute("Target", URI(null, null, relative, null).toASCIIString())
        }
        changed[part] = root.ownerDocument
        return id
    }

    fun removeRelationship(source: String, id: String) {
        val part = relationshipPart(source)
        val root = relationshipsRoot(part)
        val relation = requireNotNull(root.children(OPC_REL_NS, "Relationship").singleOrNull { it.getAttribute("Id") == id }) {
            "Missing Office relationship: $id"
        }
        root.removeChild(relation)
        save(part, root.ownerDocument)
    }

    fun removePart(part: String) {
        for (name in listOf(part, relationshipPart(part))) {
            changed.remove(name)
            added.remove(name)
            parsed.remove(name)
            removed.add(name)
        }
        val root = typesRoot()
        root.children(OPC_CONTENT_NS, "Override").firstOrNull { overridePart(it) == part }?.let { override ->
            root.removeChild(override)
            save(CONTENT_TYPES, root.ownerDocument)
        }
    }

    fun write(output: ZipOutputStream) {
        val names = (entries.keys + changed.keys + added.keys).filterNot { it in removed }
        require(names.size <= MAX_PACKAGE_PARTS) { "Office package has too many parts" }
        var total = 0L
        for (name in names) {
            val original = entries[name]
            val updated = changed[name]?.let(::serializeOfficeXml) ?: added[name]
            val size = updated?.size?.toLong() ?: requireNotNull(original).size
            require(size in 0..(MAX_PACKAGE_BYTES - total)) { "Office package exceeds expanded size limit" }
            total += size
            output.putNextEntry(ZipEntry(name).apply { original?.let { time = it.time } })
            if (updated != null) output.write(updated) else copyEntry(requireNotNull(original), output)
            output.closeEntry()
        }
    }

    private fun addType(part: String, type: String) {
        require(validPartName(part) && !hasPart(part) && part !in removed) { "Invalid or duplicate Office part: $part" }
        val root = typesRoot()
        require(root.children(OPC_CONTENT_NS, "Override").none { overridePart(it) == part }) { "Duplicate Office content type" }
        root.addElement(OPC_CONTENT_NS, root.qualified("Override")).apply {
            setAttribute("PartName", URI(null, null, "/$part", null).toASCIIString())
            setAttribute("ContentType", type)
        }
        save(CONTENT_TYPES, root.ownerDocument)
    }

    private fun overridePart(element: Element): String = resolveOfficeTarget("", element.getAttribute("PartName"))

    private fun typesRoot(): Element = xml(CONTENT_TYPES).documentElement.also {
        require(it.namespaceURI == OPC_CONTENT_NS && it.localName == "Types") { "Invalid Office content types" }
    }

    private fun relationshipsRoot(part: String): Element = xml(part).documentElement.also {
        require(it.namespaceURI == OPC_REL_NS && it.localName == "Relationships") { "Invalid Office relationships" }
    }

    private fun copyEntry(entry: ZipEntry, output: java.io.OutputStream) {
        var size = 0L
        val checksum = CRC32()
        zip.getInputStream(entry).use { input ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                size += count
                require(size <= entry.size) { "Office ZIP entry exceeds declared size" }
                checksum.update(buffer, 0, count)
                output.write(buffer, 0, count)
            }
        }
        require(size == entry.size && checksum.value == entry.crc) { "Invalid Office ZIP checksum" }
    }

    override fun close() = zip.close()

    companion object {
        fun open(path: Path): EditableOfficePackage {
            val zip = ZipFile(path.toFile())
            try {
                return EditableOfficePackage(zip)
            } catch (error: Exception) {
                zip.close()
                throw error
            }
        }
    }
}

/** Read-only access for attachment previews, using the same ZIP limits and integrity checks as edits. */
class OfficePreviewParts private constructor(private val parts: EditableOfficePackage) : Closeable {
    val names: Set<String> get() = parts.partNames
    fun read(name: String, limit: Int): ByteArray? = if (parts.hasPart(name)) parts.bytes(name, limit.toLong()) else null
    override fun close() = parts.close()
    companion object {
        fun open(path: Path) = OfficePreviewParts(EditableOfficePackage.open(path))
    }
}

private const val OPC_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
private const val OPC_CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
private const val STRICT_OFFICE_REL_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships"
private const val CONTENT_TYPES = "[Content_Types].xml"
private const val MAX_PACKAGE_PARTS = 1024
private const val MAX_PACKAGE_BYTES = 64L * 1024 * 1024
private const val MAX_EDIT_XML_PART = 8L * 1024 * 1024
private const val MAX_EDIT_XML_TOTAL = 16L * 1024 * 1024

private fun relationshipPart(source: String): String {
    val parent = source.substringBeforeLast('/', "")
    return (if (parent.isEmpty()) "" else "$parent/") + "_rels/${source.substringAfterLast('/')}.rels"
}

private fun validPartName(name: String): Boolean = name.length in 1..1024 &&
    name.none { it == '\\' || it.isISOControl() } && name.split('/').all { it.isNotEmpty() && it != "." && it != ".." }

private fun resolveOfficeTarget(source: String, raw: String): String {
    val uri = URI.create(raw)
    require(uri.scheme == null && uri.rawAuthority == null && uri.rawQuery == null && uri.rawFragment == null &&
        !encodedSeparator.containsMatchIn(raw)
    ) { "Invalid Office relationship target" }
    val path = requireNotNull(uri.path).also { require(it.isNotBlank()) { "Empty Office relationship target" } }
    val segments = if (path.startsWith('/')) mutableListOf() else source.split('/').dropLast(1).toMutableList()
    for (segment in path.removePrefix("/").split('/')) {
        when (segment) {
            "." -> Unit
            ".." -> {
                require(segments.isNotEmpty()) { "Office relationship escapes package" }
                segments.removeAt(segments.lastIndex)
            }
            else -> segments.add(segment)
        }
    }
    return segments.joinToString("/").also { require(validPartName(it)) { "Invalid Office part name" } }
}

private val encodedSeparator = Regex("(?i)%2f|%5c")

internal fun parseOfficeXml(xml: String): Document = parseOfficeXml(xml.toByteArray(Charsets.UTF_8))

private fun parseOfficeXml(bytes: ByteArray): Document {
    require(bytes.size.toLong() in 1..MAX_EDIT_XML_PART) { "Office XML exceeds size limit" }
    val guard = OfficeXmlGuard()
    return try {
        // Android and desktop JAXP support different parser flags. Verify the same
        // byte array has no DTD or external entities before handing it to DOM.
        SAXParserFactory.newInstance().apply { isNamespaceAware = true }.newSAXParser().xmlReader.apply {
            contentHandler = guard
            errorHandler = guard
            entityResolver = guard
            setProperty("http://xml.org/sax/properties/lexical-handler", guard)
        }.parse(InputSource(ByteArrayInputStream(bytes)))
        DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }.newDocumentBuilder().apply {
            setEntityResolver(guard)
            setErrorHandler(guard)
        }.parse(ByteArrayInputStream(bytes))
    } catch (error: SAXException) {
        throw IllegalArgumentException("Invalid Office XML: ${error.message}", error)
    }
}

private class OfficeXmlGuard : DefaultHandler2() {
    private var depth = 0
    private var nodes = 0

    override fun startDTD(name: String?, publicId: String?, systemId: String?) {
        throw SAXException("DTDs are forbidden in Office documents")
    }

    override fun resolveEntity(publicId: String?, systemId: String?): InputSource =
        throw SAXException("External entities are forbidden in Office documents")

    override fun resolveEntity(name: String?, publicId: String?, baseURI: String?, systemId: String?): InputSource =
        throw SAXException("External entities are forbidden in Office documents")

    override fun error(error: SAXParseException) { throw error }
    override fun fatalError(error: SAXParseException) { throw error }

    override fun startElement(uri: String, localName: String, qName: String, attributes: Attributes) {
        nodes += 1 + attributes.length
        require(++depth <= 64 && nodes <= 500_000) { "Office XML exceeds structural limits" }
    }

    override fun endElement(uri: String, localName: String, qName: String) { depth-- }
}

private fun serializeOfficeXml(document: Document): ByteArray {
    val output = object : ByteArrayOutputStream() {
        override fun write(bytes: ByteArray, offset: Int, length: Int) {
            require(length <= MAX_EDIT_XML_PART - size()) { "Edited Office XML exceeds size limit" }
            super.write(bytes, offset, length)
        }

        override fun write(value: Int) {
            require(size() < MAX_EDIT_XML_PART) { "Edited Office XML exceeds size limit" }
            super.write(value)
        }
    }
    TransformerFactory.newInstance().newTransformer().transform(DOMSource(document), StreamResult(output))
    return output.toByteArray()
}

internal fun Element.children(namespace: String, name: String): List<Element> = buildList {
    var node = firstChild
    while (node != null) {
        if (node is Element && node.namespaceURI == namespace && (name == "*" || node.localName == name)) add(node)
        node = node.nextSibling
    }
}

internal fun Element.elements(namespace: String, name: String): List<Element> =
    getElementsByTagNameNS(namespace, name).let { nodes -> List(nodes.length) { nodes.item(it) as Element } }

internal fun Element.addElement(namespace: String, qualifiedName: String): Element =
    ownerDocument.createElementNS(namespace, qualifiedName).also(::appendChild)

private fun Element.qualified(name: String) = prefix?.let { "$it:$name" } ?: name

/** Edits matching text in place, retaining the first run's style and the last run's suffix. */
internal fun replaceOfficeText(
    nodes: List<Element>,
    find: String,
    replacement: String,
    input: OfficeInput,
    maxLength: Int = MAX_EDIT_XML_PART.toInt(),
): Boolean {
    require(find.isNotEmpty()) { "find must not be empty" }
    if (nodes.isEmpty() || find == replacement) return false
    val originals = nodes.map { it.textContent.orEmpty() }
    val fullText = originals.joinToString("")
    var match = fullText.indexOf(find)
    if (match < 0) return false
    val results = originals.map { StringBuilder(it.length) }
    var nodeIndex = 0
    var position = 0
    var nodeEnd = originals.first().length
    var resultLength = fullText.length.toLong()
    fun seek(end: Int, copy: Boolean) {
        while (position < end) {
            val original = originals[nodeIndex]
            val stop = minOf(nodeEnd, end)
            if (copy) results[nodeIndex].append(original, original.length - (nodeEnd - position), original.length - (nodeEnd - stop))
            position = stop
            if (position == nodeEnd && nodeIndex < nodes.lastIndex) nodeEnd += originals[++nodeIndex].length
        }
    }
    while (match >= 0) {
        resultLength += replacement.length - find.length
        require(resultLength <= maxLength) { "Replacement text exceeds Office limit" }
        input.reserveEditedText(replacement.length.toLong())
        seek(match, copy = true)
        while (nodeEnd == position && nodeIndex < nodes.lastIndex) nodeEnd += originals[++nodeIndex].length
        results[nodeIndex].append(replacement)
        seek(match + find.length, copy = false)
        match = fullText.indexOf(find, position)
    }
    seek(fullText.length, copy = true)
    for ((index, node) in nodes.withIndex()) {
        val text = results[index].toString()
        if (text != originals[index]) {
            node.textContent = text
            if (node.namespaceURI != PPT_DRAWING_NS &&
                (text.firstOrNull()?.isWhitespace() == true || text.lastOrNull()?.isWhitespace() == true)
            ) {
                node.setAttributeNS(XMLConstants.XML_NS_URI, "xml:space", "preserve")
            }
        }
    }
    return true
}
