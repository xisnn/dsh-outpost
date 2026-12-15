package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.charset.CodingErrorAction
import org.w3c.dom.Element
import org.w3c.dom.Node
import kotlin.math.floor

class DocCreatePdfTool(private val workspace: Workspace, private val renderer: PdfRendererEngine) : AgentTool {
    constructor(workspace: Workspace, write: (PdfContent, OutputStream) -> Int) : this(workspace, PdfRendererEngine { content, output -> write(content, output) })

    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "doc_create_pdf",
        description = "Create a local PDF from Word-compatible blocks or a workspace Markdown, text, or DOCX file. Source content is laid out as a new PDF.",
        parameters = mapOf(
            "type" to "object",
            "properties" to (DocCreateWordTool(workspace).spec.parameters["properties"] as Map<*, *>) + mapOf(
                "path" to officeStringSchema("New workspace-relative output path. A bare name gets .pdf."),
                "title" to officeStringSchema("Document title. Required when no sourcePath is given."),
                "sourcePath" to officeStringSchema("Optional workspace-relative .md, .txt, or .docx file. Additional blocks follow the source content."),
                "pageSize" to mapOf("type" to "string", "enum" to listOf("A4", "Letter"), "default" to "A4"),
                "pageNumbers" to mapOf("type" to "boolean", "default" to true),
            ),
            "required" to listOf("path"),
            "anyOf" to listOf(mapOf("required" to listOf("title", "blocks")), mapOf("required" to listOf("sourcePath"))),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val args = call.arguments
        val path = args["path"] as? String ?: throw IllegalArgumentException("path must be text")
        val content = PdfInput(workspace).read(args)
        return OfficeFiles.publish(workspace, path, "pdf") { output ->
            val pages = renderer.write(content, output)
            require(pages in 1..PDF_MAX_PAGES) { "PDF must contain 1–$PDF_MAX_PAGES pages" }
            DocumentSummary("PDF 文档 · $pages 页", pages, content.paper.label)
        }
    }
}

fun interface PdfRendererEngine {
    fun write(content: PdfContent, output: OutputStream): Int
}

enum class PdfPaper(val label: String, val width: Int, val height: Int) {
    A4("A4", 595, 842), LETTER("Letter", 612, 792),
}

data class PdfContent(
    val blocks: List<PdfBlock>,
    val header: String? = null,
    val footer: String? = null,
    val pageNumbers: Boolean = true,
    val paper: PdfPaper = PdfPaper.A4,
)

sealed interface PdfBlock {
    data class Paragraph(val text: PdfText, val indent: Float = 0f, val gap: Float = 7f) : PdfBlock
    data class Table(val header: List<String>?, val rows: List<List<String>>, val columns: Int) : PdfBlock
    data class Image(val bytes: ByteArray, val width: Float, val height: Float, val caption: String?) : PdfBlock
    data object PageBreak : PdfBlock
}

enum class PdfAlignment { LEFT, CENTER, RIGHT, JUSTIFY }

data class PdfRun(val text: String, val bold: Boolean = false, val italic: Boolean = false, val highlight: String? = null)

data class PdfText(
    val runs: List<PdfRun>,
    val size: Float = 11f,
    val alignment: PdfAlignment = PdfAlignment.LEFT,
    val muted: Boolean = false,
    val monospace: Boolean = false,
)

/** Line tops use point units and include the last line's bottom at [lineCount]. */
interface PdfMeasuredText {
    val source: PdfText
    val lineCount: Int
    fun lineTop(line: Int): Int
}

fun interface PdfTextMeasurer {
    fun measure(text: PdfText, width: Int): PdfMeasuredText
}

data class PdfPlan(val width: Int, val height: Int, val pages: List<List<PdfPlacement>>)

sealed interface PdfPlacement {
    data class Text(
        val layout: PdfMeasuredText,
        val x: Float,
        val y: Float,
        val width: Float,
        val firstLine: Int,
        val endLine: Int,
    ) : PdfPlacement

    data class Cell(val x: Float, val y: Float, val width: Float, val height: Float, val header: Boolean) : PdfPlacement
    data class Image(val bytes: ByteArray, val x: Float, val y: Float, val width: Float, val height: Float) : PdfPlacement
}

class PdfLayoutPlanner(private val measurer: PdfTextMeasurer) {
    fun plan(content: PdfContent): PdfPlan = Layout(content).plan()

    private inner class Layout(private val content: PdfContent) {
        private val width = content.paper.width
        private val height = content.paper.height
        private val bodyWidth = width - MARGIN * 2
        private val header = runningText(content.header, bodyWidth)
        private val footerWidth = bodyWidth - if (content.pageNumbers) NUMBER_WIDTH else 0f
        private val footer = runningText(content.footer, footerWidth)
        private val top = if (header == null) MARGIN else maxOf(MARGIN, EDGE + header.height() + 14f)
        private val bottom = if (footer == null) height - MARGIN else minOf(height - MARGIN, height - EDGE - footer.height() - 14f)
        private val pages = mutableListOf<MutableList<PdfPlacement>>()
        private var y = top
        private val page get() = pages.last()
        private val bodyHeight get() = bottom - top

        fun plan(): PdfPlan {
            newPage()
            content.blocks.forEach { block ->
                when (block) {
                    is PdfBlock.Paragraph -> paragraph(block)
                    is PdfBlock.Table -> table(block)
                    is PdfBlock.Image -> image(block)
                    PdfBlock.PageBreak -> newPage()
                }
            }
            pages.forEachIndexed { index, placements ->
                header?.let { placements += wholeText(it, MARGIN, EDGE, bodyWidth) }
                footer?.let { placements += wholeText(it, MARGIN, height - EDGE - it.height(), footerWidth) }
                if (content.pageNumbers) {
                    val number = "${index + 1} / ${pages.size}"
                    val layout = measure(PdfText(listOf(PdfRun(number)), 9f, PdfAlignment.RIGHT, muted = true), NUMBER_WIDTH)
                    placements += wholeText(layout, width - MARGIN - NUMBER_WIDTH, height - EDGE - layout.height(), NUMBER_WIDTH)
                }
            }
            return PdfPlan(width, height, pages)
        }

        private fun runningText(value: String?, width: Float): PdfMeasuredText? {
            if (value.isNullOrBlank()) return null
            return measure(PdfText(listOf(PdfRun(value)), 9f, muted = true), width).also {
                require(it.height() <= 56) { "PDF header or footer is too tall" }
            }
        }

        private fun newPage() {
            require(pages.size < PDF_MAX_PAGES) { "PDF exceeds $PDF_MAX_PAGES pages" }
            pages.add(mutableListOf())
            y = top
        }

        private fun measure(text: PdfText, width: Float) = measurer.measure(text, floor(width).toInt().coerceAtLeast(1))
            .also { require(it.lineCount > 0 && it.height() > 0) { "invalid PDF text metrics" } }

        private fun paragraph(block: PdfBlock.Paragraph) {
            val x = MARGIN + block.indent
            val width = bodyWidth - block.indent
            val layout = measure(block.text, width)
            if (block.text.size > 11f && y > top && layout.height() <= bodyHeight && y + layout.height() > bottom) newPage()
            var start = 0
            while (start < layout.lineCount) {
                val end = layout.fit(start, bottom - y)
                if (end == start) {
                    require(y > top) { "PDF text line is taller than a page" }
                    newPage()
                    continue
                }
                page += PdfPlacement.Text(layout, x, y, width, start, end)
                y += layout.height(start, end)
                start = end
            }
            y = minOf(y + block.gap, bottom)
        }

        private fun table(block: PdfBlock.Table) {
            val columnWidth = bodyWidth / block.columns
            val padding = minOf(4f, columnWidth / 5f)
            val textWidth = columnWidth - 2 * padding
            val fontSize = minOf(10f, textWidth * 0.9f)
            fun measureRow(row: List<String>, header: Boolean) = List(block.columns) { column ->
                measure(PdfText(listOf(PdfRun(row.getOrElse(column) { "" }, bold = header)), fontSize), textWidth)
            }
            fun rowHeight(row: List<PdfMeasuredText>) = row.maxOf { it.height() } + 2 * padding
            fun draw(row: List<PdfMeasuredText>, starts: IntArray, ends: IntArray, header: Boolean) {
                val height = row.indices.maxOf { row[it].height(starts[it], ends[it]) } + 2 * padding
                row.forEachIndexed { index, layout ->
                    val x = MARGIN + columnWidth * index
                    page += PdfPlacement.Cell(x, y, columnWidth, height, header)
                    if (starts[index] < ends[index]) {
                        page += PdfPlacement.Text(layout, x + padding, y + padding, textWidth, starts[index], ends[index])
                    }
                }
                y += height
            }
            val heading = block.header?.let { measureRow(it, true) }
            val firstRow = block.rows.firstOrNull()?.let { measureRow(it, false) }
            val headingHeight = heading?.let(::rowHeight) ?: 0f
            val firstRowLead = firstRow?.maxOf { it.height(0, 1) + 2 * padding } ?: 0f
            val pairHeight = headingHeight + firstRowLead
            if (heading != null && pairHeight <= bodyHeight && y + pairHeight > bottom) newPage()

            fun place(row: List<PdfMeasuredText>, header: Boolean) {
                fun advance(required: Float) {
                    newPage()
                    if (!header && heading != null && headingHeight + required <= bodyHeight) {
                        draw(heading, IntArray(heading.size), IntArray(heading.size) { heading[it].lineCount }, true)
                    }
                }
                val fullHeight = rowHeight(row)
                val freshSpace = bodyHeight - if (header) 0f else headingHeight
                if (y > top && fullHeight > bottom - y && fullHeight <= freshSpace) advance(fullHeight)
                val starts = IntArray(row.size)
                while (row.indices.any { starts[it] < row[it].lineCount }) {
                    val space = bottom - y - 2 * padding
                    val ends = IntArray(row.size) { row[it].fit(starts[it], space) }
                    if (ends.contentEquals(starts)) {
                        require(y > top) { "PDF table line is taller than a page" }
                        val lead = row.indices.filter { starts[it] < row[it].lineCount }
                            .maxOf { row[it].height(starts[it], starts[it] + 1) } + 2 * padding
                        advance(lead)
                    } else {
                        draw(row, starts, ends, header)
                        ends.copyInto(starts)
                    }
                }
            }
            heading?.let { place(it, true) }
            block.rows.forEachIndexed { index, row -> place(if (index == 0) checkNotNull(firstRow) else measureRow(row, false), false) }
            y = minOf(y + 9f, bottom)
        }

        private fun image(block: PdfBlock.Image) {
            val caption = block.caption?.let { measure(PdfText(listOf(PdfRun(it, italic = true)), 9f, PdfAlignment.CENTER, muted = true), bodyWidth) }
            val captionSpace = caption?.let { it.height() + 5f } ?: 0f
            require(captionSpace <= bodyHeight / 2) { "PDF image caption is too tall" }
            val fit = minOf(1f, bodyWidth / block.width, (bodyHeight - captionSpace) / block.height)
            val imageWidth = block.width * fit
            val imageHeight = block.height * fit
            if (y > top && y + imageHeight + captionSpace > bottom) newPage()
            page += PdfPlacement.Image(block.bytes, (width - imageWidth) / 2, y, imageWidth, imageHeight)
            y += imageHeight
            if (caption != null) {
                y += 5f
                page += wholeText(caption, MARGIN, y, bodyWidth)
                y += caption.height()
            }
            y = minOf(y + 9f, bottom)
        }
    }
}

private fun PdfMeasuredText.height(start: Int = 0, end: Int = lineCount) = lineTop(end) - lineTop(start)

private fun PdfMeasuredText.fit(start: Int, available: Float): Int {
    var end = start
    while (end < lineCount && height(start, end + 1) <= available) end++
    return end
}

private fun wholeText(layout: PdfMeasuredText, x: Float, y: Float, width: Float) =
    PdfPlacement.Text(layout, x, y, width, 0, layout.lineCount)

fun inspectWordContent(workspace: Workspace, path: Path): PdfContent = PdfInput(workspace).readWord(path)

private class PdfInput(private val workspace: Workspace) {
    private val input = OfficeInput()
    private val blocks = mutableListOf<PdfBlock>()
    private var runs = 0
    private var listItems = 0
    private var cells = 0
    private var images = 0
    private var imageBytes = 0L

    fun readWord(path: Path): PdfContent = EditableOfficePackage.open(path).use { pkg ->
        pkg.xml("[Content_Types].xml")
        val source = DocxSource(pkg)
        source.read()
        PdfContent(blocks, source.runningText("header"), source.runningText("footer"), pageNumbers = false)
    }

    fun read(args: Map<String, Any?>): PdfContent {
        val source = args["sourcePath"]?.let { input.text(it, "sourcePath", 512) }
        val title = input.optionalText(args["title"], "title", 512)
        require(title == null || title.isNotBlank()) { "title must not be empty" }
        require(source != null || (title != null && args["blocks"] != null)) { "provide title and blocks or sourcePath" }
        val paper = when (val value = args["pageSize"]) {
            null -> PdfPaper.A4
            else -> PdfPaper.entries.find { it.label.equals(value as? String, ignoreCase = true) }
                ?: throw IllegalArgumentException("pageSize must be A4 or Letter")
        }
        val pageNumbers = officeBoolean(args["pageNumbers"], "pageNumbers", true)
        var header = input.optionalText(args["header"], "header", 1024)
        var footer = input.optionalText(args["footer"], "footer", 1024)
        title?.let { add(paragraph(it, 28f, bold = true, gap = 10f)) }
        input.optionalText(args["subtitle"], "subtitle", 512)?.let { add(paragraph(it, 15f, muted = true)) }
        input.optionalText(args["author"], "author", 512)?.let { add(paragraph(it, 10f, muted = true)) }
        if (source != null) {
            val extension = source.substringAfterLast('.', "").lowercase()
            val maxBytes = if (extension == "docx") OfficeFiles.MAX_FILE_BYTES else MAX_TEXT_SOURCE_BYTES.toLong()
            val path = OfficeFiles.existing(workspace, source, setOf("md", "txt", "docx"), maxBytes)
            if (extension == "docx") {
                EditableOfficePackage.open(path).use { pkg ->
                    val doc = DocxSource(pkg)
                    doc.read()
                    if (header == null) header = doc.runningText("header")
                    if (footer == null) footer = doc.runningText("footer")
                }
            } else {
                textSource(path, extension == "md")
            }
        }
        args["blocks"]?.let { input.list(it, "blocks", 500).forEach { block -> structured(officeObject(block, "block")) } }
        return PdfContent(blocks, header, footer, pageNumbers, paper)
    }

    private fun add(block: PdfBlock) {
        require(blocks.size < 5_500) { "too many PDF paragraphs and blocks" }
        blocks += block
    }

    private fun structured(block: Map<*, *>) {
        when (val type = block["type"]) {
            "heading", "paragraph", "quote" -> {
                val level = if (type == "heading") officeNumber(block["level"] ?: 1, "heading level") else 0.0
                require(type != "heading" || level in listOf(1.0, 2.0, 3.0)) { "heading level must be 1–3" }
                val quote = type == "quote"
                val text = PdfText(styledRuns(block, level > 0, quote), headingSize(level.toInt()), alignment(block), muted = quote)
                add(PdfBlock.Paragraph(text, indent = if (quote) 18f else 0f))
            }
            "bullet_list", "numbered_list" -> {
                val items = input.list(block["items"], "list items", 300)
                require(items.isNotEmpty()) { "list items must not be empty" }
                items.forEachIndexed { index, item ->
                    val text = if (item is Map<*, *>) styledRuns(item) else listOf(PdfRun(input.text(item, "list item")))
                    addListItem(if (type == "numbered_list") "${index + 1}." else "•", text)
                }
            }
            "table" -> {
                fun values(row: List<*>) = row.map {
                    val value = when (it) {
                        null -> ""
                        is String, is Number, is Boolean -> it.toString()
                        else -> throw IllegalArgumentException("table cell must be a scalar")
                    }
                    input.text(value, "table cell")
                }
                val headers = block["headers"]?.let { values(input.list(it, "table headers", 50)) }
                val rows = input.list(block["rows"], "table rows", 300).map { values(input.list(it, "table row", 50)) }
                addTable(headers, rows)
            }
            "image" -> {
                val path = block["path"] as? String ?: throw IllegalArgumentException("image path must be text")
                val image = OfficeFiles.readImage(workspace, path, MAX_IMAGE_BYTES)
                fun dimension(value: Any?, name: String) = value?.let { officeNumber(it, name).also { size ->
                    require(size in 1.0..8192.0) { "$name must be 1–8192 pixels" }
                } }
                val scale = block["scale"]?.let { officeNumber(it, "image scale") } ?: 1.0
                require(scale in 0.01..10.0) { "image scale must be 0.01–10" }
                val width = dimension(block["width"] ?: block["widthPx"], "image width")
                val height = dimension(block["height"] ?: block["heightPx"], "image height")
                val desiredWidth = width ?: height?.let { it * image.width / image.height } ?: image.width.toDouble()
                val desiredHeight = height ?: width?.let { it * image.height / image.width } ?: image.height.toDouble()
                addImage(image.bytes, desiredWidth * scale * 0.75, desiredHeight * scale * 0.75, input.optionalText(block["caption"], "caption", 1024))
            }
            "page_break" -> add(PdfBlock.PageBreak)
            else -> throw IllegalArgumentException("unsupported PDF block type: $type")
        }
    }

    private fun styledRuns(block: Map<*, *>, defaultBold: Boolean = false, defaultItalic: Boolean = false): List<PdfRun> {
        val bold = officeBoolean(block["bold"], "bold", defaultBold)
        val italic = officeBoolean(block["italic"], "italic", defaultItalic)
        val highlight = highlight(block["highlight"])
        val items = block["runs"] ?: return listOf(run(input.text(block["text"], "text"), bold, italic, highlight))
        require(block["text"] == null) { "use either text or runs" }
        return input.list(items, "runs", 300).map {
            val item = officeObject(it, "run")
            run(input.text(item["text"], "run text"), officeBoolean(item["bold"], "run bold", bold),
                officeBoolean(item["italic"], "run italic", italic), if ("highlight" in item) highlight(item["highlight"]) else highlight)
        }
    }

    private fun run(text: String, bold: Boolean = false, italic: Boolean = false, highlight: String? = null): PdfRun {
        require(++runs <= 12_000) { "too many PDF text runs" }
        return PdfRun(text, bold, italic, highlight)
    }

    private fun alignment(block: Map<*, *>): PdfAlignment = when (block["alignment"] ?: block["align"]) {
        null, "left" -> PdfAlignment.LEFT
        "center" -> PdfAlignment.CENTER
        "right" -> PdfAlignment.RIGHT
        "justify" -> PdfAlignment.JUSTIFY
        else -> throw IllegalArgumentException("unsupported paragraph alignment")
    }

    private fun highlight(value: Any?): String? = when (value) {
        null, false, "none" -> null
        true -> "yellow"
        in PDF_HIGHLIGHTS -> value as String
        else -> throw IllegalArgumentException("unsupported PDF highlight color")
    }

    private fun addTable(header: List<String>?, rows: List<List<String>>) {
        val columns = maxOf(header?.size ?: 0, rows.maxOfOrNull { it.size } ?: 0)
        require(columns in 1..50 && rows.size <= 300) { "PDF table must have 1–50 columns and at most 300 rows" }
        cells += columns * (rows.size + if (header != null) 1 else 0)
        require(cells <= 5_000) { "too many PDF table cells" }
        add(PdfBlock.Table(header, rows, columns))
    }

    private fun addImage(bytes: ByteArray, width: Double, height: Double, caption: String? = null) {
        require(++images <= 24) { "too many PDF images" }
        imageBytes += bytes.size
        require(imageBytes <= 12L * 1024 * 1024) { "PDF images exceed 12 MiB in total" }
        add(PdfBlock.Image(bytes, width.toFloat(), height.toFloat(), caption))
    }

    private fun addListItem(marker: String, text: List<PdfRun>, indent: Float = 18f) {
        require(++listItems <= 5_000) { "too many PDF list items" }
        add(PdfBlock.Paragraph(PdfText(listOf(PdfRun("$marker  ")) + text), indent, 4f))
    }

    private fun textSource(path: Path, markdown: Boolean) {
        val bytes = Files.newInputStream(path, NOFOLLOW_LINKS).use { stream ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                require(output.size() + count <= MAX_TEXT_SOURCE_BYTES) { "PDF text source exceeds $MAX_TEXT_SOURCE_BYTES bytes" }
                output.write(buffer, 0, count)
            }
            output.toByteArray()
        }
        val raw = try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes)).toString().removePrefix("\uFEFF")
        } catch (error: java.nio.charset.CharacterCodingException) {
            throw IllegalArgumentException("PDF Markdown and text sources must be UTF-8", error)
        }
        val text = input.text(raw, "source text", MAX_TEXT_SOURCE_BYTES)
        if (!markdown) {
            add(paragraph(text, gap = 0f))
            return
        }
        val lines = text.lines()
        val prose = StringBuilder()
        var fence: String? = null
        fun flush() {
            if (prose.isEmpty()) return
            val block = if (fence == null) PdfBlock.Paragraph(PdfText(markdownRuns(prose.toString()))) else
                PdfBlock.Paragraph(PdfText(listOf(PdfRun(prose.toString())), 10f, monospace = true))
            add(block)
            prose.clear()
        }
        var index = 0
        while (index < lines.size) {
            val rawLine = lines[index++]
            val line = rawLine.trim()
            val delimiter = listOf("```", "~~~").firstOrNull { line.startsWith(it) }
            val activeFence = fence
            if (activeFence != null) {
                if (line.startsWith(activeFence) && line.all { it == activeFence[0] }) {
                    flush()
                    fence = null
                } else {
                    prose.append(rawLine).append('\n')
                }
                continue
            }
            val heading = MARKDOWN_HEADING.matchEntire(line)
            val list = MARKDOWN_LIST.matchEntire(line)
            when {
                delimiter != null -> { flush(); fence = delimiter }
                line.isBlank() -> flush()
                heading != null -> {
                    flush()
                    add(PdfBlock.Paragraph(PdfText(markdownRuns(heading.groupValues[2], bold = true), headingSize(heading.groupValues[1].length))))
                }
                list != null -> {
                    flush()
                    val marker = list.groupValues[1]
                    addListItem(if (marker.first().isDigit()) marker else "•", markdownRuns(list.groupValues[2]))
                }
                line.startsWith('>') -> {
                    flush()
                    add(PdfBlock.Paragraph(PdfText(markdownRuns(line.drop(1).trim(), italic = true), muted = true), indent = 18f))
                }
                '|' in line && index < lines.size && isMarkdownTableRule(lines[index]) -> {
                    flush()
                    index++
                    fun row(value: String) = value.trim().removePrefix("|").removeSuffix("|").split('|').map(String::trim)
                    val rows = mutableListOf<List<String>>()
                    while (index < lines.size && '|' in lines[index]) {
                        require(rows.size < 300) { "PDF table exceeds 300 rows" }
                        rows += row(lines[index++])
                    }
                    addTable(row(line), rows)
                }
                else -> {
                    if (prose.isNotEmpty()) prose.append(' ')
                    prose.append(line)
                }
            }
        }
        flush()
    }

    private fun markdownRuns(text: String, bold: Boolean = false, italic: Boolean = false): List<PdfRun> = buildList {
        var end = 0
        for (match in MARKDOWN_EMPHASIS.findAll(text)) {
            if (match.range.first > end) add(run(text.substring(end, match.range.first), bold, italic))
            val group = (1..4).first { match.groups[it] != null }
            add(run(match.groupValues[group], bold || group <= 2, italic || group > 2))
            end = match.range.last + 1
        }
        if (end < text.length) add(run(text.substring(end), bold, italic))
    }

    private inner class DocxSource(private val pkg: EditableOfficePackage) {
        private val main = pkg.mainPart()
        private val root = pkg.xml(main).documentElement
        private val ns = root.namespaceURI.also { require(it == WORD_NS || it == STRICT_WORD_NS) { "expected a Word document" } }
        private val relNs = if (ns == WORD_NS) OFFICE_REL_NS else STRICT_REL_NS
        private val drawingNs = if (ns == WORD_NS) DRAWING_NS else STRICT_DRAWING_NS
        private val body = requireNotNull(root.child("body")) { "DOCX has no document body" }
        private val relationships = pkg.relationships(main).associateBy { it.id }
        private val numbering by lazy {
            relationships.values.singleOrNull { it.kind == "numbering" }?.let { pkg.xml(it.part).documentElement }
        }
        private val listCounters = mutableMapOf<Pair<String, String>, Int>()

        fun read() {
            for (element in body.flowElements()) {
                when (element.localName) {
                    "p" -> readParagraph(element)
                    "tbl" -> readTable(element)
                }
            }
        }

        fun runningText(kind: String): String? {
            val section = body.child("sectPr") ?: return null
            val reference = section.children(ns, "${kind}Reference").firstOrNull { it.wordAttr("type") == "default" }
                ?: return null
            val relation = relationships[reference.getAttributeNS(relNs, "id")]?.takeIf { it.kind == kind } ?: return null
            val text = pkg.xml(relation.part).documentElement.flowElements().filter { it.localName == "p" }
                .joinToString("\n") { plainText(it) }
            return input.text(text, "DOCX $kind", 1024)
        }

        private fun readParagraph(element: Element) {
            val properties = element.child("pPr")
            val style = properties?.child("pStyle")?.wordAttr("val").orEmpty()
            val heading = style.removePrefix("Heading").takeIf { style.startsWith("Heading", ignoreCase = true) }
                ?.toIntOrNull() ?: 0
            val quote = style.equals("Quote", ignoreCase = true)
            val size = when (style.lowercase()) {
                "title" -> 28f
                "subtitle" -> 15f
                "caption" -> 9f
                else -> headingSize(heading)
            }
            val alignment = when (properties?.child("jc")?.wordAttr("val")) {
                "center" -> PdfAlignment.CENTER
                "right", "end" -> PdfAlignment.RIGHT
                "both", "distribute" -> PdfAlignment.JUSTIFY
                else -> PdfAlignment.LEFT
            }
            val bold = heading > 0 || style.equals("Title", ignoreCase = true)
            val muted = quote || style.equals("Subtitle", ignoreCase = true) || style.equals("Caption", ignoreCase = true)
            val listMarker = properties?.child("numPr")?.let(::marker)
            var markerUsed = false
            var emitted = false
            val pending = mutableListOf<PdfRun>()
            fun flush() {
                if (pending.isEmpty()) return
                val text = pending.toList()
                pending.clear()
                if (listMarker != null && !markerUsed) {
                    val (label, indent) = listMarker
                    addListItem(label, text, indent)
                    markerUsed = true
                } else {
                    add(PdfBlock.Paragraph(PdfText(text, size, alignment, muted), indent = if (quote) 18f else 0f))
                }
                emitted = true
            }
            if (properties?.child("pageBreakBefore")?.enabled() == true) add(PdfBlock.PageBreak)
            for (elementRun in element.flowElements().filter { it.localName == "r" }) {
                val props = elementRun.child("rPr")
                val runBold = props?.child("b")?.enabled() ?: bold
                val runItalic = props?.child("i")?.enabled() ?: quote
                val highlight = props?.child("highlight")?.wordAttr("val")?.takeIf { it in PDF_HIGHLIGHTS }
                val text = StringBuilder()
                fun flushRun() {
                    if (text.isNotEmpty()) {
                        pending += run(input.text(text.toString(), "DOCX run"), runBold, runItalic, highlight)
                        text.clear()
                    }
                }
                for (child in elementRun.flowElements()) {
                    when {
                        child.localName == "drawing" -> {
                            flushRun()
                            flush()
                            if (readImage(child)) emitted = true
                        }
                        child.localName == "br" && child.wordAttr("type") == "page" -> {
                            flushRun()
                            flush()
                            add(PdfBlock.PageBreak)
                            emitted = true
                        }
                        else -> text.append(runText(child))
                    }
                }
                flushRun()
            }
            flush()
            if (!emitted) add(paragraph("", size, gap = 0f))
        }

        private fun marker(props: Element): Pair<String, Float>? {
            val id = props.child("numId")?.wordAttr("val")?.takeUnless { it == "0" || it.isEmpty() } ?: return null
            val level = props.child("ilvl")?.wordAttr("val").orEmpty().ifEmpty { "0" }
            val number = numbering?.children(ns, "num")?.firstOrNull { it.wordAttr("numId") == id }
            val abstractId = number?.child("abstractNumId")?.wordAttr("val")
            val definition = numbering?.children(ns, "abstractNum")?.firstOrNull { it.wordAttr("abstractNumId") == abstractId }
                ?.children(ns, "lvl")?.firstOrNull { it.wordAttr("ilvl") == level }
            val override = number?.children(ns, "lvlOverride")?.firstOrNull { it.wordAttr("ilvl") == level }
            val format = (override?.child("lvl") ?: definition)?.child("numFmt")?.wordAttr("val")
            val marker = when (format) {
                "none" -> return null
                "decimal", "decimalZero" -> {
                    val first = (override?.child("startOverride") ?: definition?.child("start"))?.wordAttr("val")?.toIntOrNull()
                        ?.coerceIn(0, 1_000_000) ?: 1
                    val key = id to level
                    val current = listCounters.getOrDefault(key, first)
                    listCounters[key] = current + 1
                    "$current."
                }
                else -> "•"
            }
            return marker to (18f + (level.toIntOrNull()?.coerceIn(0, 8) ?: 0) * 9f)
        }

        private fun readTable(element: Element) {
            val rows = element.children(ns, "tr")
            require(rows.size <= 301) { "DOCX table exceeds PDF row limit" }
            val values = rows.map { row ->
                val columns = row.children(ns, "tc")
                require(columns.size <= 50) { "DOCX table exceeds PDF column limit" }
                columns.map { cell ->
                    val text = cell.flowElements().filter { it.localName == "p" }.joinToString("\n") { plainText(it) }
                    input.text(text, "DOCX table cell")
                }
            }
            val header = rows.firstOrNull()?.child("trPr")?.child("tblHeader")?.enabled() == true
            if (values.isNotEmpty()) addTable(if (header) values.first() else null, if (header) values.drop(1) else values)
        }

        private fun readImage(element: Element): Boolean {
            val blip = element.elements(drawingNs, "blip").firstOrNull() ?: return false
            val id = blip.getAttributeNS(relNs, "embed")
            val image = relationships[id]?.takeIf { it.kind == "image" } ?: return false
            if (image.part.substringAfterLast('.').lowercase() !in setOf("png", "jpg", "jpeg")) return false
            val drawing = element.flowElements().firstOrNull { it.localName == "inline" || it.localName == "anchor" } ?: return false
            val extent = drawing.children(drawing.namespaceURI, "extent").firstOrNull() ?: return false
            val width = extent.getAttribute("cx").toLongOrNull()?.takeIf { it > 0 } ?: return false
            val height = extent.getAttribute("cy").toLongOrNull()?.takeIf { it > 0 } ?: return false
            require(images < 24) { "too many PDF images" }
            val bytes = pkg.bytes(image.part, minOf(MAX_IMAGE_BYTES, 12L * 1024 * 1024 - imageBytes))
            addImage(bytes, width / 12_700.0, height / 12_700.0)
            return true
        }

        private fun plainText(paragraph: Element) = buildString {
            for (element in paragraph.flowElements().filter { it.localName == "r" }) {
                for (child in element.flowElements()) append(runText(child))
            }
        }

        private fun runText(element: Element): String = when (element.localName) {
            "t" -> element.textContent
            "tab" -> "\t"
            "br", "cr" -> "\n"
            "noBreakHyphen" -> "‑"
            else -> ""
        }

        private fun Element.child(name: String): Element? = children(ns, name).firstOrNull()
        private fun Element.wordAttr(name: String): String = getAttributeNS(ns, name)
        private fun Element.enabled() = wordAttr("val") !in setOf("0", "false", "off")

        private fun Element.flowElements(depth: Int = 0): Sequence<Element> = sequence {
            require(depth <= 32) { "DOCX layout nesting is too deep" }
            var child: Node? = firstChild
            while (child != null) {
                val element = child as? Element
                if (element != null) {
                    if (element.namespaceURI == ns && element.localName in DOCX_FLOW_WRAPPERS) {
                        yieldAll(element.flowElements(depth + 1))
                    } else {
                        yield(element)
                    }
                }
                child = child.nextSibling
            }
        }
    }
}

private fun paragraph(text: String, size: Float = 11f, bold: Boolean = false, muted: Boolean = false, gap: Float = 7f) =
    PdfBlock.Paragraph(PdfText(listOf(PdfRun(text, bold = bold)), size, muted = muted), gap = gap)

private fun headingSize(level: Int): Float = when (level) {
    0 -> 11f
    1 -> 20f
    2 -> 16f
    else -> 13f
}

private const val PDF_MAX_PAGES = 100
private const val MARGIN = 42f
private const val EDGE = 22f
private const val NUMBER_WIDTH = 64f
private const val MAX_IMAGE_BYTES = 4L * 1024 * 1024
private const val MAX_TEXT_SOURCE_BYTES = 1024 * 1024
private const val WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
private const val STRICT_WORD_NS = "http://purl.oclc.org/ooxml/wordprocessingml/main"
private const val STRICT_REL_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships"
private const val DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
private const val STRICT_DRAWING_NS = "http://purl.oclc.org/ooxml/drawingml/main"
private val DOCX_FLOW_WRAPPERS = setOf("hyperlink", "sdt", "sdtContent", "smartTag", "customXml", "ins", "moveTo")
private val PDF_HIGHLIGHTS = setOf(
    "black", "blue", "cyan", "green", "magenta", "red", "yellow", "white", "darkBlue", "darkCyan",
    "darkGreen", "darkMagenta", "darkRed", "darkYellow", "darkGray", "lightGray",
)
private val MARKDOWN_HEADING = Regex("(#{1,6})\\s+(.+)")
private val MARKDOWN_LIST = Regex("([-+*]|[0-9]{1,9}[.)])\\s+(.+)")
private val MARKDOWN_EMPHASIS = Regex("\\*\\*([^*\\n]+)\\*\\*|__([^_\\n]+)__|\\*([^*\\n]+)\\*|\\b_([^_\\n]+)_\\b")

private fun isMarkdownTableRule(value: String): Boolean {
    val cells = value.trim().removePrefix("|").removeSuffix("|").split('|', limit = 51)
    return cells.size <= 50 && cells.all { cell ->
        val rule = cell.trim().removePrefix(":").removeSuffix(":")
        rule.length >= 3 && rule.all { it == '-' }
    }
}
