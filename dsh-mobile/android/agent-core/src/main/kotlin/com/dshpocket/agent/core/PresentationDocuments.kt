package com.dshpocket.agent.core

import java.util.Locale

/** Creates a standards-based, editable PowerPoint presentation without third-party OOXML libraries. */
class DocCreatePptTool(private val workspace: Workspace) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "doc_create_ppt",
        description = "Create a local editable PowerPoint (.pptx) presentation from structured slides.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to officeStringSchema("New workspace-relative output path. A bare name gets .pptx."),
                "theme" to mapOf(
                    "type" to "string",
                    "enum" to PPT_THEMES,
                    "description" to "Presentation theme: business, minimal or dark.",
                ),
                "slides" to mapOf(
                    "type" to "array",
                    "items" to mapOf(
                        "type" to "object",
                        "properties" to mapOf(
                            "layout" to mapOf("type" to "string", "enum" to PPT_LAYOUTS),
                            "title" to officeStringSchema("Slide title."),
                            "subtitle" to officeStringSchema("Optional subtitle."),
                            "author" to officeStringSchema("Optional cover author."),
                            "date" to officeStringSchema("Optional cover date."),
                            "items" to PPT_ITEMS_SCHEMA,
                            "left" to PPT_COLUMN_SCHEMA,
                            "right" to PPT_COLUMN_SCHEMA,
                            "headers" to PPT_ITEMS_SCHEMA,
                            "rows" to mapOf(
                                "type" to "array",
                                "items" to mapOf("type" to "array", "items" to mapOf("type" to listOf("string", "number", "boolean", "null"))),
                            ),
                            "path" to officeStringSchema("Existing workspace-relative PNG or JPEG image for an image_text slide."),
                            "side" to mapOf("type" to "string", "enum" to listOf("left", "right"), "description" to "Side of the slide that contains the image. Defaults to left."),
                            "caption" to officeStringSchema("Optional image caption."),
                            "notes" to officeStringSchema("Optional speaker notes."),
                            "footer" to officeStringSchema("Optional slide footer."),
                        ),
                        "required" to listOf("layout"),
                    ),
                ),
            ),
            "required" to listOf("path", "slides"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val input = OfficeInput()
        val path = call.arguments["path"] as? String ?: throw IllegalArgumentException("path must be text")
        val theme = input.optionalText(call.arguments["theme"], "theme", 24)?.lowercase(Locale.ROOT) ?: "business"
        require(theme in PPT_THEMES) { "theme must be business, minimal or dark" }
        val rawSlides = input.list(call.arguments["slides"], "slides", MAX_PPT_SLIDES)
        require(rawSlides.isNotEmpty()) { "presentation needs at least one slide" }
        val slides = rawSlides.map { officeObject(it, "slide") }
        val document = PptDocument(workspace, input, theme)
        val themeLabel = PPT_THEME_LABELS.getValue(theme)
        val summary = "${slides.size} 页 · $themeLabel"
        return OfficeFiles.create(workspace, path, "pptx", summary) { document.write(it, slides) }
    }
}

internal const val PPT_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
internal const val PPT_DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
private const val IMAGE_MAX_BYTES = 4L * 1024 * 1024
private const val IMAGE_TOTAL_MAX_BYTES = 12L * 1024 * 1024
internal const val MAX_PPT_SLIDES = 50
private const val MAX_PPT_IMAGES = 24
private const val MAX_PPT_TABLE_ROWS = 18
private const val MAX_PPT_TABLE_COLUMNS = 8
private const val MAX_PPT_NOTES_CHARS = 8_000
private const val EMU_PER_INCH = 914_400L
private const val SLIDE_WIDTH = 12_192_000L
private const val SLIDE_HEIGHT = 6_858_000L
private const val NOTES_WIDTH = 6_858_000L
private const val NOTES_HEIGHT = 9_144_000L
private const val PPT_NS_DECL = "xmlns:p=\"$PPT_NS\" xmlns:a=\"$PPT_DRAWING_NS\" xmlns:r=\"$OFFICE_REL_NS\""

internal val PPT_THEMES = listOf("business", "minimal", "dark")
internal val PPT_LAYOUTS = listOf("cover", "toc", "bullets", "two_column", "table", "image_text", "summary")
private val PPT_ITEMS_SCHEMA = mapOf("type" to "array", "items" to mapOf("type" to "string"))
private val PPT_COLUMN_SCHEMA = mapOf(
    "type" to "object",
    "description" to "Column content for a two_column slide.",
    "properties" to mapOf("title" to officeStringSchema("Column heading."), "items" to PPT_ITEMS_SCHEMA),
)
private val PPT_THEME_LABELS = mapOf(
    "business" to "商务深蓝",
    "minimal" to "暖纸极简",
    "dark" to "深色演示",
)

private data class PptColors(
    val background: String,
    val primary: String,
    val accent: String,
    val secondary: String,
    val card: String,
    val text: String,
    val muted: String,
    val border: String,
)

private fun colorsFor(theme: String): PptColors = when (theme) {
    "minimal" -> PptColors("F8F2E8", "25211D", "C46A43", "D7A84F", "FDF9F2", "25211D", "756C62", "DED3C4")
    "dark" -> PptColors("111827", "0F172A", "57B7FF", "F2B84B", "1F2937", "F5F7FA", "B8C3D1", "38475B")
    else -> PptColors("0B1F3A", "16375D", "2F80ED", "6B7A90", "E8EDF3", "172033", "53657C", "CCD6E3")
}

private class PptDocument(
    private val workspace: Workspace,
    private val input: OfficeInput,
    private val theme: String,
) {
    private val colors = colorsFor(theme)
    private val cardHeadingColor = if (theme == "dark") colors.text else colors.primary
    private val headingColor = if (theme == "business") "F5F7FA" else cardHeadingColor
    private val footerColor = if (theme == "business") "B7C5D8" else colors.muted
    private val alternateCard = when (theme) {
        "business" -> "F5F7FA"
        "minimal" -> "EFE3D5"
        else -> "273549"
    }
    private val images = mutableListOf<PptImage>()
    private var imageBytes = 0L
    private var shapeId = 1

    fun write(pkg: OfficePackage, slides: List<Map<*, *>>) {
        val slideXml = slides.mapIndexed { index, slide -> renderSlide(index + 1, slide) }
        val notes = slides.mapIndexedNotNull { index, slide ->
            input.optionalText(slide["notes"], "slide ${index + 1} notes", MAX_PPT_NOTES_CHARS)
                ?.takeIf { it.isNotBlank() }?.let { index + 1 to it }
        }.toMap()
        val hasNotes = notes.isNotEmpty()
        val overrides = linkedMapOf(
            "ppt/presentation.xml" to "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
            "ppt/slideMasters/slideMaster1.xml" to "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml",
            "ppt/slideLayouts/slideLayout1.xml" to "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml",
            "ppt/theme/theme1.xml" to "application/vnd.openxmlformats-officedocument.theme+xml",
        )
        slides.indices.forEach { index ->
            overrides["ppt/slides/slide${index + 1}.xml"] = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"
        }
        if (hasNotes) {
            // PowerPoint requires the notes master to have its own theme part.
            overrides["ppt/theme/theme2.xml"] = "application/vnd.openxmlformats-officedocument.theme+xml"
            overrides["ppt/notesMasters/notesMaster1.xml"] = "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"
            notes.keys.forEach { index ->
                overrides["ppt/notesSlides/notesSlide$index.xml"] = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"
            }
        }
        val imageTypes = linkedMapOf<String, String>()
        images.forEach { imageTypes[it.extension] = if (it.extension == "png") "image/png" else "image/jpeg" }
        pkg.types(overrides, imageTypes)
        pkg.relationships("_rels/.rels", listOf(officeRelationship("rIdOfficeDocument", "officeDocument", "ppt/presentation.xml")))
        pkg.relationships("ppt/_rels/presentation.xml.rels", presentationRelationships(slides.size, hasNotes))
        pkg.xml("ppt/presentation.xml", presentation(slides.size, hasNotes))
        pkg.xml("ppt/theme/theme1.xml", themeXml())
        pkg.xml("ppt/slideMasters/slideMaster1.xml", slideMasterXml())
        pkg.relationships("ppt/slideMasters/_rels/slideMaster1.xml.rels", listOf(
            officeRelationship("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
            officeRelationship("rId2", "theme", "../theme/theme1.xml"),
        ))
        pkg.xml("ppt/slideLayouts/slideLayout1.xml", slideLayoutXml())
        pkg.relationships("ppt/slideLayouts/_rels/slideLayout1.xml.rels", listOf(
            officeRelationship("rId1", "slideMaster", "../slideMasters/slideMaster1.xml"),
        ))
        slideXml.forEachIndexed { index, xml ->
            val slideNumber = index + 1
            pkg.xml("ppt/slides/slide$slideNumber.xml", xml)
            val relationships = mutableListOf(officeRelationship("rIdLayout", "slideLayout", "../slideLayouts/slideLayout1.xml"))
            images.filter { it.slideNumber == slideNumber }.forEach { image ->
                relationships += officeRelationship(image.relationshipId, "image", "../media/${image.partName}")
            }
            if (slideNumber in notes) relationships += officeRelationship("rIdNotes", "notesSlide", "../notesSlides/notesSlide$slideNumber.xml")
            pkg.relationships("ppt/slides/_rels/slide$slideNumber.xml.rels", relationships)
        }
        images.forEach { pkg.entry("ppt/media/${it.partName}", it.bytes) }
        if (hasNotes) {
            pkg.xml("ppt/theme/theme2.xml", themeXml())
            pkg.xml("ppt/notesMasters/notesMaster1.xml", notesMasterXml())
            pkg.relationships("ppt/notesMasters/_rels/notesMaster1.xml.rels", listOf(
                officeRelationship("rIdTheme", "theme", "../theme/theme2.xml"),
            ))
            notes.forEach { (slideNumber, text) ->
                pkg.xml("ppt/notesSlides/notesSlide$slideNumber.xml", notesSlideXml(slideNumber, text))
                pkg.relationships("ppt/notesSlides/_rels/notesSlide$slideNumber.xml.rels", listOf(
                    officeRelationship("rIdNotesMaster", "notesMaster", "../notesMasters/notesMaster1.xml"),
                    officeRelationship("rIdSlide", "slide", "../slides/slide$slideNumber.xml"),
                ))
            }
        }
    }

    private fun presentationRelationships(slideCount: Int, hasNotes: Boolean): List<OfficeRelationship> = buildList {
        add(officeRelationship("rIdMaster", "slideMaster", "slideMasters/slideMaster1.xml"))
        for (number in 1..slideCount) add(officeRelationship("rIdSlide$number", "slide", "slides/slide$number.xml"))
        if (hasNotes) add(officeRelationship("rIdNotesMaster", "notesMaster", "notesMasters/notesMaster1.xml"))
    }

    private fun presentation(slideCount: Int, hasNotes: Boolean): String = buildString {
        append("<p:presentation $PPT_NS_DECL>")
        append("<p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"rIdMaster\"/></p:sldMasterIdLst>")
        if (hasNotes) append("""<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotesMaster"/></p:notesMasterIdLst>""")
        append("<p:sldIdLst>")
        repeat(slideCount) { append("<p:sldId id=\"${256 + it}\" r:id=\"rIdSlide${it + 1}\"/>") }
        append("</p:sldIdLst><p:sldSz cx=\"$SLIDE_WIDTH\" cy=\"$SLIDE_HEIGHT\" type=\"screen16x9\"/><p:notesSz cx=\"$NOTES_WIDTH\" cy=\"$NOTES_HEIGHT\"/>")
        append("</p:presentation>")
    }

    private val colorMap = """<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>"""

    private fun slideMasterXml() =
        """<p:sldMaster $PPT_NS_DECL><p:cSld name="Rurea Master"><p:spTree>${groupProperties()}</p:spTree></p:cSld>$colorMap<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>"""

    private fun slideLayoutXml() =
        """<p:sldLayout $PPT_NS_DECL type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${groupProperties()}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"""

    private fun notesMasterXml() =
        """<p:notesMaster $PPT_NS_DECL><p:cSld name="Notes Master"><p:spTree>${groupProperties()}${notesShapes("")}</p:spTree></p:cSld>$colorMap<p:hf dt="0" hdr="0" ftr="0" sldNum="0"/><p:notesStyle><a:lvl1pPr marL="0" algn="l"/></p:notesStyle></p:notesMaster>"""

    private fun notesSlideXml(slideNumber: Int, notes: String) =
        """<p:notes $PPT_NS_DECL><p:cSld name="Notes $slideNumber"><p:spTree>${groupProperties()}${notesShapes(notes)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>"""

    private fun notesShapes(notes: String) =
        textShape("Slide Image", 2, "", 0.75, 0.65, 6.0, 3.375, "202124", 12, placeholder = "sldImg") +
            textShape("Speaker Notes", 3, notes, 0.75, 4.35, 6.0, 4.9, "202124", 12, placeholder = "body")

    private fun themeXml(): String = buildString {
        val name = "Rurea ${PPT_THEME_LABELS.getValue(theme)}"
        append("""<a:theme xmlns:a="$PPT_DRAWING_NS" name="$name"><a:themeElements><a:clrScheme name="$name">""")
        val scheme = mapOf("dk1" to colors.text, "lt1" to colors.background, "dk2" to colors.primary,
            "lt2" to colors.card, "accent1" to colors.accent, "accent2" to colors.secondary, "accent3" to colors.primary,
            "accent4" to colors.muted, "accent5" to colors.card, "accent6" to colors.text,
            "hlink" to colors.accent, "folHlink" to colors.secondary)
        for ((role, color) in scheme) append("""<a:$role><a:srgbClr val="$color"/></a:$role>""")
        append("""</a:clrScheme><a:fontScheme name="Rurea Fonts">""")
        for (kind in listOf("majorFont", "minorFont")) {
            append("""<a:$kind><a:latin typeface="Calibri"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Calibri"/>""")
            append("""<a:font script="Hans" typeface="Microsoft YaHei"/><a:font script="Hant" typeface="PingFang SC"/><a:font script="Jpan" typeface="Noto Sans CJK JP"/></a:$kind>""")
        }
        val placeholderFill = """<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"""
        append("""</a:fontScheme><a:fmtScheme name="Rurea"><a:fillStyleLst>${placeholderFill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>""")
        for (width in listOf(6350, 12700, 19050)) append("""<a:ln w="$width">$placeholderFill</a:ln>""")
        append("</a:lnStyleLst><a:effectStyleLst>")
        repeat(3) { append("<a:effectStyle><a:effectLst/></a:effectStyle>") }
        append("</a:effectStyleLst><a:bgFillStyleLst>${placeholderFill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>")
    }

    private fun renderSlide(slideNumber: Int, slide: Map<*, *>): String {
        val layout = normalizedLayout(input.optionalText(slide["layout"], "slide $slideNumber layout", 32) ?: "bullets")
        val title = input.optionalText(slide["title"], "slide $slideNumber title", 512)
        val footer = input.optionalText(slide["footer"], "slide $slideNumber footer", 256)
        shapeId = 2
        currentSlide.setLength(0)
        currentSlide.append(background())
        currentSlide.append("<p:spTree>${groupProperties()}")
        when (layout) {
            "cover" -> cover(slide, title ?: "Rurea 演示文稿")
            "toc" -> toc(slide, title ?: "目录")
            "bullets" -> bullets(slide, title ?: "要点")
            "two_column" -> twoColumn(slide, title ?: "对比分析")
            "table" -> table(slide, title ?: "数据表")
            "image_text" -> imageText(slide, title ?: "图文说明", slideNumber)
            "summary" -> summary(slide, title ?: "总结")
        }
        footer?.let { currentSlide.append(textShape("Footer $slideNumber", nextId(), it, 0.6, 7.05, 11.4, 0.25, footerColor, 9)) }
        currentSlide.append(textShape("Page $slideNumber", nextId(), "$slideNumber", 12.25, 7.02, 0.45, 0.25, footerColor, 9, align = "r"))
        return "<p:sld $PPT_NS_DECL><p:cSld name=\"Slide $slideNumber\">${currentSlide}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"
    }

    private fun cover(slide: Map<*, *>, title: String) {
        val subtitle = input.optionalText(slide["subtitle"], "cover subtitle", 512)
        val author = input.optionalText(slide["author"], "cover author", 256)
        val date = input.optionalText(slide["date"], "cover date", 128)
        appendShape(rectShape("Cover accent", nextId(), 0.6, 0.9, 0.18, 5.7, colors.accent))
        appendShape(rectShape("Cover card", nextId(), 1.2, 1.05, 11.2, 5.35, colors.card))
        appendShape(textShape("Cover title", nextId(), title, 1.8, 1.75, 9.8, 1.2, cardHeadingColor, 30, bold = true))
        subtitle?.let { appendShape(textShape("Cover subtitle", nextId(), it, 1.8, 3.15, 9.8, 0.7, colors.muted, 18)) }
        val meta = listOfNotNull(author, date).joinToString(" · ")
        if (meta.isNotBlank()) appendShape(textShape("Cover meta", nextId(), meta, 1.8, 5.45, 9.8, 0.45, colors.accent, 13, bold = true))
    }

    private fun toc(slide: Map<*, *>, title: String) {
        appendShape(textShape("TOC title", nextId(), title, 0.7, 0.55, 11.8, 0.7, headingColor, 26, bold = true))
        val items = textList(slide["items"] ?: slide["bullets"], "toc items", 16)
        require(items.isNotEmpty()) { "toc slide needs items" }
        val split = if (items.size > 8) (items.size + 1) / 2 else items.size
        val width = if (items.size > 8) 5.7 else 11.7
        items.forEachIndexed { index, item ->
            val x = 0.8 + (index / split) * 6.0
            val y = 1.55 + (index % split) * 0.6
            appendShape(rectShape("Agenda card ${index + 1}", nextId(), x, y, width, 0.49, colors.card))
            appendShape(textShape("Agenda item ${index + 1}", nextId(), "${index + 1}. $item", x + 0.18, y + 0.055, width - 0.36, 0.38, colors.text, 16))
        }
    }

    private fun bullets(slide: Map<*, *>, title: String) {
        appendShape(textShape("Bullets title", nextId(), title, 0.7, 0.55, 11.8, 0.7, headingColor, 26, bold = true))
        val items = textList(slide["items"] ?: slide["bullets"], "bullet items", 24)
        require(items.isNotEmpty()) { "bullets slide needs items" }
        appendShape(rectShape("Bullets card", nextId(), 0.75, 1.5, 11.85, 4.95, colors.card))
        appendShape(rectShape("Bullets accent", nextId(), 0.75, 1.5, 0.1, 4.95, colors.accent))
        appendShape(textShape("Bullets body", nextId(), items.joinToString("\n") { "• $it" }, 1.1, 1.8, 11.2, 4.35, colors.text, 18, lineSpacing = 130))
    }

    private fun twoColumn(slide: Map<*, *>, title: String) {
        appendShape(textShape("Two column title", nextId(), title, 0.7, 0.55, 11.8, 0.7, headingColor, 26, bold = true))
        val left = officeObject(slide["left"] ?: slide["leftColumn"], "left column")
        val right = officeObject(slide["right"] ?: slide["rightColumn"], "right column")
        column(left, "Left column", 0.65, colors.card)
        column(right, "Right column", 6.83, alternateCard)
    }

    private fun column(column: Map<*, *>, name: String, x: Double, fill: String) {
        val y = 1.5
        val width = 5.85
        val heading = input.optionalText(column["title"] ?: column["heading"], "$name title", 256) ?: name
        val items = textList(column["items"] ?: column["bullets"], "$name items", 16)
        appendShape(rectShape(name, nextId(), x, y, width, 4.95, fill))
        appendShape(textShape("$name heading", nextId(), heading, x + 0.3, y + 0.28, width - 0.6, 0.45, colors.accent, 17, bold = true))
        if (items.isNotEmpty()) appendShape(textShape("$name body", nextId(), items.map { "• $it" }.joinToString("\n"), x + 0.3, y + 0.95, width - 0.6, 3.65, colors.text, 14, lineSpacing = 130))
    }

    private fun table(slide: Map<*, *>, title: String) {
        appendShape(textShape("Table title", nextId(), title, 0.7, 0.55, 11.8, 0.7, headingColor, 26, bold = true))
        val headers = textList(slide["headers"], "table headers", MAX_PPT_TABLE_COLUMNS)
        val rawRows = input.list(slide["rows"], "table rows", MAX_PPT_TABLE_ROWS)
        require(headers.isNotEmpty()) { "table needs headers" }
        require(rawRows.isNotEmpty()) { "table needs rows" }
        val rows = rawRows.mapIndexed { rowIndex, raw ->
            val cells = input.list(raw, "table row ${rowIndex + 1}", MAX_PPT_TABLE_COLUMNS)
            require(cells.size <= headers.size) { "table row has more cells than headers" }
            List(headers.size) { cellIndex -> scalarText(cells.getOrNull(cellIndex), "table cell ${rowIndex + 1}:${cellIndex + 1}") }
        }
        appendShape(tableShape(nextId(), headers, rows, 0.65, 1.5, 12.0, 4.95))
    }

    private fun imageText(slide: Map<*, *>, title: String, slideNumber: Int) {
        val relativePath = slide["path"] as? String ?: throw IllegalArgumentException("image_text slide path must be text")
        require(relativePath.isNotBlank()) { "image_text slide path must not be empty" }
        require(images.size < MAX_PPT_IMAGES) { "too many PowerPoint images" }
        val source = OfficeFiles.readImage(workspace, relativePath, minOf(IMAGE_MAX_BYTES, IMAGE_TOTAL_MAX_BYTES - imageBytes))
        imageBytes += source.bytes.size
        val image = PptImage(slideNumber, images.size + 1, source.extension, source.bytes)
        images += image
        val caption = input.optionalText(slide["caption"], "image caption", 512)?.takeIf { it.isNotBlank() }
        val frameHeight = if (caption == null) 4.95 else 4.35
        val scale = minOf(5.85 / source.width, frameHeight / source.height)
        val imageWidth = source.width * scale
        val imageHeight = source.height * scale
        val imageX = if (input.optionalText(slide["side"], "image side", 12)?.equals("right", true) == true) 6.8 else 0.7
        val textX = if (imageX < 1.0) 6.8 else 0.7
        appendShape(rectShape("Image frame", nextId(), imageX, 1.5, 5.85, 4.95, colors.card))
        appendShape(imageShape("Image $slideNumber", nextId(), image.relationshipId, imageX + (5.85 - imageWidth) / 2, 1.5 + (frameHeight - imageHeight) / 2, imageWidth, imageHeight))
        appendShape(rectShape("Image text card", nextId(), textX, 1.5, 5.85, 4.95, colors.card))
        appendShape(textShape("Image text title", nextId(), title, textX + 0.3, 1.8, 5.25, 0.8, cardHeadingColor, 23, bold = true))
        val items = textList(slide["items"] ?: slide["bullets"], "image_text items", 16)
        if (items.isNotEmpty()) appendShape(textShape("Image text body", nextId(), items.joinToString("\n") { "• $it" }, textX + 0.3, 2.85, 5.25, 3.3, colors.text, 14, lineSpacing = 125))
        caption?.let { appendShape(textShape("Image caption", nextId(), it, imageX + 0.25, 6.0, 5.35, 0.3, colors.muted, 10, align = "ctr")) }
    }

    private fun summary(slide: Map<*, *>, title: String) {
        appendShape(textShape("Summary title", nextId(), title, 0.7, 0.65, 11.8, 0.7, headingColor, 28, bold = true, align = "ctr"))
        val items = textList(slide["items"] ?: slide["bullets"] ?: slide["conclusions"], "summary items", 12)
        val body = if (items.isEmpty()) input.optionalText(slide["subtitle"], "summary subtitle", 512) ?: "感谢聆听" else items.map { "• $it" }.joinToString("\n")
        appendShape(rectShape("Summary card", nextId(), 1.15, 2.0, 11.0, 3.65, colors.card))
        appendShape(textShape("Summary body", nextId(), body, 1.65, 2.45, 10.0, 2.7, colors.text, 20, align = "ctr", lineSpacing = 130))
        appendShape(rectShape("Summary accent", nextId(), 5.45, 6.05, 1.8, 0.12, colors.accent))
    }

    private fun textList(value: Any?, field: String, max: Int): List<String> {
        if (value == null) return emptyList()
        return input.list(value, field, max).mapIndexed { index, item ->
            when (item) {
                is String -> input.text(item, "$field[$index]", 2_000)
                is Map<*, *> -> input.text(item["text"] ?: item["label"] ?: item["value"], "$field[$index]", 2_000)
                else -> scalarText(item, "$field[$index]")
            }
        }
    }

    private fun scalarText(value: Any?, field: String): String = when (value) {
        null -> ""
        is String -> input.text(value, field, 2_000)
        is Number, is Boolean -> input.text(value.toString(), field, 256)
        else -> throw IllegalArgumentException("$field must be a scalar")
    }

    private fun normalizedLayout(raw: String): String = when (raw.lowercase(Locale.ROOT).replace('-', '_').replace(' ', '_')) {
        "cover", "title" -> "cover"
        "toc", "agenda", "table_of_contents" -> "toc"
        "bullets", "bullet", "content" -> "bullets"
        "two_column", "twocolumn", "comparison" -> "two_column"
        "table", "data_table" -> "table"
        "image_text", "imagetext", "image" -> "image_text"
        "summary", "closing", "conclusion" -> "summary"
        else -> throw IllegalArgumentException("unsupported PPT layout: $raw")
    }

    private val currentSlide = StringBuilder()
    private fun nextId(): Int = shapeId++
    private fun appendShape(shape: String) {
        currentSlide.append(shape)
    }

    private fun background(): String = "<p:bg><p:bgPr><a:solidFill><a:srgbClr val=\"${colors.background}\"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>"
    private fun groupProperties(): String = "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>"
    private fun rectShape(name: String, id: Int, x: Double, y: Double, width: Double, height: Double, fill: String): String =
        "<p:sp>${shapeProperties(name, id)}${shapeGeometry(x, y, width, height, fill)}</p:sp>"

    private fun textShape(
        name: String, id: Int, text: String, x: Double, y: Double, width: Double, height: Double,
        color: String, size: Int, bold: Boolean = false, align: String = "l", lineSpacing: Int = 100,
        placeholder: String? = null,
    ): String = buildString {
        append("<p:sp>${shapeProperties(name, id, textBox = placeholder == null, placeholder = placeholder)}")
        append(shapeGeometry(x, y, width, height, null))
        if (placeholder != "sldImg") {
            append("<p:txBody>")
            append(textBody(text, width, height, color, size, bold, align, lineSpacing))
            append("</p:txBody>")
        }
        append("</p:sp>")
    }

    private fun shapeProperties(name: String, id: Int, textBox: Boolean = false, placeholder: String? = null): String {
        val ph = placeholder?.let { """<p:ph type="$it" idx="${if (it == "body") 1 else 0}"/>""" }.orEmpty()
        return """<p:nvSpPr><p:cNvPr id="$id" name="${officeEscape(name)}"/><p:cNvSpPr txBox="${if (textBox) 1 else 0}"/><p:nvPr>$ph</p:nvPr></p:nvSpPr>"""
    }

    private fun shapeGeometry(x: Double, y: Double, width: Double, height: Double, fill: String?) =
        """<p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill?.let(::solidFill) ?: "<a:noFill/>"}<a:ln><a:noFill/></a:ln></p:spPr>"""

    private fun textBody(text: String, width: Double, height: Double, color: String, size: Int, bold: Boolean, align: String, lineSpacing: Int): String = buildString {
        val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val font = fittedFont(lines, width, height, size, lineSpacing)
        append("""<a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" wrap="square" vertOverflow="clip"><a:normAutofit/></a:bodyPr><a:lstStyle/>""")
        for (line in lines) {
            append("""<a:p><a:pPr algn="$align"><a:lnSpc><a:spcPct val="${lineSpacing * 1000}"/></a:lnSpc></a:pPr>""")
            if (line.isNotEmpty()) {
                append("""<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${font * 100}" b="${if (bold) 1 else 0}">${solidFill(color)}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:rPr><a:t>${officeEscape(line)}</a:t></a:r>""")
            }
            append("""<a:endParaRPr lang="zh-CN" sz="${font * 100}"/></a:p>""")
        }
    }

    private fun fittedFont(lines: List<String>, width: Double, height: Double, preferred: Int, spacing: Int): Int {
        // Estimate wraps in points, then let Office adjust for its installed fonts.
        val advances = lines.map { line -> line.sumOf { if (it.isSurrogate() || it < '⺀') 0.62 else 1.0 } }
        return (preferred downTo 7).firstOrNull { size ->
            val wrapped = advances.sumOf { kotlin.math.ceil(it * size / (width * 72)).coerceAtLeast(1.0) }
            wrapped * size * (spacing / 100.0) * 1.14 <= height * 72
        } ?: 7
    }

    private fun solidFill(color: String) = """<a:solidFill><a:srgbClr val="$color"/></a:solidFill>"""

    private fun imageShape(name: String, id: Int, relationshipId: String, x: Double, y: Double, width: Double, height: Double): String = """
        <p:pic><p:nvPicPr><p:cNvPr id="$id" name="${officeEscape(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="$relationshipId"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>
    """.trimIndent()

    private fun tableShape(id: Int, headers: List<String>, rows: List<List<String>>, x: Double, y: Double, width: Double, height: Double): String {
        val columns = headers.size
        val rowHeight = height / (rows.size + 1).coerceAtLeast(1)
        val colWidth = width / columns
        return buildString {
            append("<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id=\"$id\" name=\"Data table\"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x=\"${emu(x)}\" y=\"${emu(y)}\"/><a:ext cx=\"${emu(width)}\" cy=\"${emu(height)}\"/></p:xfrm><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/table\"><a:tbl><a:tblPr firstRow=\"1\" bandRow=\"1\"/><a:tblGrid>")
            repeat(columns) { append("<a:gridCol w=\"${emu(colWidth)}\"/>") }
            append("</a:tblGrid>")
            row(headers, rowHeight, colWidth, 0)
            rows.forEachIndexed { index, values -> row(values, rowHeight, colWidth, index + 1) }
            append("</a:tbl></a:graphicData></a:graphic></p:graphicFrame>")
        }
    }

    private fun StringBuilder.row(values: List<String>, height: Double, width: Double, index: Int) {
        val header = index == 0
        val fill = when {
            header -> colors.primary
            index % 2 == 1 -> colors.card
            else -> alternateCard
        }
        append("""<a:tr h="${emu(height)}">""")
        for (value in values) {
            append("<a:tc><a:txBody>")
            append(textBody(value, width - 0.20, height - 0.08, if (header) "FFFFFF" else colors.text, 13, header, "l", 100))
            append("""</a:txBody><a:tcPr marL="91440" marR="91440" marT="36576" marB="36576" anchor="ctr">""")
            for (side in listOf("L", "R", "T", "B")) {
                append("""<a:ln$side w="6350">${solidFill(colors.border)}</a:ln$side>""")
            }
            append("${solidFill(fill)}</a:tcPr></a:tc>")
        }
        append("</a:tr>")
    }

    private fun emu(inches: Double): Long = kotlin.math.round(inches * EMU_PER_INCH).toLong()
}

private data class PptImage(
    val slideNumber: Int,
    val number: Int,
    val extension: String,
    val bytes: ByteArray,
) {
    val relationshipId: String get() = "rIdImage$number"
    val partName: String get() = "image$number.$extension"
}
