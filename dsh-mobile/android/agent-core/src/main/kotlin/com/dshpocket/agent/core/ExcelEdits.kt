package com.dshpocket.agent.core

import java.util.TreeMap
import javax.xml.XMLConstants.XML_NS_URI
import org.w3c.dom.Document
import org.w3c.dom.Element

class DocEditExcelTool(workspace: Workspace) : OfficeEditTool(
    workspace,
    "xlsx",
    "doc_edit_excel",
    "Edit cells or worksheets in an existing local Excel workbook and deliver a new .xlsx file.",
    EXCEL_EDIT_OPERATIONS,
) {
    internal override fun edit(packageFile: EditableOfficePackage, operations: List<Map<*, *>>, input: OfficeInput): String {
        val editor = ExcelEditor(packageFile, input)
        operations.forEach(editor::apply)
        editor.save()
        return "Excel 工作簿 · ${operations.size} 项编辑"
    }
}

private val EXCEL_SHEET_SELECTOR = mapOf(
    "anyOf" to listOf(mapOf("type" to "string"), mapOf("type" to "integer", "minimum" to 1)),
    "description" to "Case-insensitive worksheet name or 1-based position in the workbook.",
)
private val EXCEL_ROW_SCHEMA = mapOf("type" to "array", "items" to EXCEL_CELL_SCHEMA)
private val EXCEL_ROWS_SCHEMA = mapOf("type" to "array", "items" to EXCEL_ROW_SCHEMA)
private val EXCEL_EDIT_OPERATIONS = listOf(
    editOperation("set_cell", mapOf(
        "sheet" to EXCEL_SHEET_SELECTOR,
        "cell" to officeStringSchema("A1-style cell coordinate, such as B3."),
        "value" to (EXCEL_CELL_SCHEMA + ("description" to "Text, number, boolean, or null to clear the cell. Strings beginning with = are formulas. Use {value: text} for literal text beginning with =.")),
    ), "sheet", "cell", "value"),
    editOperation("append_rows", mapOf("sheet" to EXCEL_SHEET_SELECTOR, "rows" to EXCEL_ROWS_SCHEMA), "sheet", "rows"),
    editOperation("replace_text", mapOf(
        "sheet" to EXCEL_SHEET_SELECTOR,
        "find" to officeStringSchema("Nonempty, case-sensitive literal text. Searches text cells in all worksheets when sheet is omitted."),
        "replacement" to officeStringSchema("Replacement text. An empty string deletes matched text."),
    ), "find", "replacement"),
    editOperation("add_sheet", mapOf(
        "name" to officeStringSchema("Unique worksheet name, up to 31 characters."),
        "headers" to EXCEL_ROW_SCHEMA,
        "rows" to EXCEL_ROWS_SCHEMA,
        "freezeHeader" to mapOf("type" to "boolean", "default" to true, "description" to "Freeze the first row."),
    ), "name"),
)

private const val STRICT_SHEET_NS = "http://purl.oclc.org/ooxml/spreadsheetml/main"
private const val STRICT_SHEET_REL_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships"
private const val EXCEL_LAST_ROW = 1_048_576
private const val EXCEL_LAST_COLUMN = 16_384

private class ExcelEditor(private val pkg: EditableOfficePackage, private val input: OfficeInput) {
    private val part = pkg.mainPart()
    private val workbook = pkg.xml(part).documentElement
    private val ns = workbook.namespaceURI
    private val directory = part.substringBeforeLast('/', "").let { if (it.isEmpty()) "" else "$it/" }
    private val relationships = pkg.relationships(part).toMutableList()
    private val sheets = workbook.children(ns, "sheets").singleOrNull()
        ?: throw IllegalArgumentException("Excel workbook needs a sheets element")
    private val worksheets = linkedMapOf<String, ExcelWorksheet>()
    private val styles by lazy { ExcelStyles(pkg, part, directory, ns, relationships.firstOrNull { it.kind == "styles" }) }
    private val sharedStrings by lazy { ExcelSharedStrings(pkg, ns, relationships.firstOrNull { it.kind == "sharedStrings" }) }
    private val date1904 = workbook.children(ns, "workbookPr").firstOrNull()?.getAttribute("date1904") in setOf("1", "true")
    private var workbookChanged = false
    private var recalculate = false
    private var invalidateCalcChain = false
    private var inputCells = 0

    init {
        require(workbook.localName == "workbook" && ns in setOf(SHEET_NS, STRICT_SHEET_NS)) { "invalid Excel workbook part" }
    }

    fun apply(operation: Map<*, *>) {
        when (val type = operation["type"]) {
            "set_cell" -> {
                val sheet = worksheet(selectSheet(operation["sheet"]))
                val address = excelAddress(input.text(operation["cell"], "cell", 16))
                require("value" in operation) { "set_cell requires value" }
                writeCell(sheet, address, operation["value"])
            }
            "append_rows" -> appendRows(worksheet(selectSheet(operation["sheet"])), rows(operation["rows"]))
            "replace_text" -> {
                val find = input.text(operation["find"], "find")
                val replacement = input.text(operation["replacement"], "replacement")
                require(find.isNotEmpty()) { "find must not be empty" }
                val targets = if ("sheet" in operation) listOf(worksheet(selectSheet(operation["sheet"]))) else {
                    sheets.children(ns, "sheet").filter { linkedWorksheet(it) != null }.map(::worksheet)
                }
                if (find != replacement) targets.forEach { replaceText(it, find, replacement) }
            }
            "add_sheet" -> addSheet(operation)
            else -> throw IllegalArgumentException("unsupported Excel edit operation: $type")
        }
    }

    fun save() {
        if (invalidateCalcChain) {
            for (relationship in relationships.filter { it.kind == "calcChain" }) {
                pkg.removeRelationship(part, relationship.id)
                pkg.removePart(relationship.part)
            }
        }
        if (recalculate) {
            val calc = workbook.children(ns, "calcPr").firstOrNull() ?: run {
                val next = workbook.children(ns, "*").firstOrNull { it.localName in afterCalcPr }
                workbook.insertBefore(workbook.newExcelElement("calcPr"), next) as Element
            }
            if (calc.getAttribute("fullCalcOnLoad") !in setOf("1", "true")) {
                calc.setAttribute("fullCalcOnLoad", "1")
                workbookChanged = true
            }
        }
        for (worksheet in worksheets.values) worksheet.save(pkg)
        if (workbookChanged) pkg.save(part, workbook.ownerDocument)
    }

    private fun selectSheet(selector: Any?): Element {
        val all = sheets.children(ns, "sheet")
        if (selector is Number) return all[officeIndex(selector, "sheet", all.size)]
        val name = input.text(selector, "sheet", 31)
        return requireNotNull(all.singleOrNull { name.equals(it.getAttribute("name"), ignoreCase = true) }) {
            "worksheet not found: $name"
        }
    }

    private fun sheetRelationshipId(sheet: Element): String = sheet.getAttributeNS(OFFICE_REL_NS, "id")
        .ifEmpty { sheet.getAttributeNS(STRICT_SHEET_REL_NS, "id") }

    private fun linkedWorksheet(sheet: Element): OfficePartRelationship? = relationships.firstOrNull {
        it.id == sheetRelationshipId(sheet) && it.kind == "worksheet"
    }

    private fun worksheet(sheet: Element): ExcelWorksheet = worksheets.getOrPut(sheetRelationshipId(sheet)) {
        val target = requireNotNull(linkedWorksheet(sheet)) { "sheet ${sheet.getAttribute("name")} is not a worksheet" }
        ExcelWorksheet(target.part, pkg.xml(target.part).documentElement, ns)
    }

    private fun rows(raw: Any?): List<List<*>> = input.list(raw, "rows", MAX_EXCEL_ROWS).map { input.list(it, "row", MAX_EXCEL_COLUMNS) }

    private fun appendRows(sheet: ExcelWorksheet, rows: List<List<*>>, firstIsHeader: Boolean = false) {
        var number = sheet.lastRow()
        require(number + rows.size <= EXCEL_LAST_ROW) { "rows exceed Excel's row limit" }
        for ((index, values) in rows.withIndex()) {
            sheet.ensureRow(++number)
            values.forEachIndexed { column, raw -> writeCell(sheet, ExcelAddress(number, column + 1), raw, firstIsHeader && index == 0) }
        }
    }

    private fun addSheet(operation: Map<*, *>) {
        val name = input.text(operation["name"], "name", 31)
        val current = sheets.children(ns, "sheet")
        require(name.isNotBlank() && name.first() != '\'' && name.last() != '\'' && name.none { it.isISOControl() || it in "[]:*?/\\" } &&
            !name.equals("History", ignoreCase = true) && current.none { it.getAttribute("name").equals(name, ignoreCase = true) }
        ) { "worksheet name must be valid and unique: $name" }
        val usedIds = current.mapNotNull { it.getAttribute("sheetId").toLongOrNull() }.toHashSet()
        val number = generateSequence(1L) { it + 1 }.first { it !in usedIds }
        val target = pkg.uniquePart("${directory}worksheets/sheet$number.xml")
        val freeze = officeBoolean(operation["freezeHeader"], "freezeHeader", true)
        val document = parseOfficeXml(buildString {
            append("""<worksheet xmlns="$ns"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0">""")
            if (freeze) append("""<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>""")
            append("</sheetView></sheetViews><sheetFormatPr defaultRowHeight=\"15\"/><sheetData/></worksheet>")
        })
        val newSheet = ExcelWorksheet(target, document.documentElement, ns)
        pkg.addPart(target, document, "$SHEET_CONTENT_TYPE.worksheet+xml")
        val id = pkg.addRelationship(part, "worksheet", target)
        relationships += OfficePartRelationship(id, "worksheet", target)
        worksheets[id] = newSheet
        sheets.addExcelElement("sheet").apply {
            setAttribute("name", name)
            setAttribute("sheetId", number.toString())
            setAttributeNS(if (ns == STRICT_SHEET_NS) STRICT_SHEET_REL_NS else OFFICE_REL_NS, "r:id", id)
        }
        workbookChanged = true
        val headers = operation["headers"]?.let { input.list(it, "headers", MAX_EXCEL_COLUMNS) }.orEmpty()
        val data = operation["rows"]?.let(::rows).orEmpty()
        appendRows(newSheet, if (headers.isEmpty()) data else listOf(headers) + data, firstIsHeader = headers.isNotEmpty())
    }

    private fun writeCell(sheet: ExcelWorksheet, address: ExcelAddress, raw: Any?, header: Boolean = false) {
        require(++inputCells <= 100_000) { "Excel edit exceeds 100,000 input cells" }
        val ref = address.toString()
        val format = (raw as? Map<*, *>)?.get("format")?.let { name ->
            ExcelFormat.entries.firstOrNull { it.key == name } ?: throw IllegalArgumentException("unsupported cell format at $ref")
        }
        val (value, formulaText) = if (raw is Map<*, *>) {
            val hasFormula = "formula" in raw
            require(hasFormula != ("value" in raw)) { "provide either a value or a formula at $ref" }
            raw["value"] to if (hasFormula) input.text(raw["formula"], "formula at $ref", 8192) else null
        } else {
            val formula = (raw as? String)?.takeIf { !header && it.startsWith('=') }
            raw to formula?.let { input.text(it, "formula at $ref", 8192) }
        }
        val formula = formulaText?.let {
            val names = sheets.children(ns, "sheet").mapTo(hashSetOf()) { sheet -> sheet.getAttribute("name").lowercase() }
            localFormula(it, names)
        }
        val existing = sheet.cell(address)
        if (existing == null && value == null && formula == null && format == null && !header) return
        sheet.requireWritable(address)
        val cell = existing ?: sheet.addCell(address)
        if (cell.children(ns, "f").isNotEmpty() || formula != null) invalidateCalcChain = true
        if (cell.getAttribute("t") == "s") sharedStrings.removeReference()
        if (header || format != null) {
            val style = if (header) styles.headerStyle() else sheet.cellStyle(address, cell)
            cell.setAttribute("s", (format?.let { styles.numberStyle(style, it) } ?: style).toString())
        } else if (existing == null) {
            val inherited = sheet.cellStyle(address, cell)
            if (inherited > 0) cell.setAttribute("s", inherited.toString())
        }
        sheet.clearValue(cell)
        when {
            formula != null -> sheet.addValue(cell, "f").textContent = formula
            value == null -> Unit
            format == ExcelFormat.DATE && value is String -> sheet.addValue(cell, "v").textContent = dateSerial(input.text(value, "date at $ref", 10), date1904)
            value is Number -> sheet.addValue(cell, "v").textContent = numericValue(value, ref)
            format != null -> throw IllegalArgumentException("formatted cell $ref needs a number or ISO date")
            value is Boolean -> {
                cell.setAttribute("t", "b")
                sheet.addValue(cell, "v").textContent = if (value) "1" else "0"
            }
            value is String -> {
                cell.setAttribute("t", "inlineStr")
                val text = input.text(value, "cell $ref")
                sheet.addValue(cell, "is").addExcelElement("t").setInlineText(text)
            }
            else -> throw IllegalArgumentException("cell $ref must be a scalar")
        }
        recalculate = true
    }

    private fun replaceText(sheet: ExcelWorksheet, find: String, replacement: String) {
        val sharedMatches = mutableMapOf<Int, Element?>()
        for (cell in sheet.allCells()) {
            if (cell.children(ns, "f").isNotEmpty()) continue
            val changed = when (cell.getAttribute("t")) {
                "s" -> {
                    val index = cell.children(ns, "v").firstOrNull()?.textContent?.trim()?.toIntOrNull()
                        ?: throw IllegalArgumentException("invalid Excel shared string index")
                    val cached = index in sharedMatches
                    if (!cached) {
                        val inline = sharedStrings.copyInline(index)
                        sharedMatches[index] = inline.takeIf { replaceExcelText(it.richTextNodes(), find, replacement, input) }
                    }
                    val inline = sharedMatches[index] ?: continue
                    if (cached) input.reserveEditedText(inline.richTextNodes().sumOf { it.textContent.length.toLong() })
                    sheet.clearValue(cell)
                    cell.setAttribute("t", "inlineStr")
                    val value = sheet.addValue(cell, "is")
                    var child = inline.firstChild
                    while (child != null) {
                        value.appendChild(value.ownerDocument.importNode(child, true))
                        child = child.nextSibling
                    }
                    sharedStrings.removeReference()
                    true
                }
                "inlineStr" -> cell.children(ns, "is").firstOrNull()?.let { replaceExcelText(it.richTextNodes(), find, replacement, input) } == true
                "str" -> replaceExcelText(cell.children(ns, "v"), find, replacement, input)
                else -> false
            }
            if (changed) {
                sheet.dirty = true
                recalculate = true
            }
        }
    }
}

private val afterCalcPr = setOf("oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst")

private class ExcelWorksheet(val part: String, private val root: Element, private val ns: String) {
    private val data = root.children(ns, "sheetData").singleOrNull() ?: throw IllegalArgumentException("worksheet needs sheetData")
    private val rows = TreeMap<Int, ExcelRow>()
    private val dimension = root.children(ns, "dimension").firstOrNull()
    private var bounds = dimension?.getAttribute("ref")?.takeUnless { it == "A1" }?.let(::excelRange)
    private var expanded = bounds == null
    private val merged by lazy { root.elements(ns, "mergeCell").map { excelRange(it.getAttribute("ref")) } }
    private val groupedFormulas by lazy {
        allCells().flatMap { it.children(ns, "f").asSequence() }
            .filter { it.getAttribute("t") in groupedFormulaTypes && it.hasAttribute("ref") }
            .map { excelRange(it.getAttribute("ref")) }.toList()
    }
    var dirty = false

    init {
        require(root.localName == "worksheet" && root.namespaceURI == ns) { "invalid Excel worksheet part" }
        var nextRow = 1
        for (element in data.children(ns, "row")) {
            val number = if (element.hasAttribute("r")) element.getAttribute("r").toIntOrNull() else nextRow
            require(number != null && number in nextRow..EXCEL_LAST_ROW) { "invalid Excel row position" }
            nextRow = number + 1
            val row = ExcelRow(element)
            rows[number] = row
            var nextColumn = 1
            for (cell in element.children(ns, "c")) {
                val address = if (cell.hasAttribute("r")) excelAddress(cell.getAttribute("r")) else ExcelAddress(number, nextColumn)
                require(address.row == number && address.column in nextColumn..EXCEL_LAST_COLUMN) { "invalid Excel cell position" }
                nextColumn = address.column + 1
                row.cells[address.column] = cell
                expand(address)
            }
        }
    }

    fun save(pkg: EditableOfficePackage) {
        if (!dirty) return
        if (expanded && bounds != null) {
            val node = dimension ?: run {
                val next = root.children(ns, "*").firstOrNull { it.localName != "sheetPr" }
                root.insertBefore(root.newExcelElement("dimension"), next) as Element
            }
            node.setAttribute("ref", bounds.toString())
        }
        pkg.save(part, root.ownerDocument)
    }

    fun lastRow(): Int = rows.lastEntry()?.key ?: 0

    fun allCells(): Sequence<Element> = rows.values.asSequence().flatMap { it.cells.values.asSequence() }

    fun cell(address: ExcelAddress): Element? = rows[address.row]?.cells?.get(address.column)

    fun requireWritable(address: ExcelAddress) {
        require(merged.none { address in it && address != it.first }) { "cell $address is inside a merged range; edit the top-left cell" }
        val formula = cell(address)?.children(ns, "f")?.firstOrNull()
        require(formula?.getAttribute("t") !in groupedFormulaTypes && groupedFormulas.none { address in it }) {
            "cell $address is part of a shared, array or data-table formula"
        }
    }

    fun ensureRow(number: Int) {
        if (number in rows) return
        val element = data.newExcelElement("row").apply { setAttribute("r", number.toString()) }
        data.insertBefore(element, rows.higherEntry(number)?.value?.element)
        rows[number] = ExcelRow(element)
        dirty = true
    }

    fun addCell(address: ExcelAddress): Element {
        ensureRow(address.row)
        val row = rows.getValue(address.row)
        val cell = row.element.newExcelElement("c").apply { setAttribute("r", address.toString()) }
        val next = row.cells.higherEntry(address.column)?.value ?: row.element.children(ns, "extLst").firstOrNull()
        row.element.insertBefore(cell, next)
        row.cells[address.column] = cell
        row.element.removeAttribute("spans")
        expand(address)
        return cell
    }

    fun cellStyle(address: ExcelAddress, cell: Element): Int {
        val row = rows.getValue(address.row).element
        val columnStyle = root.children(ns, "cols").flatMap { it.children(ns, "col") }.lastOrNull {
            val first = it.getAttribute("min").toIntOrNull() ?: 0
            val last = it.getAttribute("max").toIntOrNull() ?: 0
            address.column in first..last
        }?.getAttribute("style")?.toIntOrNull()
        return cell.getAttribute("s").toIntOrNull()
            ?: row.getAttribute("s").toIntOrNull()?.takeIf { row.getAttribute("customFormat") in setOf("1", "true") }
            ?: columnStyle ?: 0
    }

    fun clearValue(cell: Element) {
        cell.removeAttribute("t")
        cell.removeAttribute("vm")
        cell.children(ns, "*").filter { it.localName in cellValueElements }.forEach(cell::removeChild)
        dirty = true
    }

    fun addValue(cell: Element, name: String): Element = cell.insertBefore(
        cell.newExcelElement(name), cell.children(ns, "extLst").firstOrNull(),
    ) as Element

    private fun expand(address: ExcelAddress) {
        val current = bounds
        if (current == null || address !in current) {
            bounds = current?.expand(address) ?: ExcelRange(address, address)
            expanded = true
        }
    }
}

private class ExcelRow(val element: Element, val cells: TreeMap<Int, Element> = TreeMap())
private val groupedFormulaTypes = setOf("shared", "array", "dataTable")
private val cellValueElements = setOf("f", "v", "is")

private class ExcelSharedStrings(private val pkg: EditableOfficePackage, private val ns: String, relationship: OfficePartRelationship?) {
    private val part = requireNotNull(relationship) { "workbook has no shared string table" }.part
    private val root = pkg.xml(part).documentElement
    private val entries = root.children(ns, "si")

    fun copyInline(index: Int): Element {
        val entry = requireNotNull(entries.getOrNull(index)) { "invalid Excel shared string index" }
        val inline = entry.newExcelElement("is")
        var child = entry.firstChild
        while (child != null) {
            inline.appendChild(child.cloneNode(true))
            child = child.nextSibling
        }
        return inline
    }

    fun removeReference() {
        val count = root.getAttribute("count").toLongOrNull() ?: return
        if (count > entries.size) root.setAttribute("count", (count - 1).toString()) else {
            // Unreferenced entries remain so existing shared-string indexes stay stable.
            root.removeAttribute("count")
            root.removeAttribute("uniqueCount")
        }
        pkg.save(part, root.ownerDocument)
    }
}

private class ExcelStyles(
    private val pkg: EditableOfficePackage,
    private val workbookPart: String,
    directory: String,
    private val ns: String,
    relationship: OfficePartRelationship?,
) {
    private val template = parseOfficeXml(EXCEL_STYLES.replace(SHEET_NS, ns)).documentElement
    private val part = relationship?.part ?: pkg.uniquePart("${directory}styles.xml")
    private val root = if (relationship != null) pkg.xml(part).documentElement else {
        val styles = template.cloneNode(true) as Element
        template.ownerDocument.replaceChild(styles, template)
        pkg.addPart(part, styles.ownerDocument, "$SHEET_CONTENT_TYPE.styles+xml")
        pkg.addRelationship(workbookPart, "styles", part)
        styles
    }
    private val numberStyles = mutableMapOf<Pair<Int, ExcelFormat>, Int>()
    private val header by lazy {
        val candidate = root.ownerDocument.importNode(templateCellFormats()[1], true) as Element
        for ((attribute, section, item) in listOf(Triple("fontId", "fonts", "font"), Triple("fillId", "fills", "fill"), Triple("borderId", "borders", "border"))) {
            val selection = candidate.getAttribute(attribute).toInt()
            val original = template.children(ns, section).single().children(ns, item)[selection]
            val styles = styleSection(section, copyTemplate = true)
            candidate.setAttribute(attribute, addOrFind(styles, item, root.ownerDocument.importNode(original, true) as Element).toString())
        }
        val xfs = styleSection("cellXfs", copyTemplate = false)
        ensureDefaultXf(xfs)
        val defaultXf = xfs.children(ns, "xf").first()
        if (defaultXf.hasAttribute("xfId")) candidate.setAttribute("xfId", defaultXf.getAttribute("xfId")) else candidate.removeAttribute("xfId")
        addOrFind(xfs, "xf", candidate)
    }

    fun headerStyle(): Int = header

    fun numberStyle(base: Int, format: ExcelFormat): Int = numberStyles.getOrPut(base to format) {
        val xfs = styleSection("cellXfs", copyTemplate = false)
        ensureDefaultXf(xfs)
        val original = requireNotNull(xfs.children(ns, "xf").getOrNull(base)) { "invalid Excel cell style" }
        val numFmtId = if (format.numFmtId < 164) format.numFmtId.toString() else customNumberFormat(format)
        if (original.getAttribute("numFmtId") == numFmtId && original.getAttribute("applyNumberFormat") != "0") {
            base
        } else {
            val candidate = original.cloneNode(true) as Element
            candidate.setAttribute("numFmtId", numFmtId)
            candidate.setAttribute("applyNumberFormat", "1")
            addOrFind(xfs, "xf", candidate)
        }
    }

    private fun templateCellFormats() = template.children(ns, "cellXfs").single().children(ns, "xf")

    private fun ensureDefaultXf(xfs: Element) {
        if (xfs.children(ns, "xf").isNotEmpty()) return
        val xf = root.ownerDocument.importNode(templateCellFormats().first(), true) as Element
        if (root.children(ns, "cellStyleXfs").isEmpty()) xf.removeAttribute("xfId")
        addOrFind(xfs, "xf", xf)
    }

    private fun customNumberFormat(format: ExcelFormat): String {
        val section = styleSection("numFmts", copyTemplate = false)
        val code = template.children(ns, "numFmts").single().children(ns, "numFmt").first {
            it.getAttribute("numFmtId") == format.numFmtId.toString()
        }.getAttribute("formatCode")
        val all = section.children(ns, "numFmt")
        all.firstOrNull { it.getAttribute("formatCode") == code }?.let { return it.getAttribute("numFmtId") }
        val used = all.mapTo(hashSetOf()) { it.getAttribute("numFmtId").toLongOrNull() }
        val id = generateSequence(164L) { it + 1 }.first { it !in used }.toString()
        val newFormat = section.newExcelElement("numFmt").apply {
            setAttribute("numFmtId", id)
            setAttribute("formatCode", code)
        }
        addOrFind(section, "numFmt", newFormat)
        return id
    }

    private fun styleSection(name: String, copyTemplate: Boolean): Element {
        root.children(ns, name).firstOrNull()?.let { return it }
        val element = if (copyTemplate) root.ownerDocument.importNode(template.children(ns, name).single(), true) as Element
        else root.newExcelElement(name)
        val next = root.children(ns, "*").firstOrNull { styleSectionOrder.indexOf(it.localName) > styleSectionOrder.indexOf(name) }
        root.insertBefore(element, next)
        pkg.save(part, root.ownerDocument)
        return element
    }

    private fun addOrFind(section: Element, name: String, candidate: Element): Int {
        val all = section.children(ns, name)
        val current = all.indexOfFirst { it.isEqualNode(candidate) }
        if (current >= 0) return current
        section.appendChild(candidate)
        section.setAttribute("count", (all.size + 1).toString())
        pkg.save(part, root.ownerDocument)
        return all.size
    }
}

private val styleSectionOrder = listOf("numFmts", "fonts", "fills", "borders", "cellStyleXfs", "cellXfs", "cellStyles", "dxfs", "tableStyles", "colors", "extLst")

private data class ExcelAddress(val row: Int, val column: Int) {
    override fun toString(): String = "${columnName(column - 1)}$row"
}

private data class ExcelRange(val first: ExcelAddress, val last: ExcelAddress) {
    operator fun contains(address: ExcelAddress): Boolean = address.row in first.row..last.row && address.column in first.column..last.column

    fun expand(address: ExcelAddress) = ExcelRange(
        ExcelAddress(minOf(first.row, address.row), minOf(first.column, address.column)),
        ExcelAddress(maxOf(last.row, address.row), maxOf(last.column, address.column)),
    )

    override fun toString(): String = if (first == last) first.toString() else "$first:$last"
}

private val excelReference = Regex("\\$?([A-Za-z]{1,3})\\$?([1-9][0-9]{0,6})")

private fun excelAddress(raw: String): ExcelAddress {
    val match = requireNotNull(excelReference.matchEntire(raw)) { "invalid Excel cell reference: $raw" }
    val column = match.groupValues[1].uppercase().fold(0) { result, char -> result * 26 + (char - 'A' + 1) }
    val row = match.groupValues[2].toInt()
    require(row <= EXCEL_LAST_ROW && column <= EXCEL_LAST_COLUMN) { "Excel cell reference is out of bounds: $raw" }
    return ExcelAddress(row, column)
}

private fun excelRange(raw: String): ExcelRange {
    val first = excelAddress(raw.substringBefore(':'))
    return ExcelRange(first, first).expand(excelAddress(raw.substringAfter(':')))
}

private fun Element.newExcelElement(name: String): Element = ownerDocument.createElementNS(namespaceURI, prefix?.let { "$it:$name" } ?: name)
private fun Element.addExcelElement(name: String): Element = newExcelElement(name).also(::appendChild)

private fun Element.setInlineText(value: String) {
    textContent = excelXmlText(value)
    setAttributeNS(XML_NS_URI, "xml:space", "preserve")
}

private fun excelXmlText(text: String): String = buildString {
    for (char in excelEncodeText(text)) {
        if (char == '\r' || char < ' ' && char != '\n' && char != '\t' || char == '￾' || char == '￿') {
            append("_x").append(char.code.toString(16).padStart(4, '0')).append('_')
        } else {
            append(char)
        }
    }
}

private fun Element.richTextNodes(): List<Element> = children(namespaceURI, "*").flatMap {
    when (it.localName) {
        "t" -> listOf(it)
        "r" -> it.children(namespaceURI, "t")
        else -> emptyList()
    }
}

private val excelEncodedChar = Regex("_[xX]([0-9a-fA-F]{4})_")

private fun replaceExcelText(nodes: List<Element>, find: String, replacement: String, input: OfficeInput): Boolean {
    val stored = nodes.map { it.textContent }
    val originals = stored.map { encoded ->
        excelEncodedChar.replace(encoded) { match -> match.groupValues[1].toInt(16).toChar().toString() }
    }
    if (!originals.joinToString("").contains(find)) return false
    for ((node, text) in nodes.zip(originals)) node.textContent = text
    if (!replaceOfficeText(nodes, find, replacement, input, maxLength = 32_767)) return false
    for ((index, node) in nodes.withIndex()) {
        val text = node.textContent
        node.textContent = if (text == originals[index]) stored[index] else excelXmlText(text)
    }
    return true
}
