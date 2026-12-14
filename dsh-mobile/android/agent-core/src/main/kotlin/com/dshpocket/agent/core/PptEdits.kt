package com.dshpocket.agent.core

import org.w3c.dom.Document
import org.w3c.dom.Element
import javax.xml.XMLConstants
import kotlin.math.roundToLong

private val PPT_SLIDE_NUMBER_SCHEMA = mapOf(
    "type" to "integer",
    "minimum" to 1,
    "description" to "1-based position in the current slide order, after preceding operations.",
)
private const val PPT_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.presentationml"
private const val PPT_THEME_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.theme+xml"
private const val PPT_2010_NS = "http://schemas.microsoft.com/office/powerpoint/2010/main"
private const val STRICT_PPT_NS = "http://purl.oclc.org/ooxml/presentationml/main"
private const val FIRST_SLIDE_ID = 256

class DocEditPptTool(workspace: Workspace) : OfficeEditTool(
    workspace,
    "pptx",
    "doc_edit_ppt",
    "Edit a local PowerPoint (.pptx) presentation. Operations run in order, with 1-based slide numbers referring to the current order.",
    listOf(
        editOperation("replace_text", mapOf(
            "find" to officeStringSchema("Nonempty literal text to find inside slide text boxes and tables."),
            "replacement" to officeStringSchema("Replacement text. An empty string removes the matched text."),
            "slideNumber" to PPT_SLIDE_NUMBER_SCHEMA + ("description" to "Optional 1-based slide position. Omit to search all slides."),
        ), "find", "replacement"),
        editOperation("set_notes", mapOf(
            "slideNumber" to PPT_SLIDE_NUMBER_SCHEMA,
            "notes" to officeStringSchema("Speaker notes. Use an empty string to clear the notes."),
        ), "slideNumber", "notes"),
        editOperation("append_slide", mapOf(
            "slide" to PPT_SLIDE_SCHEMA,
            "theme" to mapOf("type" to "string", "enum" to PPT_THEMES, "description" to "Theme for the appended slide. Defaults to business."),
        ), "slide"),
        editOperation("delete_slide", mapOf("slideNumber" to PPT_SLIDE_NUMBER_SCHEMA), "slideNumber"),
        editOperation("reorder_slides", mapOf(
            "order" to mapOf(
                "type" to "array", "items" to PPT_SLIDE_NUMBER_SCHEMA,
                "description" to "Complete permutation of the current 1-based slide indices, in the desired order.",
            ),
        ), "order"),
    ),
) {
    internal override fun edit(packageFile: EditableOfficePackage, operations: List<Map<*, *>>, input: OfficeInput): String =
        PptEditor(packageFile, workspace, input).edit(operations)
}

private class PptEditor(
    private val pkg: EditableOfficePackage,
    private val workspace: Workspace,
    private val input: OfficeInput,
) {
    private val mainPart = pkg.mainPart()
    private val presentation = pkg.xml(mainPart)
    private val root = presentation.documentElement
    private val renderers = mutableMapOf<String, PptDocument>()
    private var presentationChanged = false

    init {
        require(root.namespaceURI != STRICT_PPT_NS) { "Editing Strict OOXML PowerPoint files is unsupported" }
        require(root.namespaceURI == PPT_NS && root.localName == "presentation") { "Invalid PowerPoint presentation" }
    }

    fun edit(operations: List<Map<*, *>>): String {
        operations.forEach { operation ->
            val slides = slides()
            when (operation["type"]) {
                "replace_text" -> {
                    val find = input.text(operation["find"], "find")
                    require(find.isNotEmpty()) { "find must not be empty" }
                    val replacement = input.text(operation["replacement"], "replacement")
                    val selected = operation["slideNumber"]?.let { listOf(slides[officeIndex(it, "slideNumber", slides.size)]) } ?: slides
                    selected.forEach { replaceText(it.part, find, replacement) }
                }
                "set_notes" -> {
                    val index = officeIndex(operation["slideNumber"], "slideNumber", slides.size)
                    val notes = input.text(operation["notes"], "notes", MAX_PPT_NOTES_CHARS)
                    setNotes(slides[index].part, index + 1, notes, renderer("business"))
                }
                "append_slide" -> appendSlide(slides, operation)
                "delete_slide" -> deleteSlide(slides[officeIndex(operation["slideNumber"], "slideNumber", slides.size)])
                "reorder_slides" -> reorderSlides(slides, operation["order"])
                else -> throw IllegalArgumentException("Unsupported PowerPoint edit operation: ${operation["type"]}")
            }
        }
        if (presentationChanged) pkg.save(mainPart, presentation)
        return "${slides().size} 页 · ${operations.size} 项编辑"
    }

    private fun slides(): List<PptSlideRef> {
        val slideLinks = pkg.relationships(mainPart).filter { it.kind == "slide" }.associateBy { it.id }
        return root.children(PPT_NS, "sldIdLst").singleOrNull()?.children(PPT_NS, "sldId").orEmpty().map { id ->
            val link = requireNotNull(slideLinks[id.relationshipId()]) { "Missing PowerPoint slide relationship" }
            PptSlideRef(id, link.part)
        }
    }

    private fun replaceText(part: String, find: String, replacement: String) {
        val document = pptPart(part, "sld")
        val tree = document.documentElement.shapeTree()
        val textBodies = tree.elements(PPT_NS, "sp").flatMap { it.children(PPT_NS, "txBody") } +
            tree.elements(PPT_DRAWING_NS, "tc").flatMap { it.children(PPT_DRAWING_NS, "txBody") }
        var changed = false
        textBodies.flatMap { it.children(PPT_DRAWING_NS, "p") }.forEach { paragraph ->
            val textNodes = mutableListOf<Element>()
            fun replaceGroup() {
                if (replaceOfficeText(textNodes, find, replacement, input)) changed = true
                textNodes.clear()
            }
            var child = paragraph.firstChild
            while (child != null) {
                if (child is Element && child.namespaceURI == PPT_DRAWING_NS) {
                    when (child.localName) {
                        "r" -> textNodes += child.children(PPT_DRAWING_NS, "t")
                        "br", "fld" -> replaceGroup()
                    }
                }
                child = child.nextSibling
            }
            replaceGroup()
        }
        if (changed) pkg.save(part, document)
    }

    private fun setNotes(slidePart: String, number: Int, notes: String, renderer: PptDocument) {
        val notesLink = pkg.relationships(slidePart).firstOrNull { it.kind == "notesSlide" }
        if (notesLink == null && notes.isEmpty()) return
        val newNotes = parseOfficeXml(renderer.notesSlideXml(number, notes))
        val newTree = newNotes.documentElement.shapeTree()
        val newShape = newTree.notesShape("body") ?: error("Missing generated speaker notes body")
        val newBody = newShape.children(PPT_NS, "txBody").single()
        val newParagraphs = newBody.children(PPT_DRAWING_NS, "p")
        newParagraphs.flatMap { it.elements(PPT_DRAWING_NS, "t") }.forEach { text ->
            if (text.textContent != text.textContent.trim()) text.setAttributeNS(XMLConstants.XML_NS_URI, "xml:space", "preserve")
        }
        if (notesLink == null) {
            val masterPart = notesMaster(renderer)
            val masterTree = pptPart(masterPart, "notesMaster").documentElement.shapeTree()
            listOf("sldImg", "body").forEach { type ->
                newTree.notesShape(type)?.useNotesMasterPlaceholder(masterTree, type)
            }
            val part = pkg.uniquePart("ppt/notesSlides/notesSlide$number.xml")
            pkg.addPart(part, newNotes, "$PPT_CONTENT_TYPE.notesSlide+xml")
            pkg.addRelationship(slidePart, "notesSlide", part)
            pkg.addRelationship(part, "notesMaster", masterPart)
            pkg.addRelationship(part, "slide", slidePart)
            return
        }
        val document = pptPart(notesLink.part, "notes")
        val tree = document.documentElement.shapeTree()
        val masterLink = pkg.relationships(notesLink.part).firstOrNull { it.kind == "notesMaster" }
        val masterTree = masterLink?.let { pptPart(it.part, "notesMaster").documentElement.shapeTree() }
        val bodyIndex = masterTree?.notesShape("body")?.placeholderIndex()
        val shape = tree.notesShape("body", bodyIndex)
        if (shape == null) {
            if (notes.isEmpty()) return
            val ids = tree.elements(PPT_NS, "cNvPr").mapNotNull { it.getAttribute("id").toLongOrNull() }.toSet()
            newShape.children(PPT_NS, "nvSpPr").single().children(PPT_NS, "cNvPr").single()
                .setAttribute("id", generateSequence(2L) { it + 1 }.first { it !in ids }.toString())
            if (masterTree != null) newShape.useNotesMasterPlaceholder(masterTree, "body")
            tree.insertBefore(document.importNode(newShape, true), tree.children(PPT_NS, "extLst").firstOrNull())
        } else {
            val body = shape.children(PPT_NS, "txBody").singleOrNull()
            if (body == null) {
                if (notes.isEmpty()) return
                shape.insertBefore(document.importNode(newBody, true), shape.children(PPT_NS, "extLst").firstOrNull())
            } else if (!updateNotesParagraphs(body, newParagraphs)) {
                return
            }
        }
        pkg.save(notesLink.part, document)
    }

    private fun notesMaster(renderer: PptDocument): String {
        val list = root.children(PPT_NS, "notesMasterIdLst").singleOrNull()
        val registeredMaster = list?.children(PPT_NS, "notesMasterId")?.singleOrNull()
        val links = pkg.relationships(mainPart).filter { it.kind == "notesMaster" }
        if (registeredMaster != null) {
            return requireNotNull(links.singleOrNull { it.id == registeredMaster.relationshipId() }) {
                "Missing PowerPoint notes master relationship"
            }.part
        }
        val existing = links.singleOrNull()
        val masterPart = existing?.part ?: pkg.uniquePart("ppt/notesMasters/notesMaster1.xml")
        val id = existing?.id ?: run {
            val themePart = pkg.uniquePart("ppt/theme/theme2.xml")
            pkg.addPart(themePart, parseOfficeXml(renderer.themeXml()), PPT_THEME_CONTENT_TYPE)
            pkg.addPart(masterPart, parseOfficeXml(renderer.notesMasterXml()), "$PPT_CONTENT_TYPE.notesMaster+xml")
            pkg.addRelationship(masterPart, "theme", themePart)
            pkg.addRelationship(mainPart, "notesMaster", masterPart)
        }
        val masterList = list ?: insertPresentationList("notesMasterIdLst", setOf("sldMasterIdLst"))
        masterList.addElement(PPT_NS, "p:notesMasterId").setAttributeNS(OFFICE_REL_NS, "r:id", id)
        presentationChanged = true
        return masterPart
    }

    private fun appendSlide(slides: List<PptSlideRef>, operation: Map<*, *>) {
        val slide = officeObject(operation["slide"], "slide")
        val number = slides.size + 1
        val theme = input.optionalText(operation["theme"], "theme", 24)?.lowercase(java.util.Locale.ROOT) ?: "business"
        require(theme in PPT_THEMES) { "theme must be business, minimal or dark" }
        val renderer = renderer(theme)
        val rendered = renderer.renderSlide(number, slide)
        val document = parseOfficeXml(rendered.xml)
        document.documentElement.setAttribute("showMasterSp", "0")
        fitSlide(document.documentElement.shapeTree())
        val layout = slideLayout(slides)
        val part = pkg.uniquePart("ppt/slides/slide$number.xml")
        pkg.addPart(part, document, "$PPT_CONTENT_TYPE.slide+xml")
        pkg.addRelationship(part, "slideLayout", layout)
        if (rendered.images.isNotEmpty()) {
            val blips = document.documentElement.elements(PPT_DRAWING_NS, "blip").associateBy { it.getAttributeNS(OFFICE_REL_NS, "embed") }
            rendered.images.forEach { image ->
                val imagePart = pkg.uniquePart("ppt/media/${image.partName}")
                val type = if (image.extension == "png") "image/png" else "image/jpeg"
                pkg.addBinaryPart(imagePart, image.bytes, type)
                val imageRel = pkg.addRelationship(part, "image", imagePart)
                blips.getValue(image.relationshipId).setAttributeNS(OFFICE_REL_NS, "r:embed", imageRel)
            }
            pkg.save(part, document)
        }
        val ids = slides.mapNotNull { it.id.getAttribute("id").toIntOrNull() }.toSet()
        val nextId = (ids.maxOrNull() ?: (FIRST_SLIDE_ID - 1)).takeIf { it < Int.MAX_VALUE }?.plus(1)
            ?: generateSequence(FIRST_SLIDE_ID) { it + 1 }.first { it !in ids }
        val slideList = root.children(PPT_NS, "sldIdLst").singleOrNull()
            ?: insertPresentationList("sldIdLst", setOf("sldMasterIdLst", "notesMasterIdLst", "handoutMasterIdLst"))
        val id = slideList.addElement(PPT_NS, "p:sldId")
        id.setAttribute("id", nextId.toString())
        id.setAttributeNS(OFFICE_REL_NS, "r:id", pkg.addRelationship(mainPart, "slide", part))
        appendSectionSlide(id.getAttribute("id"))
        presentationChanged = true
        val notes = input.optionalText(slide["notes"], "slide $number notes", MAX_PPT_NOTES_CHARS)
        if (!notes.isNullOrEmpty()) setNotes(part, number, notes, renderer)
    }

    private fun slideLayout(slides: List<PptSlideRef>): String {
        val slideLayout = slides.asReversed().firstNotNullOfOrNull { slide ->
            pkg.relationships(slide.part).firstOrNull { it.kind == "slideLayout" && pkg.hasPart(it.part) }
        }
        val master = pkg.relationships(mainPart).firstOrNull { it.kind == "slideMaster" && pkg.hasPart(it.part) }
        val candidates = master?.let { pkg.relationships(it.part).filter { link -> link.kind == "slideLayout" && pkg.hasPart(link.part) } }.orEmpty()
        val blank = candidates.firstOrNull { pptPart(it.part, "sldLayout").documentElement.getAttribute("type") == "blank" }
        return requireNotNull(blank ?: slideLayout ?: candidates.firstOrNull()) { "PowerPoint presentation has no slide layout" }.part
    }

    private fun fitSlide(tree: Element) {
        val size = root.children(PPT_NS, "sldSz").singleOrNull() ?: return
        val width = size.getAttribute("cx").toLongOrNull()?.takeIf { it > 0 } ?: return
        val height = size.getAttribute("cy").toLongOrNull()?.takeIf { it > 0 } ?: return
        if (width == PPT_SLIDE_WIDTH && height == PPT_SLIDE_HEIGHT) return
        // A uniform scale fits the original layout and keeps pictures proportional on other slide sizes.
        val scale = minOf(width.toDouble() / PPT_SLIDE_WIDTH, height.toDouble() / PPT_SLIDE_HEIGHT)
        val left = (width - PPT_SLIDE_WIDTH * scale) / 2
        val top = (height - PPT_SLIDE_HEIGHT * scale) / 2
        tree.elements(PPT_DRAWING_NS, "off").forEach {
            it.scaleAttribute("x", scale, left)
            it.scaleAttribute("y", scale, top)
        }
        tree.elements(PPT_DRAWING_NS, "ext").forEach {
            it.scaleAttribute("cx", scale)
            it.scaleAttribute("cy", scale)
        }
        tree.elements(PPT_DRAWING_NS, "tr").forEach { it.scaleAttribute("h", scale) }
        listOf("gridCol", "lnL", "lnR", "lnT", "lnB").forEach { name ->
            tree.elements(PPT_DRAWING_NS, name).forEach { it.scaleAttribute("w", scale) }
        }
        tree.elements(PPT_DRAWING_NS, "tcPr").forEach { cell ->
            listOf("marL", "marR", "marT", "marB").forEach { cell.scaleAttribute(it, scale) }
        }
        listOf("rPr", "endParaRPr").flatMap { tree.elements(PPT_DRAWING_NS, it) }.forEach {
            it.scaleAttribute("sz", scale, min = 100, max = 400_000)
        }
    }

    private fun deleteSlide(slide: PptSlideRef) {
        val slideId = slide.id.getAttribute("id")
        slide.id.parentNode.removeChild(slide.id)
        sectionSlideLists().flatMap { it.children(PPT_2010_NS, "sldId") }
            .filter { it.getAttribute("id") == slideId }.forEach { it.parentNode.removeChild(it) }
        pkg.relationships(slide.part).filter { it.kind == "notesSlide" }.forEach { link ->
            require(pkg.incomingRelationships(link.part).all { (source, _) -> source == slide.part }) {
                "Cannot delete a PowerPoint slide with shared speaker notes"
            }
            pkg.removePart(link.part)
        }
        removeSlideLinks(slide.part)
        pkg.removePart(slide.part)
        presentationChanged = true
    }

    private fun removeSlideLinks(part: String) {
        pkg.incomingRelationships(part).filterNot { (source, _) -> source == part }.forEach { (source, link) ->
            require(source.isNotEmpty() && link.kind in setOf("slide", "hyperlink")) {
                "Cannot delete PowerPoint slide with an unsupported incoming relationship"
            }
            val document = if (source == mainPart) presentation else pkg.xml(source)
            val references = (listOf(document.documentElement) + document.documentElement.elements("*", "*")).filter { element ->
                listOf("id", "embed", "link").any { element.getAttributeNS(OFFICE_REL_NS, it) == link.id }
            }
            references.forEach { element ->
                val isLink = element.namespaceURI == PPT_DRAWING_NS && element.localName in setOf("hlinkClick", "hlinkMouseOver")
                val isSlideListEntry = element.namespaceURI == PPT_NS && element.localName == "sld" &&
                    (element.parentNode as? Element)?.let { it.namespaceURI == PPT_NS && it.localName == "sldLst" } == true
                require(isLink || isSlideListEntry) { "Cannot delete PowerPoint slide with an unsupported reference" }
                element.parentNode.removeChild(element)
            }
            if (references.isNotEmpty() && source != mainPart) pkg.save(source, document)
            pkg.removeRelationship(source, link.id)
        }
    }

    private fun reorderSlides(slides: List<PptSlideRef>, rawOrder: Any?) {
        val order = input.list(rawOrder, "order", slides.size).map { officeIndex(it, "order", slides.size) }
        require(order.size == slides.size && order.toSet().size == slides.size) { "order must contain each slide index exactly once" }
        if (order == slides.indices.toList()) return
        val ids = order.map { slides[it].id }
        val list = ids.first().parentNode
        ids.forEach(list::appendChild)
        reorderSectionSlides(ids.map { it.getAttribute("id") })
        presentationChanged = true
    }

    private fun sectionSlideLists(): List<Element> = root.elements(PPT_2010_NS, "sectionLst")
        .flatMap { it.children(PPT_2010_NS, "section") }
        .flatMap { it.children(PPT_2010_NS, "sldIdLst") }

    private fun appendSectionSlide(slideId: String) {
        sectionSlideLists().lastOrNull()?.addElement(PPT_2010_NS, "p14:sldId")?.setAttribute("id", slideId)
    }

    private fun reorderSectionSlides(ids: List<String>) {
        val indices = ids.withIndex().associate { it.value to it.index }
        root.elements(PPT_2010_NS, "sectionLst").forEach { list ->
            val sections = list.children(PPT_2010_NS, "section")
            val starts = sections.associateWith { section ->
                val slideList = section.children(PPT_2010_NS, "sldIdLst").singleOrNull()
                val entries = slideList?.children(PPT_2010_NS, "sldId").orEmpty()
                val sorted = entries.sortedBy { indices[it.getAttribute("id")] ?: Int.MAX_VALUE }
                sorted.forEach { slideList?.appendChild(it) }
                sorted.firstOrNull()?.let { indices[it.getAttribute("id")] } ?: Int.MAX_VALUE
            }
            sections.sortedBy(starts::getValue).forEach(list::appendChild)
        }
    }

    private fun insertPresentationList(name: String, preceding: Set<String>): Element {
        val element = presentation.createElementNS(PPT_NS, "p:$name")
        var position = root.firstChild
        while (position != null && (position !is Element || (position.namespaceURI == PPT_NS && position.localName in preceding))) {
            position = position.nextSibling
        }
        root.insertBefore(element, position)
        return element
    }

    private fun pptPart(part: String, name: String): Document = pkg.xml(part).also {
        require(it.documentElement.namespaceURI == PPT_NS && it.documentElement.localName == name) { "Invalid PowerPoint $name part" }
    }

    private fun renderer(theme: String): PptDocument = renderers.getOrPut(theme) { PptDocument(workspace, input, theme) }
}

private data class PptSlideRef(val id: Element, val part: String)

private fun Element.relationshipId(): String = getAttributeNS(OFFICE_REL_NS, "id")

private fun Element.shapeTree(): Element = requireNotNull(children(PPT_NS, "cSld").singleOrNull()
    ?.children(PPT_NS, "spTree")?.singleOrNull()) { "Missing PowerPoint shape tree" }

private fun Element.placeholder(): Element? = children(PPT_NS, "nvSpPr").singleOrNull()
    ?.children(PPT_NS, "nvPr")?.singleOrNull()?.children(PPT_NS, "ph")?.singleOrNull()

private fun Element.placeholderIndex(): String? = placeholder()?.getAttribute("idx")?.ifEmpty { "0" }

private fun Element.notesShape(type: String, inheritedIndex: String? = null): Element? = children(PPT_NS, "sp")
    .firstOrNull { shape -> shape.placeholder()?.getAttribute("type") == type }
    ?: inheritedIndex?.let { index -> children(PPT_NS, "sp").firstOrNull { shape ->
        shape.placeholderIndex() == index && shape.placeholder()?.getAttribute("type").orEmpty().isEmpty()
    } }

private fun Element.useNotesMasterPlaceholder(masterTree: Element, type: String) {
    val index = masterTree.notesShape(type)?.placeholderIndex() ?: return
    placeholder()?.setAttribute("idx", index)
    val properties = children(PPT_NS, "spPr").single()
    while (properties.firstChild != null) properties.removeChild(properties.firstChild)
}

private fun updateNotesParagraphs(body: Element, replacements: List<Element>): Boolean {
    val old = body.children(PPT_DRAWING_NS, "p")
    fun paragraphText(paragraph: Element): String = buildString {
        var child = paragraph.firstChild
        while (child != null) {
            if (child is Element && child.namespaceURI == PPT_DRAWING_NS) {
                when (child.localName) {
                    "br" -> append('\n')
                    "r", "fld" -> child.children(PPT_DRAWING_NS, "t").forEach { append(it.textContent) }
                }
            }
            child = child.nextSibling
        }
    }
    if (old.map(::paragraphText) == replacements.map(::paragraphText)) return false
    val document = body.ownerDocument
    replacements.forEachIndexed { index, replacement ->
        val previous = old.getOrNull(index)
        if (previous != null && paragraphText(previous) == paragraphText(replacement)) return@forEachIndexed
        val paragraph = document.importNode(replacement, true) as Element
        val template = previous ?: old.lastOrNull()
        listOf("pPr", "endParaRPr").forEach { name ->
            val oldStyle = template?.children(PPT_DRAWING_NS, name)?.firstOrNull() ?: return@forEach
            paragraph.replaceChild(oldStyle.cloneNode(true), paragraph.children(PPT_DRAWING_NS, name).single())
        }
        val oldRunStyle = template?.children(PPT_DRAWING_NS, "r")?.firstOrNull()?.children(PPT_DRAWING_NS, "rPr")?.firstOrNull()
        val newRun = paragraph.children(PPT_DRAWING_NS, "r").firstOrNull()
        if (oldRunStyle != null && newRun != null) {
            val style = oldRunStyle.cloneNode(true) as Element
            listOf("hlinkClick", "hlinkMouseOver").flatMap { style.children(PPT_DRAWING_NS, it) }.forEach(style::removeChild)
            newRun.replaceChild(style, newRun.children(PPT_DRAWING_NS, "rPr").single())
        }
        if (previous == null) body.appendChild(paragraph) else body.replaceChild(paragraph, previous)
    }
    old.drop(replacements.size).forEach(body::removeChild)
    return true
}

private fun Element.scaleAttribute(name: String, scale: Double, offset: Double = 0.0, min: Long = 0, max: Long = Long.MAX_VALUE) {
    val value = getAttribute(name).toLongOrNull() ?: return
    setAttribute(name, (value * scale + offset).roundToLong().coerceIn(min, max).toString())
}
