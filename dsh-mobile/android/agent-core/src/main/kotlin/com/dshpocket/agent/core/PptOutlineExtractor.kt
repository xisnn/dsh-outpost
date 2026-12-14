package com.dshpocket.agent.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URI
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.util.zip.CRC32
import java.util.zip.ZipFile
import javax.xml.parsers.SAXParserFactory
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.SAXException
import org.xml.sax.ext.DefaultHandler2

/** Extracts text and picture counts from ZIP parts. No assets are inflated or rendered. */
object PptOutlineExtractor {
    fun extract(file: Path): String = extract(file, null, workspaceRead = false)

    internal fun readWorkspace(file: Path, pages: String?): String = extract(file, pages, workspaceRead = true)

    private fun extract(file: Path, pages: String?, workspaceRead: Boolean): String {
        require(Files.isRegularFile(file, NOFOLLOW_LINKS)) { "PowerPoint file is unavailable" }
        require(Files.size(file) in 1..OfficeFiles.MAX_FILE_BYTES) { "PowerPoint file is empty or too large" }
        return try {
            ZipFile(file.toFile()).use { Archive(it).outline(pages, workspaceRead) }
        } catch (error: IOException) {
            throw IllegalArgumentException("Invalid PowerPoint package", error)
        } catch (error: SAXException) {
            throw IllegalArgumentException("Invalid PowerPoint XML", error)
        }
    }

    private class Archive(private val zip: ZipFile) {
        private val xmlFactory = SAXParserFactory.newInstance().apply { isNamespaceAware = true }
        private var xmlBytes = 0L

        init {
            require(zip.size() <= 1024) { "PowerPoint package has too many parts" }
            val names = hashSetOf<String>()
            var total = 0L
            for (entry in zip.entries()) {
                require(names.add(entry.name)) { "Duplicate PowerPoint part" }
                require(entry.size in 0..(64L * 1024 * 1024 - total)) { "PowerPoint package expands beyond preview limit" }
                total += entry.size
            }
        }

        fun outline(pages: String?, workspaceRead: Boolean): String {
            val document = requireNotNull(relationships("").singleOrNull { it.type == "officeDocument" }) {
                "Expected one PowerPoint presentation relationship"
            }
            val presentation = document.part
            val root = xml(presentation, PPT_NS, "presentation")
            val ids = root.child(PPT_NS, "sldIdLst")?.children.orEmpty().filter { it.isElement(PPT_NS, "sldId") }
            val rels = relationships(presentation).associateBy { it.id }
            val selected = if (workspaceRead) workspacePages(pages, ids.size) else 1..minOf(MAX_PPT_SLIDES, ids.size)
            val slides = mutableListOf<Slide>()
            var remaining = AgentLoop.MAX_TOOL_RESULT_CHARS - 256
            for (number in selected) {
                val relation = rels[ids[number - 1].relationshipId]
                require(relation?.type == "slide") { "Missing PowerPoint slide relationship" }
                val slide = slide(requireNotNull(relation).part, number, workspaceRead)
                val length = if (workspaceRead) slide.value.toString().length + 1 else 0
                if (length > remaining) break
                slides += slide
                remaining -= length
            }
            return buildJsonObject {
                put("slideCount", ids.size)
                put("truncated", ids.size > slides.size || slides.any { it.truncated })
                val next = selected.first + slides.size
                if (workspaceRead && next <= ids.size) put("nextPage", next)
                put("slides", buildJsonArray { slides.forEach { add(it.value) } })
            }.toString()
        }

        private fun workspacePages(pages: String?, count: Int): IntRange {
            if (pages == null) return 1..minOf(4, count)
            val range = pages.split('-', limit = 2)
            val start = range.first().trim().toIntOrNull()
            val end = range.getOrNull(1)?.trim()?.toIntOrNull() ?: start.takeIf { range.size == 1 }
            require(start != null && end != null && start in 1..count && end in start..count && end - start < 4) {
                "Expected one slide or a range of up to four slides within 1..$count"
            }
            return start..end
        }

        private fun slide(part: String, index: Int, workspaceRead: Boolean): Slide {
            val spTree = xml(part, PPT_NS, "sld").child(PPT_NS, "cSld")?.child(PPT_NS, "spTree")
            requireNotNull(spTree) { "Missing slide shape tree" }
            val shapes = spTree.descendants(PPT_NS, "sp").filterNot { it.isFooter() }
                .map { it to it.paragraphs().filter(String::isNotBlank) }.filter { it.second.isNotEmpty() }.toList()
            val titleShape = shapes.firstOrNull { (shape, _) ->
                shape.placeholder() in setOf("title", "ctrTitle") || shape.label().endsWith(" title", ignoreCase = true)
            } ?: shapes.firstOrNull()
            val title = titleShape?.second?.joinToString(" ").orEmpty()
            val items = shapes.asSequence().filter { it !== titleShape }.flatMap { it.second.asSequence() }.take(25).toList()
            val rows = spTree.descendants(PPT_DRAWING_NS, "tr").take(13).map { row ->
                row.children.asSequence().filter { it.isElement(PPT_DRAWING_NS, "tc") }.take(9)
                    .map { it.paragraphs().joinToString(" ").trim() }.toList()
            }.toList()
            val notes = relationships(part).singleOrNull { it.type == "notesSlide" }?.let { note ->
                xml(note.part, PPT_NS, "notes").descendants(PPT_NS, "sp").filter { it.placeholder() == "body" }
                    .flatMap { it.paragraphs().asSequence() }.joinToString("\n").trim()
            }.orEmpty()
            val itemLimit = if (workspaceRead) 80 else 480
            val cellLimit = if (workspaceRead) 32 else 240
            val notesLimit = if (workspaceRead) 1_400 else 4_000
            val truncated = items.size > 24 || rows.size > 12 || rows.any { row -> row.size > 8 || row.any { it.length > cellLimit } } ||
                title.length > 240 || items.any { it.length > itemLimit } || notes.length > notesLimit
            return Slide(truncated, buildJsonObject {
                put("index", index)
                put("title", title.excerpt(240))
                put("items", buildJsonArray { items.take(24).forEach { add(it.excerpt(itemLimit)) } })
                put("tableRows", buildJsonArray {
                    rows.take(12).forEach { row -> add(buildJsonArray { row.take(8).forEach { add(it.excerpt(cellLimit)) } }) }
                })
                put("imageCount", spTree.descendants(PPT_NS, "pic").count { pic ->
                    pic.descendants(PPT_DRAWING_NS, "blip").any { it.embedded }
                })
                put("notes", notes.excerpt(notesLimit))
            })
        }

        private fun relationships(source: String): List<Relationship> {
            val parent = source.substringBeforeLast('/', "")
            val prefix = if (parent.isEmpty()) "" else "$parent/"
            val part = "${prefix}_rels/${source.substringAfterLast('/')}.rels"
            if (source.isNotEmpty() && zip.getEntry(part) == null) return emptyList()
            val root = xml(part, PACKAGE_REL_NS, "Relationships")
            val ids = hashSetOf<String>()
            return root.children.filter { it.isElement(PACKAGE_REL_NS, "Relationship") }.mapNotNull { child ->
                val id = child.attributes.getValue("Id")
                require(ids.add(id)) { "Duplicate PowerPoint relationship" }
                val type = child.attributes.getValue("Type")
                val kind = type.substringAfterLast('/')
                if (child.attributes["TargetMode"] == "External" || kind !in OUTLINE_RELATIONSHIPS ||
                    type.substringBeforeLast('/') !in setOf(OFFICE_REL_NS, STRICT_REL_NS)) return@mapNotNull null
                Relationship(id, kind, resolveTarget(source, child.attributes.getValue("Target")))
            }
        }

        private fun xml(part: String, ns: String, name: String): XmlElement {
            val entry = requireNotNull(zip.getEntry(part)) { "Missing PowerPoint part" }
            require(!entry.isDirectory && entry.size in 1..MAX_XML_PART && entry.size <= MAX_XML_TOTAL - xmlBytes) {
                "PowerPoint XML exceeds preview limits"
            }
            val bytes = zip.getInputStream(entry).use { input ->
                val output = ByteArrayOutputStream(entry.size.toInt())
                val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    require(output.size() + count <= entry.size) { "PowerPoint ZIP entry exceeds declared size" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            }
            require(bytes.size.toLong() == entry.size && CRC32().apply { update(bytes) }.value == entry.crc) {
                "Invalid PowerPoint ZIP entry checksum"
            }
            xmlBytes += bytes.size
            val handler = OutlineXmlHandler()
            xmlFactory.newSAXParser().xmlReader.apply {
                contentHandler = handler
                entityResolver = handler
                errorHandler = handler
                setProperty("http://xml.org/sax/properties/lexical-handler", handler)
            }.parse(InputSource(ByteArrayInputStream(bytes)))
            return requireNotNull(handler.root).also { require(it.isElement(ns, name)) { "Unexpected PowerPoint XML part" } }
        }
    }
}

private data class Slide(val truncated: Boolean, val value: kotlinx.serialization.json.JsonObject)
private data class Relationship(val id: String, val type: String, val part: String)
private const val PACKAGE_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
private const val STRICT_REL_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships"
private const val MAX_XML_PART = 1024L * 1024
private const val MAX_XML_TOTAL = 16L * 1024 * 1024
private val OUTLINE_RELATIONSHIPS = setOf("officeDocument", "slide", "notesSlide")

/** Resolves OPC relative targets, including notes' ../ prefix, inside this ZIP only. */
private fun resolveTarget(source: String, raw: String): String {
    val uri = URI.create(raw)
    require(uri.scheme == null && uri.rawAuthority == null && uri.rawQuery == null && uri.rawFragment == null) {
        "Invalid PowerPoint relationship target"
    }
    val path = uri.path
    require(!path.isNullOrBlank() && '\\' !in path && path.none(Char::isISOControl)) { "Invalid PowerPoint part path" }
    val segments = if (path.startsWith('/') || '/' !in source) mutableListOf()
        else source.substringBeforeLast('/').split('/').toMutableList()
    for (segment in path.removePrefix("/").split('/')) {
        when (segment) {
            "", "." -> Unit
            ".." -> {
                require(segments.isNotEmpty()) { "PowerPoint relationship escapes package" }
                segments.removeAt(segments.lastIndex)
            }
            else -> segments.add(segment)
        }
    }
    require(segments.isNotEmpty()) { "Empty PowerPoint part path" }
    return segments.joinToString("/")
}

private class XmlElement(val ns: String, val name: String, attrs: Attributes) {
    val children = mutableListOf<XmlElement>()
    val attributes = if (ns == PACKAGE_REL_NS && name == "Relationship") {
        listOf("Id", "Type", "Target", "TargetMode").mapNotNull { key -> attrs.getValue(key)?.let { key to it } }.toMap()
    } else emptyMap()
    val label = attrs.getValue("name").orEmpty()
    val type = attrs.getValue("type").orEmpty()
    val relationshipId = attrs.getValue(OFFICE_REL_NS, "id") ?: attrs.getValue(STRICT_REL_NS, "id")
    val embedded = attrs.getValue(OFFICE_REL_NS, "embed") != null || attrs.getValue(STRICT_REL_NS, "embed") != null
    val text = if (isElement(PPT_DRAWING_NS, "t")) StringBuilder() else null

    fun isElement(namespace: String, localName: String) = ns == namespace && name == localName
    fun child(namespace: String, localName: String) = children.firstOrNull { it.isElement(namespace, localName) }
    fun descendants(namespace: String, localName: String): Sequence<XmlElement> = sequence {
        for (child in children) {
            if (child.isElement(namespace, localName)) yield(child)
            yieldAll(child.descendants(namespace, localName))
        }
    }

    fun paragraphs() = descendants(PPT_DRAWING_NS, "p").map { paragraph ->
        buildString {
            for (run in paragraph.children) {
                if (run.isElement(PPT_DRAWING_NS, "br")) append('\n')
                else run.child(PPT_DRAWING_NS, "t")?.text?.let { append(it) }
            }
        }.trim()
    }.toList()

    private fun shapeProperties() = child(PPT_NS, "nvSpPr")
    fun placeholder() = shapeProperties()?.child(PPT_NS, "nvPr")?.child(PPT_NS, "ph")?.type
    fun label() = shapeProperties()?.child(PPT_NS, "cNvPr")?.label.orEmpty()
    fun isFooter() = placeholder() in setOf("ftr", "dt", "sldNum", "hdr") ||
        label().matches(Regex("(?:Footer|Page) [0-9]+"))
}

private class OutlineXmlHandler : DefaultHandler2() {
    private val stack = mutableListOf<XmlElement>()
    private var nodes = 0
    var root: XmlElement? = null
        private set

    override fun startDTD(name: String?, publicId: String?, systemId: String?) {
        throw SAXException("DTDs are forbidden in PowerPoint outlines")
    }

    override fun resolveEntity(publicId: String?, systemId: String?): InputSource =
        throw SAXException("External entities are forbidden in PowerPoint outlines")

    override fun resolveEntity(name: String?, publicId: String?, baseURI: String?, systemId: String?): InputSource =
        throw SAXException("External entities are forbidden in PowerPoint outlines")

    override fun startElement(uri: String, localName: String, qName: String, attributes: Attributes) {
        require(stack.size < 48 && ++nodes <= 30_000) { "PowerPoint XML is too complex for preview" }
        val namespace = when (uri) {
            "http://purl.oclc.org/ooxml/presentationml/main" -> PPT_NS
            "http://purl.oclc.org/ooxml/drawingml/main" -> PPT_DRAWING_NS
            else -> uri
        }
        val node = XmlElement(namespace, localName, attributes)
        if (stack.isEmpty()) root = node else stack.last().children.add(node)
        stack.add(node)
    }

    override fun characters(chars: CharArray, start: Int, length: Int) {
        stack.lastOrNull()?.text?.append(chars, start, length)
    }

    override fun endElement(uri: String, localName: String, qName: String) {
        stack.removeAt(stack.lastIndex)
    }
}

private fun String.excerpt(limit: Int): String {
    if (length <= limit) return this
    val end = if (this[limit - 1].isHighSurrogate()) limit - 1 else limit
    return take(end).trimEnd() + "…"
}
