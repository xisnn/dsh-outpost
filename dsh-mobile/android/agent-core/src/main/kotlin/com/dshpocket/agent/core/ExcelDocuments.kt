package com.dshpocket.agent.core

import java.time.LocalDate
import java.time.format.DateTimeParseException

class DocCreateExcelTool(private val workspace: Workspace) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "doc_create_excel",
        description = "Create a local Excel (.xlsx) deliverable with typed data, formatting and local formulas.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to officeStringSchema("New workspace-relative output path. A bare name gets .xlsx."),
                "sheets" to mapOf(
                    "type" to "array",
                    "items" to mapOf(
                        "type" to "object",
                        "properties" to mapOf(
                            "name" to officeStringSchema("Worksheet name. Duplicate and invalid names are adjusted."),
                            "headers" to mapOf("type" to "array", "items" to EXCEL_CELL_SCHEMA),
                            "rows" to mapOf("type" to "array", "items" to mapOf("type" to "array", "items" to EXCEL_CELL_SCHEMA)),
                            "freezeHeader" to mapOf("type" to "boolean", "default" to true),
                            "autoFilter" to mapOf("type" to "boolean", "default" to false),
                            "columnWidths" to mapOf("type" to "array", "items" to mapOf("type" to "number"), "description" to "Override automatic widths in character units, from column A."),
                        ),
                        "required" to listOf("rows"),
                    ),
                ),
            ),
            "required" to listOf("path", "sheets"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val input = OfficeInput()
        val path = call.arguments["path"] as? String ?: throw IllegalArgumentException("path must be text")
        val sheets = input.list(call.arguments["sheets"], "sheets", 16).map { officeObject(it, "sheet") }
        require(sheets.isNotEmpty()) { "workbook needs at least one sheet" }
        val workbook = ExcelWorkbook(input, sheets)
        val dataRows = sheets.sumOf { (it["rows"] as? List<*>)?.size?.toLong() ?: 0L }
        val summary = "Excel 工作簿 · ${sheets.size} 张工作表 · $dataRows 行数据"
        return OfficeFiles.create(workspace, path, "xlsx", summary, write = workbook::write)
    }
}

internal enum class ExcelFormat(val key: String, val numFmtId: Int) {
    CURRENCY("currency", 164),
    PERCENT("percent", 10),
    INTEGER("integer", 1),
    DECIMAL("decimal", 2),
    DATE("date", 165),
}

private val EXCEL_SCALAR_SCHEMA = listOf("string", "number", "boolean", "null").map { mapOf("type" to it) }
internal val EXCEL_CELL_SCHEMA = mapOf("anyOf" to EXCEL_SCALAR_SCHEMA + mapOf(
    "type" to "object",
    "properties" to mapOf(
        "value" to mapOf("anyOf" to EXCEL_SCALAR_SCHEMA),
        "formula" to officeStringSchema("Excel formula, optionally starting with =. Use local sheet references and standard calculation functions."),
        "format" to mapOf("type" to "string", "enum" to ExcelFormat.entries.map { it.key }, "description" to "For dates, provide an ISO yyyy-MM-dd value or an Excel date serial."),
    ),
))

internal const val SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
internal const val SHEET_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml"
internal const val MAX_EXCEL_COLUMNS = 256
internal const val MAX_EXCEL_ROWS = 10_000

private class ExcelWorkbook(private val input: OfficeInput, private val sheets: List<Map<*, *>>) {
    private val strings = linkedMapOf<String, Int>()
    private var stringCount = 0
    private var cellCount = 0
    private val names = sheetNames()
    private val nameKeys = names.mapTo(hashSetOf()) { it.lowercase() }

    fun write(pkg: OfficePackage) {
        val overrides = linkedMapOf(
            "xl/workbook.xml" to "$SHEET_CONTENT_TYPE.sheet.main+xml",
            "xl/styles.xml" to "$SHEET_CONTENT_TYPE.styles+xml",
            "xl/sharedStrings.xml" to "$SHEET_CONTENT_TYPE.sharedStrings+xml",
        )
        val relationships = mutableListOf(
            officeRelationship("styles", "styles", "styles.xml"),
            officeRelationship("strings", "sharedStrings", "sharedStrings.xml"),
        )
        sheets.forEachIndexed { index, sheet ->
            val target = "worksheets/sheet${index + 1}.xml"
            val part = "xl/$target"
            overrides[part] = "$SHEET_CONTENT_TYPE.worksheet+xml"
            relationships += officeRelationship("sheet${index + 1}", "worksheet", target)
            pkg.xml(part, worksheet(sheet))
        }
        pkg.types(overrides)
        pkg.relationships("_rels/.rels", listOf(officeRelationship("officeDocument", "officeDocument", "xl/workbook.xml")))
        pkg.relationships("xl/_rels/workbook.xml.rels", relationships)
        pkg.xml("xl/workbook.xml", buildString {
            append("""<workbook xmlns="$SHEET_NS" xmlns:r="$OFFICE_REL_NS"><bookViews><workbookView activeTab="0"/></bookViews><sheets>""")
            names.forEachIndexed { index, name ->
                val id = index + 1
                append("""<sheet name="${officeEscape(name)}" sheetId="$id" r:id="sheet$id"/>""")
            }
            append("""</sheets><calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>""")
        })
        pkg.xml("xl/styles.xml", EXCEL_STYLES)
        pkg.xml("xl/sharedStrings.xml", buildString {
            append("""<sst xmlns="$SHEET_NS" count="$stringCount" uniqueCount="${strings.size}">""")
            for (text in strings.keys) append("<si><t xml:space=\"preserve\">${excelEscape(text)}</t></si>")
            append("</sst>")
        })
    }

    private fun sheetNames(): List<String> {
        val used = hashSetOf("history")
        return sheets.mapIndexed { index, sheet ->
            val fallback = "Sheet${index + 1}"
            val source = input.optionalText(sheet["name"], "sheet name", 512) ?: fallback
            val base = source.map { if (it in "[]:*?/\\" || it < ' ') '_' else it }.joinToString("")
                .trim { it.isWhitespace() || it == '\'' }.ifEmpty { fallback }
            var candidate = sheetNamePrefix(base, 31).trimEnd('\'')
            var count = 2
            while (!used.add(candidate.lowercase())) {
                val suffix = " ($count)"
                candidate = sheetNamePrefix(base, 31 - suffix.length) + suffix
                count++
            }
            candidate
        }
    }

    private fun worksheet(sheet: Map<*, *>): String {
        val headers = sheet["headers"]?.let { input.list(it, "headers", MAX_EXCEL_COLUMNS) }?.takeIf { it.isNotEmpty() }
        val rows = input.list(sheet["rows"], "rows", MAX_EXCEL_ROWS).map { input.list(it, "row", MAX_EXCEL_COLUMNS) }
        val freeze = officeBoolean(sheet["freezeHeader"] ?: sheet["freeze"], "freezeHeader", true)
        val filter = officeBoolean(sheet["autoFilter"], "autoFilter")
        val widths = (sheet["columnWidths"] ?: sheet["widths"])?.let { input.list(it, "columnWidths", MAX_EXCEL_COLUMNS) }.orEmpty()
        val rowCount = rows.size + if (headers != null) 1 else 0
        val columnCount = maxOf(headers?.size ?: 0, rows.maxOfOrNull { it.size } ?: 0)
        cellCount += rows.sumOf { it.size } + (headers?.size ?: 0)
        require(cellCount <= 100_000) { "workbook exceeds 100,000 cells" }
        val columnWidths = DoubleArray(maxOf(columnCount, widths.size)) { 8.0 }
        fun measure(row: List<*>) {
            row.forEachIndexed { column, value ->
                if (widths.getOrNull(column) == null) {
                    val display = displayWidth(value)
                    columnWidths[column] = maxOf(columnWidths[column], (display + 2).coerceAtMost(48).toDouble())
                }
            }
        }
        headers?.let(::measure)
        rows.forEach(::measure)
        widths.forEachIndexed { column, value ->
            if (value != null) {
                val width = officeNumber(value, "column width")
                require(width > 0 && width <= 255) { "column width must be greater than 0 and at most 255" }
                columnWidths[column] = width
            }
        }
        val range = if (rowCount > 0 && columnCount > 0) "A1:${columnName(columnCount - 1)}$rowCount" else "A1"
        return buildString {
            append("""<worksheet xmlns="$SHEET_NS"><dimension ref="$range"/><sheetViews><sheetView workbookViewId="0">""")
            if (freeze) {
                append("""<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>""")
            }
            append("""</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>""")
            if (columnWidths.isNotEmpty()) {
                append("<cols>")
                columnWidths.forEachIndexed { index, width ->
                    val column = index + 1
                    append("""<col min="$column" max="$column" width="$width" customWidth="1"/>""")
                }
                append("</cols>")
            }
            append("<sheetData>")
            var nextRow = 1
            if (headers != null) sheetRow(headers, nextRow++, header = true)
            rows.forEach { sheetRow(it, nextRow++, header = false) }
            append("</sheetData>")
            if (filter && rowCount > 0 && columnCount > 0) append("<autoFilter ref=\"$range\"/>")
            append("</worksheet>")
        }
    }

    private fun StringBuilder.sheetRow(values: List<*>, row: Int, header: Boolean) {
        append("<row r=\"$row\">")
        values.forEachIndexed { column, value -> cell("${columnName(column)}$row", value, header) }
        append("</row>")
    }

    private fun StringBuilder.cell(ref: String, raw: Any?, header: Boolean) {
        val format: ExcelFormat?
        val explicitFormula: String?
        val value: Any?
        if (raw is Map<*, *>) {
            val formatName = raw["format"]
            format = formatName?.let { name ->
                ExcelFormat.entries.firstOrNull { it.key == name } ?: throw IllegalArgumentException("unsupported cell format at $ref")
            }
            val hasFormula = "formula" in raw
            require(hasFormula != ("value" in raw)) { "provide either a value or a formula at $ref" }
            explicitFormula = if (hasFormula) input.text(raw["formula"], "formula at $ref", 8192) else null
            value = raw["value"]
        } else {
            format = null
            explicitFormula = null
            value = raw
        }
        val formulaText = explicitFormula ?: (value as? String)?.takeIf { !header && it.startsWith('=') }
            ?.let { input.text(it, "formula at $ref", 8192) }
        val formula = formulaText?.let { localFormula(it, nameKeys) }
        val style = when {
            format == null -> if (header) 1 else 0
            header -> 2 + ExcelFormat.entries.size + format.ordinal
            else -> 2 + format.ordinal
        }
        val styleAttr = if (style == 0) "" else " s=\"$style\""
        when {
            formula != null -> append("<c r=\"$ref\"$styleAttr><f>${officeEscape(formula)}</f></c>")
            value == null -> if (style != 0) append("<c r=\"$ref\"$styleAttr/>") else Unit
            format == ExcelFormat.DATE && value is String -> numericCell(ref, styleAttr, dateSerial(input.text(value, "date at $ref", 10)))
            value is Number -> numericCell(ref, styleAttr, numericValue(value, ref))
            format != null -> throw IllegalArgumentException("formatted cell $ref needs a number or ISO date")
            value is Boolean -> append("<c r=\"$ref\"$styleAttr t=\"b\"><v>${if (value) 1 else 0}</v></c>")
            value is String -> {
                val text = input.text(value, "cell $ref")
                val index = strings.getOrPut(text) { strings.size }
                stringCount++
                append("<c r=\"$ref\"$styleAttr t=\"s\"><v>$index</v></c>")
            }
            else -> throw IllegalArgumentException("cell $ref must be a scalar")
        }
    }

    private fun StringBuilder.numericCell(ref: String, style: String, value: String) {
        append("<c r=\"$ref\"$style><v>$value</v></c>")
    }
}

private fun displayWidth(raw: Any?): Int {
    val value = if (raw is Map<*, *>) raw["value"] else raw
    if (raw is Map<*, *> && raw["format"] == "date") return 10
    return when (value) {
        is String -> displayTextWidth(value)
        is Number, is Boolean -> value.toString().length
        else -> 0
    }
}

private fun displayTextWidth(value: String): Int {
    var longest = 0
    var line = 0
    var offset = 0
    while (offset < minOf(value.length, 512) && line < 46) {
        val cp = value.codePointAt(offset)
        when {
            cp == '\n'.code || cp == '\r'.code -> {
                longest = maxOf(longest, line)
                line = 0
            }
            cp == '\t'.code -> line += 4
            cp in 0x1100..0x115F || cp in 0x2E80..0xA4CF || cp in 0xAC00..0xD7A3 ||
                cp in 0xF900..0xFAFF || cp in 0xFE10..0xFE6F || cp in 0xFF01..0xFF60 ||
                cp in 0xFFE0..0xFFE6 || cp in 0x1F300..0x1FAFF || cp in 0x20000..0x3FFFD -> line += 2
            cp >= 0x20 && Character.getType(cp) != Character.NON_SPACING_MARK.toInt() -> line++
        }
        offset += Character.charCount(cp)
    }
    return maxOf(longest, line)
}

internal fun numericValue(value: Number, ref: String): String = when (value) {
    is Byte, is Short, is Int, is Long -> value.toString()
    else -> officeNumber(value, "cell $ref").toString()
}

private val excelEpoch = LocalDate.of(1899, 12, 31)
private val excelLeapBug = LocalDate.of(1900, 3, 1)

internal fun dateSerial(value: String, date1904: Boolean = false): String {
    val date = try {
        LocalDate.parse(value)
    } catch (_: DateTimeParseException) {
        throw IllegalArgumentException("date must use yyyy-MM-dd")
    }
    val epoch = if (date1904) LocalDate.of(1904, 1, 1) else excelEpoch
    require(date >= epoch) { "date precedes Excel's date range" }
    return (date.toEpochDay() - epoch.toEpochDay() + if (!date1904 && date >= excelLeapBug) 1 else 0).toString()
}

private fun sheetNamePrefix(name: String, limit: Int): String {
    if (name.length <= limit) return name
    return name.substring(0, if (Character.isHighSurrogate(name[limit - 1])) limit - 1 else limit)
}

internal fun columnName(zeroBased: Int): String {
    var index = zeroBased + 1
    return buildString {
        while (index > 0) {
            index--
            append('A' + index % 26)
            index /= 26
        }
    }.reversed()
}

private val excelEscapeToken = Regex("_(?=[xX][0-9a-fA-F]{4}_)")
internal fun excelEncodeText(value: String): String = excelEscapeToken.replace(value, "_x005F_")
private fun excelEscape(value: String): String = officeEscape(excelEncodeText(value))

// A workbook without external links or UDFs can still request external data through certain Excel
// functions. Only built-in local calculation functions and references to this workbook are emitted.
private val localExcelFunctions = """
    ABS ACOS ACOSH ACOT ACOTH AGGREGATE AND ARABIC ASIN ASINH ATAN ATAN2 ATANH AVEDEV AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS
    BASE BIN2DEC BIN2HEX BIN2OCT CEILING CEILING.MATH CEILING.PRECISE CHAR CHOOSE CHOOSECOLS CHOOSEROWS CLEAN CODE COLUMN COLUMNS
    COMBIN COMBINA CONCAT CONCATENATE CORREL COS COSH COT COTH COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS COVARIANCE.P COVARIANCE.S
    DATE DATEDIF DATEVALUE DAY DAYS DAYS360 DEC2BIN DEC2HEX DEC2OCT DECIMAL DEGREES DROP EDATE EOMONTH ERROR.TYPE EVEN EXACT EXP
    FACT FACTDOUBLE FALSE FILTER FIND FIXED FLOOR FLOOR.MATH FLOOR.PRECISE FORECAST FORECAST.LINEAR FORMULATEXT FREQUENCY GCD GEOMEAN
    HARMEAN HOUR HSTACK IF IFERROR IFNA IFS INDEX INT ISBLANK ISERR ISERROR ISEVEN ISFORMULA ISLOGICAL ISNA ISNONTEXT ISNUMBER
    ISODD ISOWEEKNUM ISREF ISTEXT LAMBDA LARGE LCM LEFT LEN LET LN LOG LOG10 LOOKUP LOWER MATCH MAX MAXA MAXIFS MEDIAN MID MIN MINA
    MINIFS MINUTE MOD MODE MODE.SNGL MONTH MROUND N NA NETWORKDAYS NETWORKDAYS.INTL NOT NOW NUMBERVALUE ODD OFFSET OR PERCENTILE
    PERCENTILE.EXC PERCENTILE.INC PI POWER PRODUCT PROPER QUARTILE QUARTILE.EXC QUARTILE.INC QUOTIENT RADIANS RAND RANDARRAY
    RANDBETWEEN RANK RANK.AVG RANK.EQ REPLACE REPT RIGHT ROMAN ROUND ROUNDDOWN ROUNDUP ROW ROWS SEARCH SECOND SEQUENCE SIGN SIN
    SINH SMALL SORT SORTBY SQRT SQRTPI STANDARDIZE STDEV STDEV.P STDEV.S STDEVA STDEVP SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS
    SUMPRODUCT SUMSQ SWITCH T TAKE TAN TANH TEXT TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TIME TIMEVALUE TOCOL TODAY TOROW TRANSPOSE
    TRIM TRUNC TYPE UNICHAR UNICODE UNIQUE UPPER VALUE VAR VAR.P VAR.S VARA VARP VLOOKUP HLOOKUP VSTACK WEEKDAY WEEKNUM WORKDAY
    WORKDAY.INTL XLOOKUP XMATCH XOR YEAR YEARFRAC
""".trim().split(Regex("\\s+")).toHashSet()

internal fun localFormula(raw: String, sheetNames: Set<String>): String {
    val formula = raw.replace("\r\n", "\n").replace('\r', '\n').trim().removePrefix("=").trim()
    require(formula.isNotEmpty() && !formula.startsWith('=')) { "empty or invalid Excel formula" }
    var offset = 0
    while (offset < formula.length) {
        val char = formula[offset]
        when {
            char == '"' -> offset = formulaStringEnd(formula, offset, char) + 1
            char == '\'' -> {
                val end = formulaStringEnd(formula, offset, char)
                val sheet = formula.substring(offset + 1, end).replace("''", "'").lowercase()
                require(formula.getOrNull(end + 1) == '!' && sheet in sheetNames) { "formula must use a local sheet reference" }
                offset = end + 2
            }
            char.isLetterOrDigit() || char == '_' || char == '.' -> {
                val start = offset++
                while (offset < formula.length && (formula[offset].isLetterOrDigit() || formula[offset] in "_.")) offset++
                val token = formula.substring(start, offset)
                while (offset < formula.length && formula[offset].isWhitespace()) offset++
                if (formula.getOrNull(offset) == '(') {
                    val function = token.uppercase().removePrefix("_XLFN.").removePrefix("_XLWS.")
                    require(function in localExcelFunctions) { "unsupported Excel formula function: $token" }
                }
            }
            else -> {
                require(char.isWhitespace() || char in "+-*/^&=<>():!,%\$#@;{}") {
                    "unsupported character in Excel formula"
                }
                offset++
            }
        }
    }
    return formula
}

private fun formulaStringEnd(formula: String, start: Int, quote: Char): Int {
    var index = start + 1
    while (index < formula.length) {
        if (formula[index] == quote) {
            if (formula.getOrNull(index + 1) != quote) return index
            index++
        }
        index++
    }
    throw IllegalArgumentException("unclosed Excel formula quotation")
}

internal val EXCEL_STYLES = buildString {
    append("""<styleSheet xmlns="$SHEET_NS"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;${'$'}&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts>""")
    append("""<fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font></fonts>""")
    append("""<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF244061"/><bgColor indexed="64"/></patternFill></fill></fills>""")
    append("""<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>""")
    for (side in listOf("left", "right", "top", "bottom")) {
        append("""<$side style="thin"><color rgb="FFB4C6E7"/></$side>""")
    }
    append("""<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${2 + ExcelFormat.entries.size * 2}">""")
    fun style(format: Int, header: Boolean) {
        val font = if (header) 1 else 0
        val fill = if (header) 2 else 0
        val border = if (header) 1 else 0
        append("""<xf numFmtId="$format" fontId="$font" fillId="$fill" borderId="$border" xfId="0"""")
        if (header) append(""" applyFont="1" applyFill="1" applyBorder="1"""")
        if (format != 0) append(""" applyNumberFormat="1"""")
        append("/>")
    }
    style(0, false)
    style(0, true)
    ExcelFormat.entries.forEach { style(it.numFmtId, false) }
    ExcelFormat.entries.forEach { style(it.numFmtId, true) }
    append("""</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>""")
}
