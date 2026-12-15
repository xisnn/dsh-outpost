package com.dshpocket.agent.core

import javax.xml.XMLConstants.XML_NS_URI
import org.w3c.dom.Element

class DocEditWordTool(workspace: Workspace) : OfficeEditTool(
    workspace,
    "docx",
    "doc_edit_word",
    "Edit an existing local .docx file and deliver a new .docx file. Use replace_text for a literal substitution in the original paragraphs. Operations run in order.",
    WORD_EDIT_OPERATIONS,
) {
    internal override fun edit(packageFile: EditableOfficePackage, operations: List<Map<*, *>>, input: OfficeInput): String {
        val editor = WordEditor(packageFile, input)
        operations.forEach(editor::apply)
        editor.save()
        return "Word 文档 · ${operations.size} 项编辑"
    }
}

private fun wordIndexSchema(description: String) = mapOf("type" to "integer", "minimum" to 1, "description" to description)

private val WORD_PARAGRAPH_EDIT = WORD_RUN + mapOf(
    "runs" to mapOf("type" to "array", "items" to mapOf("type" to "object", "properties" to WORD_RUN, "required" to listOf("text"))),
    "alignment" to mapOf("type" to "string", "enum" to WORD_ALIGNMENTS),
)
private val WORD_TABLE_VALUE = mapOf("anyOf" to listOf("string", "number", "boolean", "null").map { mapOf("type" to it) })
private val WORD_TABLE_ROW = mapOf("type" to "array", "items" to WORD_TABLE_VALUE)
private val WORD_EDIT_OPERATIONS = listOf(
    editOperation("replace_text", mapOf(
        "find" to officeStringSchema("Nonempty, case-sensitive literal text. Matches may cross runs within a paragraph."),
        "replacement" to officeStringSchema("Replacement text. An empty string deletes matched text."),
    ), "find", "replacement"),
    editOperation("append_heading", WORD_PARAGRAPH_EDIT + (
        "level" to mapOf("type" to "integer", "minimum" to 1, "maximum" to 3)
    ), "level"),
    editOperation("append_paragraph", WORD_PARAGRAPH_EDIT),
    editOperation("append_bullet_list", mapOf(
        "items" to mapOf("type" to "array", "items" to mapOf("type" to "string")),
    ), "items"),
    editOperation("append_table", mapOf(
        "headers" to WORD_TABLE_ROW,
        "rows" to mapOf("type" to "array", "items" to WORD_TABLE_ROW),
    ), "rows"),
    editOperation("update_table_cell", mapOf(
        "tableIndex" to wordIndexSchema("1-based table index in document order, including nested tables."),
        "rowIndex" to wordIndexSchema("1-based row index in the table, including the header."),
        "columnIndex" to wordIndexSchema("1-based position among the row's cells. A horizontally merged cell occupies one position."),
        "text" to officeStringSchema("New text for this cell."),
    ), "tableIndex", "rowIndex", "columnIndex", "text"),
)

private class WordEditor(private val pkg: EditableOfficePackage, private val input: OfficeInput) {
    private val part = pkg.mainPart()
    private val document = pkg.xml(part)
    private val root = document.documentElement
    private val ns = root.namespaceURI
    private val body: Element
    private val content = WordBlockContent(input)
    private var bodyChanged = false
    private var bulletNumber: Int? = null

    init {
        require(root.localName == "document" && ns in setOf(
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main",
        )) {
            "invalid Word document part"
        }
        body = root.children(ns, "body").singleOrNull() ?: throw IllegalArgumentException("Word document needs a body")
    }

    fun apply(operation: Map<*, *>) {
        when (val type = operation["type"]) {
            "replace_text" -> replace(operation)
            "append_heading" -> {
                val level = officeIndex(operation["level"], "level", 3) + 1
                append(buildString { paragraph(content.runs(operation), "Heading$level", content.alignment(operation)) })
            }
            "append_paragraph" -> append(buildString { paragraph(content.runs(operation), alignment = content.alignment(operation)) })
            "append_bullet_list" -> {
                val items = input.list(operation["items"], "items", 300)
                require(items.isNotEmpty()) { "items must not be empty" }
                val id = bulletNumber ?: addBulletNumbering().also { bulletNumber = it }
                append(buildString {
                    for (item in items) paragraph(wordRun(input.text(item, "list item")), numId = id)
                })
            }
            "append_table" -> append(buildString { with(content) { table(operation) } })
            "update_table_cell" -> updateTableCell(operation)
            else -> throw IllegalArgumentException("unsupported Word edit operation: $type")
        }
    }

    fun save() {
        if (bodyChanged) pkg.save(part, document)
    }

    private fun fragment(xml: String): List<Element> = parseOfficeXml("<w:fragment xmlns:w=\"$ns\">$xml</w:fragment>")
        .documentElement.children(ns, "*")

    private fun append(xml: String) {
        val section = body.children(ns, "sectPr").lastOrNull()
        for (element in fragment(xml)) body.insertBefore(document.importNode(element, true), section)
        bodyChanged = true
    }

    private fun replace(operation: Map<*, *>) {
        val find = input.text(operation["find"], "find")
        val replacement = input.text(operation["replacement"], "replacement")
        require(find.isNotEmpty()) { "find must not be empty" }
        if (find == replacement) return
        fun replaceIn(parent: Element): Boolean {
            var changed = false
            for (paragraph in parent.elements(ns, "p")) {
                for (nodes in wordTextGroups(paragraph, ns)) {
                    if (replaceOfficeText(nodes, find, replacement, input)) {
                        changed = true
                        if (replacement.any { it in "\r\n\t" }) nodes.forEach(::expandTextControls)
                    }
                }
            }
            return changed
        }
        if (replaceIn(body)) bodyChanged = true
        val stories = pkg.relationships(part).filter {
            it.kind in setOf("header", "footer", "footnotes", "endnotes", "comments")
        }.map { it.part }.distinct()
        for (story in stories) {
            val storyDocument = pkg.xml(story)
            if (replaceIn(storyDocument.documentElement)) pkg.save(story, storyDocument)
        }
    }

    private fun updateTableCell(operation: Map<*, *>) {
        val tables = body.elements(ns, "tbl")
        val table = tables[officeIndex(operation["tableIndex"], "tableIndex", tables.size)]
        val rows = wordStructuralChildren(table, ns, "tr")
        val row = rows[officeIndex(operation["rowIndex"], "rowIndex", rows.size)]
        val cells = wordStructuralChildren(row, ns, "tc")
        val cell = cells[officeIndex(operation["columnIndex"], "columnIndex", cells.size)]
        val text = input.text(operation["text"], "text")
        val paragraphs = wordStructuralChildren(cell, ns, "p")
        val controls = mutableListOf<Element>()
        val texts = paragraphs.flatMap { wordTextGroups(it, ns, controls).flatten() }
        controls.forEach { it.parentNode.removeChild(it) }
        val firstText = texts.firstOrNull()
        if (firstText != null) {
            firstText.textContent = text
            if (text.isNotEmpty()) firstText.setAttributeNS(XML_NS_URI, "xml:space", "preserve")
            expandTextControls(firstText)
            texts.drop(1).forEach { it.textContent = "" }
        } else if (text.isNotEmpty() || paragraphs.isEmpty()) {
            val paragraph = paragraphs.firstOrNull() ?: cell.addElement(ns, "w:p")
            val run = paragraph.children(ns, "r").firstOrNull() ?: paragraph.addElement(ns, "w:r")
            val newText = run.addElement(ns, "w:t")
            newText.textContent = text
            newText.setAttributeNS(XML_NS_URI, "xml:space", "preserve")
            expandTextControls(newText)
        }
        bodyChanged = true
    }

    private fun expandTextControls(text: Element) {
        val value = text.textContent
        if (value.none { it in "\r\n\t" }) return
        val run = text.parentNode
        val rendered = fragment(wordRun(value)).single()
        for (child in rendered.children(ns, "*")) run.insertBefore(text.ownerDocument.importNode(child, true), text)
        run.removeChild(text)
    }

    private fun addBulletNumbering(): Int {
        val relationship = pkg.relationships(part).firstOrNull { it.kind == "numbering" }
        val numbering = relationship?.let { pkg.xml(it.part) }
            ?: parseOfficeXml("<w:numbering xmlns:w=\"$ns\"/>")
        val numberRoot = numbering.documentElement
        require(numberRoot.namespaceURI == ns && numberRoot.localName == "numbering") { "invalid Word numbering part" }
        fun availableId(element: String, attribute: String, start: Int): Int {
            val used = numberRoot.children(ns, element).mapNotNull { it.getAttributeNS(ns, attribute).toIntOrNull() }.toHashSet()
            return generateSequence(start) { it + 1 }.first { it !in used }
        }
        val abstractId = availableId("abstractNum", "abstractNumId", 0)
        val numId = availableId("num", "numId", 1)
        val abstractNumber = fragment("""
            <w:abstractNum w:abstractNumId="$abstractId"><w:multiLevelType w:val="singleLevel"/>
            <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>
            <w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs>
            <w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
        """.trimIndent()).single()
        val last = numberRoot.children(ns, "numIdMacAtCleanup").firstOrNull()
        val firstNumber = numberRoot.children(ns, "num").firstOrNull() ?: last
        numberRoot.insertBefore(numbering.importNode(abstractNumber, true), firstNumber)
        val number = numbering.createElementNS(ns, "w:num")
        number.setAttributeNS(ns, "w:numId", numId.toString())
        number.addElement(ns, "w:abstractNumId").setAttributeNS(ns, "w:val", abstractId.toString())
        numberRoot.insertBefore(number, last)
        if (relationship != null) {
            pkg.save(relationship.part, numbering)
        } else {
            val preferred = part.substringBeforeLast('/', "").let { if (it.isEmpty()) "numbering.xml" else "$it/numbering.xml" }
            val added = pkg.uniquePart(preferred)
            pkg.addPart(added, numbering, "$WORD_CONTENT_TYPE.numbering+xml")
            pkg.addRelationship(part, "numbering", added)
        }
        return numId
    }
}

private val wordContentWrappers = setOf(
    "sdt", "sdtContent", "customXml", "smartTag", "ins", "moveTo", "hyperlink", "fldSimple", "dir", "bdo",
    "proofErr", "permStart", "permEnd",
)
private val wordTextBreaks = setOf("br", "cr", "tab", "ptab", "noBreakHyphen", "softHyphen", "sym")
private val wordTextBarriers = wordTextBreaks + setOf("drawing", "pict", "object", "fldChar", "instrText", "footnoteReference", "endnoteReference")

private fun wordStructuralChildren(parent: Element, namespace: String, name: String): List<Element> = buildList {
    for (child in parent.children(namespace, "*")) {
        when (child.localName) {
            name -> add(child)
            in wordContentWrappers -> addAll(wordStructuralChildren(child, namespace, name))
        }
    }
}

private fun wordTextGroups(paragraph: Element, namespace: String, controls: MutableList<Element>? = null): List<List<Element>> {
    val groups = mutableListOf<List<Element>>()
    val current = mutableListOf<Element>()
    fun flush() {
        if (current.isNotEmpty()) groups.add(current.toList())
        current.clear()
    }
    fun visit(parent: Element) {
        for (child in parent.children(namespace, "*")) {
            when {
                child.localName == "t" && parent.localName == "r" -> current.add(child)
                child.localName == "r" || child.localName in wordContentWrappers -> visit(child)
                child.localName in wordTextBarriers -> {
                    if (child.localName in wordTextBreaks) controls?.add(child)
                    flush()
                }
            }
        }
    }
    visit(paragraph)
    flush()
    return groups
}
