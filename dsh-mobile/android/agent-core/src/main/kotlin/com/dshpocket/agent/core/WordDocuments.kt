package com.dshpocket.agent.core

import kotlin.math.roundToLong

class DocCreateWordTool(private val workspace: Workspace, private val ledger: CheckpointLedger? = null) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "doc_create_word",
        description = "Create a local Word (.docx) deliverable from structured content.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to officeStringSchema("New workspace-relative output path. A bare name gets .docx."),
                "title" to officeStringSchema("Document title."),
                "subtitle" to officeStringSchema("Optional subtitle."),
                "author" to officeStringSchema("Optional document author."),
                "header" to officeStringSchema("Optional running header text."),
                "footer" to officeStringSchema("Optional running footer text."),
                "blocks" to mapOf(
                    "type" to "array",
                    "items" to mapOf(
                        "type" to "object",
                        "properties" to mapOf(
                            "type" to mapOf("type" to "string", "enum" to WORD_BLOCKS),
                            "text" to officeStringSchema("Text for a heading, paragraph or quote."),
                            "runs" to mapOf("type" to "array", "items" to mapOf("type" to "object", "properties" to WORD_RUN)),
                            "level" to mapOf("type" to "integer", "minimum" to 1, "maximum" to 3, "default" to 1),
                            "alignment" to mapOf("type" to "string", "enum" to WORD_ALIGNMENTS),
                            "items" to mapOf("type" to "array", "items" to mapOf("type" to "string")),
                            "headers" to mapOf("type" to "array", "items" to mapOf("type" to "string")),
                            "rows" to mapOf("type" to "array", "items" to mapOf("type" to "array", "items" to mapOf("type" to "string"))),
                            "path" to officeStringSchema("Existing workspace-relative PNG or JPEG image."),
                            "width" to mapOf("type" to "number", "description" to "Image width in pixels."),
                            "height" to mapOf("type" to "number", "description" to "Image height in pixels."),
                            "scale" to mapOf("type" to "number", "description" to "Image size multiplier. Defaults to 1."),
                            "caption" to officeStringSchema("Optional image caption."),
                        ) + WORD_RUN,
                        "required" to listOf("type"),
                    ),
                ),
            ),
            "required" to listOf("path", "title", "blocks"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val input = OfficeInput()
        val args = call.arguments
        val path = args["path"] as? String ?: throw IllegalArgumentException("path must be text")
        val blocks = input.list(args["blocks"], "blocks", 500).map { officeObject(it, "block") }
        val document = WordDocument(workspace, input, args)
        val counts = blocks.groupingBy { it["type"] }.eachCount()
        val summary = "Word 文档 · ${counts["heading"] ?: 0} 个标题 · ${counts["table"] ?: 0} 张表格 · ${counts["image"] ?: 0} 张图片"
        val journal = ledger?.takeIf { it.active() }
            ?: return OfficeFiles.create(workspace, path, "docx", summary) { document.write(it, blocks) }
        val relative = OfficeFiles.outputParts(path, "docx").joinToString("/")
        val signature = digestArguments(args - "path")
        val item = CheckpointLedger.Item("本地文件", relative, spec.name)
        fun hash(file: java.nio.file.Path): String = java.security.MessageDigest.getInstance("SHA-256")
            .digest(java.nio.file.Files.readAllBytes(file)).joinToString("") { "%02x".format(it) }
        synchronized(workspace) {
            val prior = journal.get(item) ?: journal.entries().firstOrNull { it.item.operation == spec.name && it.signature == signature }
            if (prior != null) {
                val file = runCatching { OfficeFiles.resolve(workspace, prior.item.item) }.getOrNull()
                if (prior.signature == signature && file != null && hash(file) == prior.evidence) {
                    val check = workspace.officeRenderer?.check(workspace, file, "docx", 1)
                    journal.confirm(prior.item, signature, prior.evidence)
                    val saved = OfficeDeliverable(prior.item.item, file.fileName.toString(), "docx", java.nio.file.Files.size(file), listOfNotNull(summary, check?.detail()).joinToString(" · "), check?.pages)
                    return ToolOutput(ToolStatus.OK, saved.toJsonString(), images = check?.images.orEmpty(), deliverable = saved)
                }
                return ToolOutput(ToolStatus.DENIED, "DOCUMENT_RECONCILIATION_REQUIRED: 请核对已登记的文件 "+prior.item.item)
            }
            val result = OfficeFiles.create(workspace, path, "docx", summary, beforePublish = { journal.begin(item, signature, hash(it)) }) { document.write(it, blocks) }
            val saved = OfficeFiles.resolve(workspace, relative)
            val expected = requireNotNull(journal.get(item)).evidence
            check(hash(saved) == expected) { "DOCUMENT_RESULT_UNCERTAIN" }
            journal.confirm(item, signature, expected)
            return result
        }
    }
}

private val WORD_BLOCKS = listOf("heading", "paragraph", "bullet_list", "numbered_list", "quote", "table", "image", "page_break")
internal val WORD_ALIGNMENTS = listOf("left", "center", "right", "justify")
internal val WORD_RUN = mapOf(
    "text" to officeStringSchema("Text for this run."),
    "bold" to mapOf("type" to "boolean"),
    "italic" to mapOf("type" to "boolean"),
    "highlight" to officeStringSchema("Highlight color, e.g. yellow, green or cyan."),
)
private val WORD_HIGHLIGHTS = setOf(
    "black", "blue", "cyan", "green", "magenta", "red", "yellow", "white", "darkBlue", "darkCyan",
    "darkGreen", "darkMagenta", "darkRed", "darkYellow", "darkGray", "lightGray", "none",
)
private const val WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
private const val DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006"
internal const val WORD_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml"
private const val IMAGE_MAX_BYTES = 4L * 1024 * 1024
private const val EMU_PER_PIXEL = 9_525L

private class WordDocument(private val workspace: Workspace, private val input: OfficeInput, args: Map<String, Any?>) {
    private val content = WordBlockContent(input)
    private val title = input.text(args["title"], "title", 512).also { require(it.isNotBlank()) { "title must not be empty" } }
    private val subtitle = input.optionalText(args["subtitle"], "subtitle", 512)
    private val author = input.optionalText(args["author"], "author", 512)
    private val header = input.optionalText(args["header"], "header")
    private val footer = input.optionalText(args["footer"], "footer")
    private val images = mutableListOf<WordImage>()
    private val lists = mutableListOf<Boolean>()
    private var imageBytes = 0L
    private var listItems = 0

    fun write(pkg: OfficePackage, blocks: List<Map<*, *>>) {
        val document = buildString {
            append("""<w:document xmlns:w="$WORD_NS" xmlns:r="$OFFICE_REL_NS" xmlns:wp="$DRAWING_NS/wordprocessingDrawing" xmlns:a="$DRAWING_NS/main" xmlns:pic="$DRAWING_NS/picture"><w:body>""")
            paragraph(wordRun(title), "Title")
            subtitle?.let { paragraph(wordRun(it), "Subtitle") }
            blocks.forEach { block(it) }
            append("<w:sectPr>")
            if (header != null) append("<w:headerReference w:type=\"default\" r:id=\"header\"/>")
            if (footer != null) append("<w:footerReference w:type=\"default\" r:id=\"footer\"/>")
            append("""<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>""")
        }
        val overrides = linkedMapOf(
            "word/document.xml" to "$WORD_CONTENT_TYPE.document.main+xml",
            "word/styles.xml" to "$WORD_CONTENT_TYPE.styles+xml",
            "docProps/core.xml" to "application/vnd.openxmlformats-package.core-properties+xml",
        )
        val relationships = mutableListOf(officeRelationship("styles", "styles", "styles.xml"))
        fun optionalPart(name: String, xml: String) {
            overrides["word/$name.xml"] = "$WORD_CONTENT_TYPE.$name+xml"
            relationships += officeRelationship(name, name, "$name.xml")
            pkg.xml("word/$name.xml", xml)
        }
        header?.let { optionalPart("header", "<w:hdr xmlns:w=\"$WORD_NS\"><w:p><w:pPr><w:pStyle w:val=\"Header\"/></w:pPr>${wordRun(it)}</w:p></w:hdr>") }
        footer?.let { optionalPart("footer", "<w:ftr xmlns:w=\"$WORD_NS\"><w:p><w:pPr><w:pStyle w:val=\"Footer\"/></w:pPr>${wordRun(it)}</w:p></w:ftr>") }
        optionalPart("numbering", numbering())
        val imageTypes = linkedMapOf<String, String>()
        for (image in images) {
            imageTypes[image.extension] = if (image.extension == "png") "image/png" else "image/jpeg"
            relationships += officeRelationship(image.id, "image", image.part)
            pkg.entry("word/${image.part}", image.bytes)
        }
        pkg.types(overrides, imageTypes)
        pkg.relationships("_rels/.rels", listOf(
            officeRelationship("officeDocument", "officeDocument", "word/document.xml"),
            OfficeRelationship("coreProperties", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"),
        ))
        pkg.relationships("word/_rels/document.xml.rels", relationships)
        pkg.xml("docProps/core.xml", coreProperties())
        pkg.xml("word/document.xml", document)
        pkg.xml("word/styles.xml", WORD_STYLES)
    }

    private fun StringBuilder.block(block: Map<*, *>) {
        when (val type = block["type"]) {
            "heading" -> {
                val level = officeNumber(block["level"] ?: 1, "heading level")
                require(level == 1.0 || level == 2.0 || level == 3.0) { "heading level must be 1–3" }
                paragraph(content.runs(block), "Heading${level.toInt()}", content.alignment(block))
            }
            "paragraph" -> paragraph(content.runs(block), alignment = content.alignment(block))
            "quote" -> paragraph(content.runs(block), "Quote", content.alignment(block))
            "bullet_list", "numbered_list" -> {
                val items = input.list(block["items"], "list items", 300)
                require(items.isNotEmpty()) { "list items must not be empty" }
                listItems += items.size
                require(listItems <= 5_000) { "too many Word list items" }
                lists += type == "numbered_list"
                for (item in items) {
                    val itemRuns = if (item is Map<*, *>) content.runs(item) else wordRun(input.text(item, "list item"))
                    paragraph(itemRuns, numId = lists.size)
                }
            }
            "table" -> with(content) { table(block) }
            "image" -> image(block)
            "page_break" -> paragraph("<w:r><w:br w:type=\"page\"/></w:r>")
            else -> throw IllegalArgumentException("unsupported Word block type: $type")
        }
    }

    private fun StringBuilder.image(block: Map<*, *>) {
        require(images.size < 24) { "too many Word images" }
        val relativePath = block["path"] as? String ?: throw IllegalArgumentException("image path must be text")
        val source = OfficeFiles.readImage(workspace, relativePath, IMAGE_MAX_BYTES)
        val (extension, bytes, sourceWidth, sourceHeight) = source
        imageBytes += bytes.size
        require(imageBytes <= 12L * 1024 * 1024) { "Word images exceed 12 MiB in total" }
        fun measure(value: Any?, name: String): Double? = value?.let {
            officeNumber(it, name).also { size -> require(size in 1.0..8192.0) { "$name must be 1–8192 pixels" } }
        }
        val scale = block["scale"]?.let { officeNumber(it, "image scale") } ?: 1.0
        require(scale in 0.01..10.0) { "image scale must be 0.01–10" }
        val width = measure(block["width"] ?: block["widthPx"], "image width")
        val height = measure(block["height"] ?: block["heightPx"], "image height")
        val desiredWidth = (width ?: height?.let { it * sourceWidth / sourceHeight } ?: sourceWidth.toDouble()) * scale
        val desiredHeight = (height ?: width?.let { it * sourceHeight / sourceWidth } ?: sourceHeight.toDouble()) * scale
        val fit = minOf(1.0, 624.0 / desiredWidth, 840.0 / desiredHeight)
        val cx = (desiredWidth * fit * EMU_PER_PIXEL).roundToLong().coerceAtLeast(1)
        val cy = (desiredHeight * fit * EMU_PER_PIXEL).roundToLong().coerceAtLeast(1)
        val number = images.size + 1
        val image = WordImage(number, extension, bytes)
        images += image
        paragraph(
            """<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="$cx" cy="$cy"/><wp:docPr id="$number" name="Image $number"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="$DRAWING_NS/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="$number" name="Image $number"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${image.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="$cx" cy="$cy"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>""",
            alignment = "center",
        )
        input.optionalText(block["caption"], "caption")?.let { paragraph(wordRun(it), "Caption", "center") }
    }

    private fun numbering(): String = buildString {
        append("<w:numbering xmlns:w=\"$WORD_NS\">")
        for ((id, format, text) in listOf(Triple(0, "bullet", "•"), Triple(1, "decimal", "%1."))) {
            append("""<w:abstractNum w:abstractNumId="$id"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="$format"/><w:lvlText w:val="$text"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>""")
        }
        lists.forEachIndexed { index, ordered ->
            val abstractId = if (ordered) 1 else 0
            append("""<w:num w:numId="${index + 1}"><w:abstractNumId w:val="$abstractId"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>""")
        }
        append("</w:numbering>")
    }

    private fun coreProperties() = buildString {
        append("""<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">""")
        append("<dc:title>${officeEscape(title)}</dc:title>")
        subtitle?.let { append("<dc:subject>${officeEscape(it)}</dc:subject>") }
        author?.let { append("<dc:creator>${officeEscape(it)}</dc:creator>") }
        append("</cp:coreProperties>")
    }
}

internal class WordBlockContent(private val input: OfficeInput) {
    private var runCount = 0
    private var tableCells = 0

    fun runs(block: Map<*, *>): String {
        val bold = officeBoolean(block["bold"], "bold")
        val italic = officeBoolean(block["italic"], "italic")
        val highlight = highlight(block["highlight"])
        val items = block["runs"] ?: return wordRun(input.text(block["text"], "text"), bold, italic, highlight)
        require(block["text"] == null) { "use either text or runs" }
        val runs = input.list(items, "runs", 300)
        runCount += runs.size
        require(runCount <= 5_000) { "too many Word text runs" }
        return buildString {
            for (value in runs) {
                val run = officeObject(value, "run")
                append(wordRun(
                    input.text(run["text"], "run text"),
                    officeBoolean(run["bold"], "run bold", bold),
                    officeBoolean(run["italic"], "run italic", italic),
                    if ("highlight" in run) highlight(run["highlight"]) else highlight,
                ))
            }
        }
    }

    fun alignment(block: Map<*, *>): String? {
        val value = block["alignment"] ?: block["align"] ?: return null
        require(value in WORD_ALIGNMENTS) { "unsupported paragraph alignment" }
        return if (value == "justify") "both" else value as String
    }

    private fun highlight(value: Any?): String? = when (value) {
        null, false -> null
        true -> "yellow"
        in WORD_HIGHLIGHTS -> value as String
        else -> throw IllegalArgumentException("unsupported Word highlight color")
    }

    fun StringBuilder.table(block: Map<*, *>) {
        val headers = block["headers"]?.let { input.list(it, "table headers", 50) }
        val rows = input.list(block["rows"], "table rows", 300).map { input.list(it, "table row", 50) }
        val columns = maxOf(headers?.size ?: 0, rows.maxOfOrNull { it.size } ?: 0)
        require(columns > 0) { "table must have at least one column" }
        tableCells += columns * (rows.size + if (headers != null) 1 else 0)
        require(tableCells <= 5_000) { "too many Word table cells" }
        val width = 9360 / columns
        append("""<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid>""")
        repeat(columns) { append("<w:gridCol w:w=\"$width\"/>") }
        append("</w:tblGrid>")
        fun row(values: List<*>, header: Boolean) {
            append("<w:tr>")
            if (header) append("<w:trPr><w:tblHeader/></w:trPr>")
            repeat(columns) { column ->
                val text = when (val value = values.getOrNull(column)) {
                    null -> ""
                    is String -> input.text(value, "table cell")
                    is Number, is Boolean -> input.text(value.toString(), "table cell")
                    else -> throw IllegalArgumentException("table cell must be a scalar")
                }
                append("<w:tc><w:tcPr><w:tcW w:w=\"$width\" w:type=\"dxa\"/>")
                if (header) append("<w:shd w:val=\"clear\" w:fill=\"DCE6F1\"/>")
                append("</w:tcPr>")
                paragraph(wordRun(text, bold = header))
                append("</w:tc>")
            }
            append("</w:tr>")
        }
        headers?.let { row(it, true) }
        rows.forEach { row(it, false) }
        append("</w:tbl>")
    }
}

internal fun StringBuilder.paragraph(content: String, style: String? = null, alignment: String? = null, numId: Int? = null) {
    append("<w:p>")
    if (style != null || alignment != null || numId != null) {
        append("<w:pPr>")
        if (style != null) append("<w:pStyle w:val=\"$style\"/>")
        if (numId != null) append("<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"$numId\"/></w:numPr>")
        if (alignment != null) append("<w:jc w:val=\"$alignment\"/>")
        append("</w:pPr>")
    }
    append(content).append("</w:p>")
}

private val wordWhitespace = Regex("\r\n|[\r\n\t]")

internal fun wordRun(text: String, bold: Boolean = false, italic: Boolean = false, highlight: String? = null) = buildString {
    append("<w:r>")
    if (bold || italic || highlight != null) {
        append("<w:rPr>")
        if (bold) append("<w:b/><w:bCs/>")
        if (italic) append("<w:i/><w:iCs/>")
        if (highlight != null) append("<w:highlight w:val=\"$highlight\"/>")
        append("</w:rPr>")
    }
    fun segment(start: Int, end: Int) {
        if (start < end) append("<w:t xml:space=\"preserve\">${officeEscape(text.substring(start, end))}</w:t>")
    }
    var start = 0
    for (match in wordWhitespace.findAll(text)) {
        segment(start, match.range.first)
        append(if (match.value == "\t") "<w:tab/>" else "<w:br/>")
        start = match.range.last + 1
    }
    segment(start, text.length)
    append("</w:r>")
}

private const val WORD_FONTS = "<w:rFonts w:ascii=\"Calibri\" w:hAnsi=\"Calibri\" w:eastAsia=\"Microsoft YaHei\" w:cs=\"Arial\"/>"
private val WORD_STYLES = buildString {
    append("""<w:styles xmlns:w="$WORD_NS"><w:docDefaults><w:rPrDefault><w:rPr>$WORD_FONTS<w:sz w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>""")
    fun style(id: String, name: String, p: String, r: String) {
        append("""<w:style w:type="paragraph" w:styleId="$id"><w:name w:val="$name"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>$p</w:pPr><w:rPr>$r</w:rPr></w:style>""")
    }
    style("Title", "Title", "<w:keepNext/>", "<w:b/><w:sz w:val=\"56\"/>")
    style("Subtitle", "Subtitle", "<w:keepNext/>", "<w:color w:val=\"595959\"/><w:sz w:val=\"30\"/>")
    for ((index, size) in listOf(36, 30, 26).withIndex()) {
        style("Heading${index + 1}", "heading ${index + 1}", "<w:keepNext/><w:keepLines/><w:spacing w:before=\"240\" w:after=\"120\"/><w:outlineLvl w:val=\"$index\"/>", "<w:b/><w:color w:val=\"244061\"/><w:sz w:val=\"$size\"/>")
    }
    style("Quote", "Quote", "<w:ind w:left=\"480\" w:right=\"480\"/>", "<w:i/><w:color w:val=\"404040\"/>")
    style("Caption", "Caption", "", "<w:i/><w:sz w:val=\"18\"/>")
    style("Header", "Header", "", "<w:sz w:val=\"18\"/>")
    style("Footer", "Footer", "", "<w:sz w:val=\"18\"/>")
    append("""<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>""")
    for (side in listOf("top", "left", "bottom", "right", "insideH", "insideV")) {
        append("<w:$side w:val=\"single\" w:sz=\"4\" w:color=\"BFBFBF\"/>")
    }
    append("</w:tblBorders></w:tblPr></w:style></w:styles>")
}

private data class WordImage(val number: Int, val extension: String, val bytes: ByteArray) {
    val id = "image$number"
    val part = "media/$id.$extension"
}
