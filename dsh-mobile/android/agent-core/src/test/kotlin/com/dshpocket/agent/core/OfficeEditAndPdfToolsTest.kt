package com.dshpocket.agent.core

import java.io.OutputStream
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.w3c.dom.Element

class OfficeEditAndPdfToolsTest {
    @get:Rule val temporary = TemporaryFolder()
    private val workspace by lazy { Workspace(temporary.newFolder("workspace").toPath()) }
    private val fixtureDir = Path.of("../../tests/fixtures/r9")
    private val word by lazy { DocEditWordTool(workspace) }
    private val excel by lazy { DocEditExcelTool(workspace) }
    private val ppt by lazy { DocEditPptTool(workspace) }

    @Test fun editsRealWordAndPreservesStylesAndOriginalBytes() {
        val source = fixture("docx")
        val original = Files.readAllBytes(source)
        val output = edit(word, "docx",
            op("replace_text", "find" to "项目概览", "replacement" to "修订概览"),
            op("update_table_cell", "tableIndex" to 1, "rowIndex" to 2, "columnIndex" to 2, "text" to "180"),
            op("append_heading", "level" to 2, "text" to "新版小结"),
            op("append_paragraph", "text" to "本地交付已核对"),
            op("append_bullet_list", "items" to listOf("核对原稿")),
            op("append_table", "headers" to listOf("状态"), "rows" to listOf(listOf("完成"))),
        )
        assertArrayEquals(original, Files.readAllBytes(source))
        assertUnchanged(source, output, "word/styles.xml", "word/_rels/document.xml.rels", "docProps/core.xml")
        val xml = validatePackage(output)
        val document = xml.getValue("word/document.xml")
        val body = document.elements(WORD_NAMESPACE, "body").single()
        assertEquals("sectPr", body.children(WORD_NAMESPACE, "*").last().localName)
        val paragraphs = body.children(WORD_NAMESPACE, "p")
        assertEquals(listOf("Rurea Office", "修订概览", "A&B <C>", "新版小结", "本地交付已核对", "核对原稿"),
            paragraphs.map { it.textRuns(WORD_NAMESPACE) })
        assertEquals("Heading2", paragraphs[3].elements(WORD_NAMESPACE, "pStyle").single().getAttributeNS(WORD_NAMESPACE, "val"))
        val bulletId = paragraphs.last().elements(WORD_NAMESPACE, "numId").single().getAttributeNS(WORD_NAMESPACE, "val")
        assertTrue(xml.getValue("word/numbering.xml").elements(WORD_NAMESPACE, "num").any { it.getAttributeNS(WORD_NAMESPACE, "numId") == bulletId })
        assertEquals(listOf(listOf("项目", "金额", "云服务", "180"), listOf("状态", "完成")),
            document.elements(WORD_NAMESPACE, "tbl").map { it.elements(WORD_NAMESPACE, "tc").map { cell -> cell.textRuns(WORD_NAMESPACE) } })
        assertOrExportFixture(output)
    }

    @Test fun replacesWordAndPptLiteralTextAcrossStyledRuns() {
        val wordSource = fixture("docx")
        val pptSource = fixture("pptx")
        splitPart(wordSource, "word/document.xml", "<w:t xml:space=\"preserve\">项目概览</w:t>",
            "<w:t>前项目</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>概览后</w:t>")
        splitPart(pptSource, "ppt/slides/slide3.xml", "<a:t>业务要点</a:t>",
            "<a:t>前业务</a:t></a:r><a:r><a:rPr b=\"1\"/><a:t>要点后</a:t>")
        val wordOutput = edit(word, "docx", op("replace_text", "find" to "项目概览", "replacement" to " & <改> "))
        val wordRuns = validatePackage(wordOutput).getValue("word/document.xml").elements(WORD_NAMESPACE, "t")
        assertTrue(wordRuns.any { it.textContent == "前 & <改> " && it.getAttribute("xml:space") == "preserve" })
        assertTrue(wordRuns.any { it.textContent == "后" && (it.parentNode as Element).elements(WORD_NAMESPACE, "b").isNotEmpty() })
        val pptOutput = edit(ppt, "pptx", op("replace_text", "slideNumber" to 3, "find" to "业务要点", "replacement" to " & <改> "))
        val pptRuns = validatePackage(pptOutput).getValue("ppt/slides/slide3.xml").elements(PPT_DRAWING_NS, "t")
        assertTrue(pptRuns.any { it.textContent == "前 & <改> " })
        assertTrue(pptRuns.any { it.textContent == "后" && (it.parentNode as Element).elements(PPT_DRAWING_NS, "rPr").single().getAttribute("b") == "1" })
    }

    @Test fun editsRealExcelAndPreservesStylesAndOriginalBytes() {
        val source = fixture("xlsx")
        val original = Files.readAllBytes(source)
        val output = edit(excel, "xlsx",
            op("set_cell", "sheet" to 1, "cell" to "B2", "value" to 180),
            op("set_cell", "sheet" to "预算", "cell" to "B3", "value" to "=SUM(B2:B2)"),
            op("append_rows", "sheet" to "预算", "rows" to listOf(listOf("复核", true))),
            op("replace_text", "find" to "云服务", "replacement" to "云端服务"),
            op("add_sheet", "name" to "摘要", "headers" to listOf("状态"), "rows" to listOf(listOf("完成"))),
        )
        assertArrayEquals(original, Files.readAllBytes(source))
        val xml = validatePackage(output)
        val sheets = xml.getValue("xl/workbook.xml").elements(SHEET_NS, "sheet")
        assertEquals(listOf("预算", "摘要"), sheets.map { it.getAttribute("name") })
        val budget = xml.getValue("xl/worksheets/sheet1.xml")
        fun cell(ref: String) = budget.elements(SHEET_NS, "c").single { it.getAttribute("r") == ref }
        assertEquals("云端服务", cell("A2").textRuns(SHEET_NS))
        assertEquals("180", cell("B2").elements(SHEET_NS, "v").single().textContent)
        assertEquals("SUM(B2:B2)", cell("B3").elements(SHEET_NS, "f").single().textContent)
        assertEquals("复核", cell("A4").textRuns(SHEET_NS))
        assertEquals("b", cell("B4").getAttribute("t"))
        assertEquals("1", cell("B4").textContent)
        val summary = xml.getValue("xl/worksheets/sheet2.xml")
        assertEquals(listOf("状态", "完成"), summary.elements(SHEET_NS, "t").map { it.textContent })
        assertEquals("frozen", summary.elements(SHEET_NS, "pane").single().getAttribute("state"))
        assertTrue(summary.elements(SHEET_NS, "c").first().getAttribute("s").toInt() > 0)
        val oldStyles = validatePackage(source).getValue("xl/styles.xml").elements(SHEET_NS, "xf")
        val newStyles = xml.getValue("xl/styles.xml").elements(SHEET_NS, "xf")
        assertTrue(oldStyles.zip(newStyles).all { (old, new) -> old.isEqualNode(new) })
        assertOrExportFixture(output)
    }

    @Test fun editsRealPowerPointAndPreservesUnchangedSlidesAndOriginalBytes() {
        val source = fixture("pptx")
        val original = Files.readAllBytes(source)
        val output = edit(ppt, "pptx",
            op("replace_text", "slideNumber" to 3, "find" to "业务要点", "replacement" to "修订要点"),
            op("replace_text", "find" to "云服务", "replacement" to "云端服务"),
            op("set_notes", "slideNumber" to 3, "notes" to "修订备注"),
            op("set_notes", "slideNumber" to 1, "notes" to "更新开场"),
            op("delete_slide", "slideNumber" to 2),
            op("append_slide", "slide" to mapOf("layout" to "summary", "title" to "新版总结")),
            op("reorder_slides", "order" to listOf(2, 1, 3, 4, 5, 6, 7)),
        )
        assertArrayEquals(original, Files.readAllBytes(source))
        assertUnchanged(source, output, "ppt/slideMasters/slideMaster1.xml", "ppt/theme/theme1.xml", "ppt/theme/theme2.xml",
            "ppt/slides/slide1.xml", "ppt/slides/slide4.xml", "ppt/slides/slide6.xml", "ppt/slides/_rels/slide6.xml.rels")
        val xml = validatePackage(output)
        assertFalse(xml.containsKey("ppt/slides/slide2.xml"))
        val outlineJson = PptOutlineExtractor.extract(output)
        val slides = Json.parseToJsonElement(outlineJson).jsonObject.getValue("slides").jsonArray.map { it.jsonObject }
        fun field(index: Int, key: String) = slides[index].getValue(key).jsonPrimitive.content
        assertEquals(listOf("修订要点", "Rurea 演示 & <计划>", "方案比较", "预算表", "架构图", "总结", "新版总结"),
            slides.indices.map { field(it, "title") })
        assertEquals("修订备注", field(0, "notes"))
        assertEquals("更新开场", field(1, "notes"))
        assertEquals("云端服务", slides[3].getValue("tableRows").jsonArray[1].jsonArray[0].jsonPrimitive.content)
        assertEquals("1", field(4, "imageCount"))
        assertOrExportFixture(output)
        val filename = "rurea-r9-edited-ppt-outline.json"
        if (fixtureExport != null) Files.writeString(fixtureExport!!.resolve(filename), outlineJson)
        else assertEquals(Files.readString(fixtureDir.resolve(filename)), outlineJson)
    }

    @Test fun addsNewPptNotesMasterWithItsOwnThemeAndReadsSlideRanges() {
        val source = "without-notes.pptx"
        DocCreatePptTool(workspace).let {
            it.execute(call(it, "path" to source, "slides" to List(6) { index -> mapOf("layout" to "summary", "title" to "第 ${index + 1} 页") }))
        }
        val output = "notes-copy.pptx"
        ppt.execute(call(ppt, "sourcePath" to source, "outputPath" to output,
            "operations" to listOf(op("set_notes", "slideNumber" to 5, "notes" to "讲稿\n讨论"))))
        val parts = validatePackage(workspace.resolve(output))
        val masterThemes = parts.filterKeys { it.contains("Masters/_rels/") }.values.map {
            it.children(PACKAGE_REL, "Relationship").single { rel -> rel.getAttribute("Type").endsWith("/theme") }.getAttribute("Target")
        }
        assertEquals(2, masterThemes.toSet().size)
        val reader = WorkspaceReadTool(workspace)
        val default = Json.parseToJsonElement(reader.execute(call(reader, "path" to output)).content).jsonObject
        assertEquals(5, default.getValue("nextPage").jsonPrimitive.int)
        val ranged = Json.parseToJsonElement(reader.execute(call(reader, "path" to output, "pages" to "5-6")).content).jsonObject
        val slides = ranged.getValue("slides").jsonArray.map { it.jsonObject }
        assertEquals(listOf(5, 6), slides.map { it.getValue("index").jsonPrimitive.int })
        assertEquals("讲稿\n讨论", slides[0].getValue("notes").jsonPrimitive.content)
        assertThrows(IllegalArgumentException::class.java) { reader.execute(call(reader, "path" to output, "pages" to "1-5")) }
    }

    @Test fun rejectsSamePathExistingDestinationsTraversalAndPartialEdits() {
        listOf(word to "docx", excel to "xlsx", ppt to "pptx").forEach { (tool, extension) ->
            val source = fixture(extension)
            val original = Files.readAllBytes(source)
            val sourcePath = "uploads/rurea-r9.$extension"
            val safe = op("replace_text", "find" to "云服务", "replacement" to "已改")
            val overwrite = assertThrows(IllegalArgumentException::class.java) {
                tool.execute(call(tool, "sourcePath" to sourcePath, "outputPath" to "uploads\\rurea-r9", "operations" to listOf(safe)))
            }
            assertTrue(overwrite.message.orEmpty().contains("outputPath"))
            for (path in listOf("../escape.$extension", "C:/escape.$extension", "/escape.$extension")) {
                assertThrows(IllegalArgumentException::class.java) {
                    tool.execute(call(tool, "sourcePath" to sourcePath, "outputPath" to path, "operations" to listOf(safe)))
                }
            }
            val existing = Files.writeString(workspace.root.resolve("existing.$extension"), "keep")
            assertThrows(IllegalArgumentException::class.java) {
                tool.execute(call(tool, "sourcePath" to sourcePath, "outputPath" to existing.fileName.toString(), "operations" to listOf(safe)))
            }
            assertEquals("keep", Files.readString(existing))
            assertThrows(IllegalArgumentException::class.java) { edit(tool, extension, safe, op("unknown")) }
            assertFalse(Files.exists(workspace.root.resolve("rurea-r9-edited.$extension")))
            assertArrayEquals(original, Files.readAllBytes(source))
        }
        Files.list(workspace.root).use { paths -> assertFalse(paths.anyMatch { it.fileName.toString().endsWith(".tmp") }) }
    }

    @Test fun createsPdfFromBlocksWithPagePlanningAndMetadata() {
        val testRenderer = TestPdfRenderer()
        val tool = DocCreatePdfTool(workspace, testRenderer)
        val delivery = tool.execute(call(tool, "path" to "reports/版式", "title" to "中文报告", "author" to "作者",
            "subtitle" to "副标题", "pageSize" to "Letter", "header" to "页眉", "footer" to "页脚", "blocks" to listOf(
                op("heading", "text" to "小节"),
                op("paragraph", "runs" to listOf(mapOf("text" to "加粗", "bold" to true))),
                op("bullet_list", "items" to listOf("项目")), op("numbered_list", "items" to listOf("第一项")),
                op("quote", "text" to "引文"), op("table", "headers" to listOf("状态"), "rows" to List(60) { listOf("完成 $it") }),
                op("page_break"), op("paragraph", "text" to "另起一页"),
            )))
        val metadata = requireNotNull(delivery.deliverable)
        assertEquals("reports/版式.pdf", metadata.relativePath)
        assertEquals("pdf", metadata.kind)
        assertEquals("Letter", metadata.pageSize)
        assertEquals(metadata, OfficeDeliverable.fromJsonString(delivery.content))
        val pdfPath = OfficeFiles.resolve(workspace, metadata.relativePath)
        assertEquals(Files.size(pdfPath), metadata.sizeBytes)
        assertTrue(Files.readString(pdfPath).startsWith("%PDF-1.4\n"))
        val plan = testRenderer.plan
        assertEquals(612 to 792, plan.width to plan.height)
        assertEquals(plan.pages.size, metadata.pageCount)
        assertTrue(plan.pages.size >= 3)
        assertTrue(plan.pages[1].any { it is PdfPlacement.Cell && it.header })
        assertTrue(plan.pages.last().none { it is PdfPlacement.Cell })
        val lastPage = plan.pages.last().filterIsInstance<PdfPlacement.Text>().map { it.layout.source.runs.joinToString("") { run -> run.text } }
        assertTrue(lastPage.containsAll(listOf("另起一页", "页眉", "页脚", "${plan.pages.size} / ${plan.pages.size}")))
    }

    @Test fun exportsMarkdownTextAndWordSources() {
        val renderer = TestPdfRenderer()
        val tool = DocCreatePdfTool(workspace, renderer)
        Files.writeString(workspace.root.resolve("notes.md"), "# 原始标题\n\n- 项目甲\n- 项目乙\n\n| 状态 |\n| --- |\n| 完成 |\n")
        Files.writeString(workspace.root.resolve("notes.txt"), "纯文本输入\n新的段落")
        val docx = fixture("docx")
        val original = Files.readAllBytes(docx)
        for ((source, expected) in listOf("notes.md" to "原始标题", "notes.txt" to "纯文本输入", "uploads/rurea-r9.docx" to "项目概览")) {
            val output = tool.execute(call(tool, "path" to "${source.substringAfterLast('/')}.pdf", "sourcePath" to source))
            assertEquals(ToolStatus.OK, output.status)
            assertNotNull(output.deliverable)
            assertEquals("A4", output.deliverable?.pageSize)
            val planText = renderer.plan.pages.flatten().filterIsInstance<PdfPlacement.Text>()
                .flatMap { it.layout.source.runs }.joinToString("\n") { it.text }
            assertTrue(source, planText.contains(expected))
            if (!source.endsWith(".txt")) assertTrue(renderer.plan.pages.flatten().any { it is PdfPlacement.Cell })
        }
        assertArrayEquals(original, Files.readAllBytes(docx))
    }

    @Test fun pdfValidatesSandboxInputPageAndByteLimitsBeforePublishing() {
        val renderer = TestPdfRenderer()
        val tool = DocCreatePdfTool(workspace, renderer)
        fun request(vararg fields: Pair<String, Any?>) = ToolCall("test", tool.spec.name,
            mapOf("path" to "output.pdf", "title" to "说明", "blocks" to listOf(op("paragraph", "text" to "内容")), *fields))
        val invalid = listOf(
            request("path" to "../escape.pdf"), request("path" to "image.png"), request("pageSize" to "A3"),
            request("title" to ""), request("sourcePath" to "../escape.txt"),
            request("blocks" to listOf(op("image", "path" to "../image.png"))),
            request("blocks" to List(100) { op("page_break") }),
        )
        for (args in invalid) assertThrows(args.arguments.toString(), IllegalArgumentException::class.java) { tool.execute(args) }
        val overSize = DocCreatePdfTool(workspace) { _, output ->
            val chunk = ByteArray(1024 * 1024)
            repeat(17) { output.write(chunk) }
            1
        }
        assertThrows(IllegalArgumentException::class.java) { overSize.execute(request()) }
        val overPages = DocCreatePdfTool(workspace) { _, output -> output.write(0x25); 101 }
        assertThrows(IllegalArgumentException::class.java) { overPages.execute(request()) }
        Files.list(workspace.root).use { assertEquals(0L, it.count()) }
    }

    @Test fun documentPolicyAdmitsOnlyNamedToolsAndKeepsExistingGuards() {
        val pdf = DocCreatePdfTool(workspace, TestPdfRenderer())
        for (tool in listOf(word, excel, ppt, pdf)) {
            val name = tool.spec.name
            assertEquals(ToolRisk.WRITE, tool.risk)
            assertTrue(ActionSafetyPolicy.createsWorkspaceDocument(name))
            val action = ActionSafetyPolicy.ActionContext(name, tool.risk)
            assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(action).tier)
            assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, ActionSafetyPolicy.evaluate(action.copy(screenPackage = "com.unionpay")).tier)
            assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(action.copy(toolName = "${name}_other")).tier)
        }
        val write = ActionSafetyPolicy.ActionContext("workspace_write", ToolRisk.WRITE)
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(write).tier)
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(write.copy(
            approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
        )).tier)
    }

    private fun fixture(extension: String): Path {
        val path = workspace.root.resolve("uploads/rurea-r9.$extension")
        Files.createDirectories(path.parent)
        return Files.copy(fixtureDir.resolve(path.fileName), path)
    }

    private fun edit(tool: AgentTool, extension: String, vararg operations: Map<String, Any?>): Path {
        val output = tool.execute(call(tool, "sourcePath" to "uploads/rurea-r9.$extension",
            "outputPath" to "rurea-r9-edited", "operations" to operations.toList()))
        assertEquals(ToolStatus.OK, output.status)
        val metadata = requireNotNull(output.deliverable)
        assertEquals("rurea-r9-edited.$extension", metadata.relativePath)
        assertEquals(metadata, OfficeDeliverable.fromJsonString(output.content))
        return OfficeFiles.resolve(workspace, metadata.relativePath)
    }

    private fun splitPart(file: Path, part: String, find: String, replacement: String) {
        val updated = file.resolveSibling("patched.zip")
        ZipFile(file.toFile()).use { original ->
            ZipOutputStream(Files.newOutputStream(updated)).use { zip ->
                for (entry in original.entries()) {
                    zip.putNextEntry(ZipEntry(entry.name))
                    val bytes = original.read(entry.name)
                    if (entry.name == part) {
                        val text = bytes.toString(Charsets.UTF_8)
                        assertTrue(text.contains(find))
                        zip.write(text.replace(find, replacement).toByteArray(Charsets.UTF_8))
                    } else zip.write(bytes)
                    zip.closeEntry()
                }
            }
        }
        Files.move(updated, file, REPLACE_EXISTING)
    }

    private fun validatePackage(file: Path): Map<String, Element> = ZipFile(file.toFile()).use { zip ->
        val names = zip.entries().toList().filterNot { it.isDirectory }.map { it.name }
        assertEquals(names.toSet().size, names.size)
        val parser = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }.newDocumentBuilder()
        val xml = names.filter { it.endsWith(".xml") || it.endsWith(".rels") }.associateWith {
            zip.getInputStream(zip.getEntry(it)).use { input -> parser.parse(input).documentElement }
        }
        val contentTypes = xml.getValue("[Content_Types].xml")
        val typeParts = contentTypes.children(CONTENT_NS, "Override").map { URI.create(it.getAttribute("PartName")).path.removePrefix("/") }
        val extensions = contentTypes.children(CONTENT_NS, "Default").map { it.getAttribute("Extension") }
        assertEquals(typeParts.toSet().size, typeParts.size)
        assertTrue(names.containsAll(typeParts))
        assertTrue(names.filterNot { it == "[Content_Types].xml" }.all { it in typeParts || it.substringAfterLast('.') in extensions })
        for ((part, root) in xml.filterKeys { it.endsWith(".rels") }) {
            val source = if (part == "_rels/.rels") "" else part.replace("_rels/", "").removeSuffix(".rels")
            if (source.isNotEmpty()) assertTrue(source, source in names)
            val ids = mutableSetOf<String>()
            for (rel in root.children(PACKAGE_REL, "Relationship")) {
                assertTrue(ids.add(rel.getAttribute("Id")))
                if (rel.getAttribute("TargetMode") == "External") continue
                val target = URI.create("/$source").resolve(rel.getAttribute("Target")).normalize().path.removePrefix("/")
                assertTrue("${file.fileName}: unresolved $source -> $target", target in names)
            }
        }
        xml
    }

    private fun assertUnchanged(source: Path, output: Path, vararg parts: String) {
        ZipFile(source.toFile()).use { before ->
            ZipFile(output.toFile()).use { after ->
                for (part in parts) assertArrayEquals(part, before.read(part), after.read(part))
            }
        }
    }

    private val fixtureExport get() = System.getenv("RUREA_R9_EDIT_FIXTURES")?.let { Files.createDirectories(Path.of(it)) }

    private fun assertOrExportFixture(output: Path) {
        val destination = fixtureExport?.resolve(output.fileName)
        if (destination != null) Files.copy(output, destination, REPLACE_EXISTING)
        else ZipFile(output.toFile()).use { actual ->
            ZipFile(fixtureDir.resolve(output.fileName).toFile()).use { fixture ->
                val parts = actual.entries().toList().map { it.name }.sorted()
                assertEquals(parts, fixture.entries().toList().map { it.name }.sorted())
                for (part in parts) {
                    val expectedBytes = fixture.read(part)
                    val actualBytes = actual.read(part)
                    if (part.endsWith(".xml") || part.endsWith(".rels")) {
                        // JDK Xalan Transformer emits host System.lineSeparator() in serialized XML text nodes,
                        // so Windows fixtures (\r\n) and Linux CI (\n) differ only on XML line endings.
                        assertEquals(
                            part,
                            expectedBytes.toString(Charsets.UTF_8).replace("\r\n", "\n"),
                            actualBytes.toString(Charsets.UTF_8).replace("\r\n", "\n"),
                        )
                    } else {
                        assertArrayEquals(part, expectedBytes, actualBytes)
                    }
                }
            }
        }
    }

    private fun ZipFile.read(name: String) = getInputStream(requireNotNull(getEntry(name)) { name }).use { it.readBytes() }
    private fun Element.textRuns(ns: String) = elements(ns, "t").joinToString("") { it.textContent }
    private fun call(tool: AgentTool, vararg fields: Pair<String, Any?>) = ToolCall("test", tool.spec.name, mapOf(*fields))
    private fun op(type: String, vararg fields: Pair<String, Any?>) = mapOf("type" to type, *fields)

    private class TestPdfRenderer : PdfRendererEngine {
        lateinit var plan: PdfPlan
        override fun write(content: PdfContent, output: OutputStream): Int {
            plan = PdfLayoutPlanner { text, width ->
                val charsPerLine = (width / (text.size / 2)).toInt().coerceAtLeast(1)
                val lines = text.runs.joinToString("") { it.text }.lines().sumOf { maxOf(1, (it.length + charsPerLine - 1) / charsPerLine) }
                object : PdfMeasuredText {
                    override val source = text
                    override val lineCount = lines
                    override fun lineTop(line: Int) = (line * (text.size + 4)).toInt()
                }
            }.plan(content)
            // Structurally valid blank PDF pages isolate native drawing from the JVM pipeline test.
            val count = plan.pages.size
            val pdf = StringBuilder("%PDF-1.4\n")
            val offsets = mutableListOf<Int>()
            fun addObject(body: String) {
                offsets.add(pdf.length)
                pdf.append("${offsets.size} 0 obj\n$body\nendobj\n")
            }
            addObject("<< /Type /Catalog /Pages 2 0 R >>")
            val pages = List(count) { "${it + 3} 0 R" }.joinToString(" ")
            addObject("<< /Type /Pages /Count $count /Kids [$pages] >>")
            repeat(count) { addObject("<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 ${plan.width} ${plan.height}] >>") }
            val xref = pdf.length
            pdf.append("xref\n0 ${offsets.size + 1}\n0000000000 65535 f \n")
            for (offset in offsets) pdf.append("${offset.toString().padStart(10, '0')} 00000 n \n")
            pdf.append("trailer\n<< /Size ${offsets.size + 1} /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n")
            output.write(pdf.toString().toByteArray(Charsets.US_ASCII))
            return count
        }
    }

    private companion object {
        const val WORD_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        const val PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
        const val CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
    }
}
