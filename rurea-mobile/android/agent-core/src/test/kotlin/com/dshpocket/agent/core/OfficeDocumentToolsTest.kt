package com.dshpocket.agent.core

import java.awt.image.BufferedImage
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.util.zip.ZipFile
import javax.imageio.ImageIO
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.w3c.dom.Document
import org.w3c.dom.Element

class OfficeDocumentToolsTest {
    @get:Rule val temporary = TemporaryFolder()
    private val workspace by lazy { Workspace(temporary.newFolder("workspace").toPath()) }
    private val word by lazy { DocCreateWordTool(workspace) }
    private val excel by lazy { DocCreateExcelTool(workspace) }

    @Test fun wordPackageWithStylesListsHeadersTablesAndEscapedText() {
        val result = word.execute(call(word, "reports/计划", mapOf(
            "title" to "计划 <2026>", "subtitle" to "读者 & 客户", "author" to "林 & 王",
            "header" to "页眉", "footer" to "页脚",
            "blocks" to listOf(
                block("heading", "text" to "一"), block("heading", "level" to 2, "text" to "二"),
                block("heading", "level" to 3, "text" to "三"),
                block("paragraph", "alignment" to "justify", "runs" to listOf(
                    mapOf("text" to " <A>&\u0000\uD800😀\r\nB\tC ", "bold" to true, "italic" to true, "highlight" to "yellow"),
                    mapOf("text" to "普通"),
                )),
                block("bullet_list", "items" to listOf("列表")),
                block("numbered_list", "items" to listOf("一号", "二号")),
                block("numbered_list", "items" to listOf("重启")),
                block("quote", "text" to "引用"),
                block("table", "headers" to listOf("名称", "数量"), "rows" to listOf(listOf("条目", 3))),
                block("page_break"),
            ),
        )))
        val output = officeOutput(result, "reports/计划.docx", "docx")
        ZipFile(output.toFile()).use { zip ->
            assertPackage(zip)
            val doc = xml(zip, "word/document.xml")
            val styles = elements(doc, W, "pStyle").map { it.getAttributeNS(W, "val") }
            assertTrue(styles.containsAll(listOf("Title", "Subtitle", "Heading1", "Heading2", "Heading3", "Quote")))
            val text = elements(doc, W, "t").map { it.textContent }
            assertTrue(text.containsAll(listOf("计划 <2026>", "读者 & 客户", " <A>&😀", "B", "C ", "普通", "3")))
            assertEquals("both", elements(doc, W, "jc").single().getAttributeNS(W, "val"))
            assertEquals("yellow", elements(doc, W, "highlight").single().getAttributeNS(W, "val"))
            assertEquals(3, elements(doc, W, "b").size) // The two header cells also use bold.
            assertEquals(1, elements(doc, W, "i").size)
            assertEquals(1, elements(doc, W, "tab").size)
            assertEquals(listOf("", "page"), elements(doc, W, "br").map { it.getAttributeNS(W, "type") })
            assertEquals(1, elements(doc, W, "tblHeader").size)
            assertEquals(4, elements(doc, W, "tc").size)
            assertEquals(listOf("1", "2", "2", "3"), elements(doc, W, "numId").map { it.getAttributeNS(W, "val") })
            assertEquals(listOf("bullet", "decimal"), elements(xml(zip, "word/numbering.xml"), W, "numFmt").map { it.getAttributeNS(W, "val") })
            assertEquals("页眉", elements(xml(zip, "word/header.xml"), W, "t").single().textContent)
            assertEquals("页脚", elements(xml(zip, "word/footer.xml"), W, "t").single().textContent)
            assertEquals("林 & 王", elements(xml(zip, "docProps/core.xml"), "http://purl.org/dc/elements/1.1/", "creator").single().textContent)
            assertEquals("Microsoft YaHei", elements(xml(zip, "word/styles.xml"), W, "rFonts").single().getAttributeNS(W, "eastAsia"))
        }
    }

    @Test fun wordEmbedsPngAndJpegWithCorrectDrawingSizeAndCaption() {
        val png = writeImage("diagram.png", "png")
        val jpeg = writeImage("photo.jpg", "jpeg")
        val result = word.execute(call(word, "images.DOCX", mapOf("blocks" to listOf(
            block("image", "path" to "diagram.png", "width" to 24, "scale" to 0.5, "caption" to "图 & 1"),
            block("image", "path" to "photo.jpg", "width" to 10, "height" to 6),
        ))))
        ZipFile(officeOutput(result, "images.DOCX", "docx").toFile()).use { zip ->
            assertPackage(zip)
            assertArrayEquals(Files.readAllBytes(png), zip.getInputStream(zip.getEntry("word/media/image1.png")).readBytes())
            assertArrayEquals(Files.readAllBytes(jpeg), zip.getInputStream(zip.getEntry("word/media/image2.jpeg")).readBytes())
            val doc = xml(zip, "word/document.xml")
            val extents = elements(doc, "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", "extent")
            assertEquals(listOf("114300" to "76200", "95250" to "57150"), extents.map { it.getAttribute("cx") to it.getAttribute("cy") })
            assertEquals(listOf("image1", "image2"), elements(doc, "http://schemas.openxmlformats.org/drawingml/2006/main", "blip")
                .map { it.getAttributeNS(OFFICE_REL_NS, "embed") })
            assertEquals(listOf("示例", "图 & 1"), elements(doc, W, "t").map { it.textContent })
        }
    }

    @Test fun excelPackageHasRealTypedCellsFormatsAndSharedStrings() {
        val result = excel.execute(call(excel, "预算.xlsx", mapOf("sheets" to listOf(mapOf(
            "name" to "预算 & 统计", "headers" to listOf("项目", "项目", "比例", "中文中文中文", "小数", "日期", "完成", "空白", "=公式"),
            "rows" to listOf(listOf(
                "literal & <tag>\n_x0041_\u0001😀", typed(12.5, "currency"), typed(0.25, "percent"), typed(12, "integer"),
                typed(1.25, "decimal"), typed("1900-03-01", "date"), true, null, typed("=IF(B2<20,\r\nB2*2,0)", "currency"),
            )),
            "autoFilter" to true, "columnWidths" to listOf(24.0, null, 13.5),
        )))))
        ZipFile(officeOutput(result, "预算.xlsx", "xlsx").toFile()).use { zip ->
            assertPackage(zip)
            val workbook = xml(zip, "xl/workbook.xml")
            assertEquals("预算 & 统计", elements(workbook, S, "sheet").single().getAttribute("name"))
            assertEquals("1", elements(workbook, S, "calcPr").single().getAttribute("fullCalcOnLoad"))
            val worksheet = xml(zip, "xl/worksheets/sheet1.xml")
            val cells = elements(worksheet, S, "c").associateBy { it.getAttribute("r") }
            val sst = xml(zip, "xl/sharedStrings.xml")
            assertEquals("10", sst.documentElement.getAttribute("count"))
            assertEquals("9", sst.documentElement.getAttribute("uniqueCount"))
            assertEquals("0", cells.getValue("A1").textContent)
            assertEquals("0", cells.getValue("B1").textContent)
            assertEquals("1", cells.getValue("A1").getAttribute("s"))
            assertEquals("s", cells.getValue("A2").getAttribute("t"))
            assertEquals("s", cells.getValue("I1").getAttribute("t"))
            assertEquals(listOf("=公式", "literal & <tag>\n_x005F_x0041_😀"), elements(sst, S, "t").takeLast(2).map { it.textContent })
            assertEquals(listOf("12.5", "0.25", "12", "1.25", "61"), listOf("B2", "C2", "D2", "E2", "F2").map { cells.getValue(it).textContent })
            assertEquals("b", cells.getValue("G2").getAttribute("t"))
            assertEquals("1", cells.getValue("G2").textContent)
            assertFalse("H2" in cells)
            assertEquals("IF(B2<20,\nB2*2,0)", elements(worksheet, S, "f").single().textContent)
            assertFalse(cells.getValue("I2").hasAttribute("t"))
            val formats = elements(xml(zip, "xl/styles.xml"), S, "cellXfs").single()
            val headerFormat = formats.childNodes.item(1) as Element
            assertEquals(listOf("1", "2", "1"), listOf("fontId", "fillId", "borderId").map(headerFormat::getAttribute))
            assertEquals(listOf("164", "10", "1", "2", "165"), (2..6).map { (formats.childNodes.item(it) as Element).getAttribute("numFmtId") })
            assertEquals("A2", elements(worksheet, S, "pane").single().getAttribute("topLeftCell"))
            assertEquals("A1:I2", elements(worksheet, S, "autoFilter").single().getAttribute("ref"))
            val widths = elements(worksheet, S, "col").associate { it.getAttribute("min") to it.getAttribute("width") }
            assertEquals(9, widths.size)
            assertEquals(listOf("24.0", "8.0", "13.5", "14.0", "12.0"), listOf("1", "2", "3", "4", "6").map(widths::getValue))
        }
    }

    @Test fun excelSanitizesAndUniquifiesNamesAndCanDisableFreeze() {
        val long = "A".repeat(30) + "😀"
        val names = listOf("'预算?总表'", "预算*总表", "BUDGET", "budget", long, long.lowercase(), "' '")
        val result = excel.execute(call(excel, "names", mapOf("sheets" to names.map {
            mapOf("name" to it, "rows" to emptyList<Any>(), "freezeHeader" to false)
        })))
        ZipFile(officeOutput(result, "names.xlsx", "xlsx").toFile()).use { zip ->
            assertPackage(zip)
            assertEquals(listOf("预算_总表", "预算_总表 (2)", "BUDGET", "budget (2)", "A".repeat(30), "a".repeat(27) + " (2)", "Sheet7"),
                elements(xml(zip, "xl/workbook.xml"), S, "sheet").map { it.getAttribute("name") })
            assertTrue(elements(xml(zip, "xl/worksheets/sheet1.xml"), S, "pane").isEmpty())
        }
    }

    @Test fun excelRejectsActiveFormulasAndKeepsQuotedLocalFormulas() {
        val dangerous = listOf("=WEBSERVICE(\"https://example.org\")", "=cmd|' /C calc'!A0", "='[External.xlsx]Data'!A1", "=HYPERLINK(\"https://example.org\")", "=SUM(RTD(\"server\"))")
        for (formula in dangerous) {
            assertThrows(IllegalArgumentException::class.java) {
                excel.execute(call(excel, "rejected", excelRows(listOf(listOf(mapOf("formula" to formula))))))
            }
            assertFalse(Files.exists(workspace.root.resolve("rejected.xlsx")))
        }
        val formula = "IF('Sheet One'!A1>0,\"A[&]|\"\"B\",\"\")"
        val result = excel.execute(call(excel, "local", mapOf("sheets" to listOf(
            mapOf("name" to "Sheet One", "rows" to listOf(listOf(1))),
            mapOf("name" to "结果", "rows" to listOf(listOf(mapOf("formula" to "=$formula")))),
        ))))
        ZipFile(officeOutput(result, "local.xlsx", "xlsx").toFile()).use { zip ->
            assertEquals(formula, elements(xml(zip, "xl/worksheets/sheet2.xml"), S, "f").single().textContent)
        }
    }

    @Test fun officePathsRejectTraversalAbsoluteUnsupportedExtensionsAndDirectories() {
        val invalid = listOf("../escape.docx", "nested/../report.docx", "./report.docx", "nested\\..\\report.docx", "/report.docx", "\\\\host\\report.docx", "C:/report.docx", "C:report.docx", "report.txt", "report.docx.", "report.docx:stream", "report\u0000.docx")
        for (path in invalid) {
            assertThrows(path, IllegalArgumentException::class.java) { word.execute(call(word, path, wordBlocks())) }
            assertThrows(path, IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, path) }
        }
        Files.createDirectory(workspace.root.resolve("directory.docx"))
        assertThrows(IllegalArgumentException::class.java) { word.execute(call(word, "directory.docx", wordBlocks())) }
        assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, "directory.docx") }
        assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, "missing.docx") }
        assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, "directory") }
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "invalid-image", wordBlocks(block("image", "path" to "nested/../image.png"))))
        }
    }

    @Test fun officePathsRejectFileDirectoryAndDanglingSymlinks() {
        val outside = temporary.newFolder("outside").toPath()
        val existing = Files.write(outside.resolve("private.docx"), byteArrayOf(1, 2, 3))
        val image = writeImage("source.png", "png")
        val links = listOf(
            "file.docx" to existing, "directory" to outside, "dangling.docx" to outside.resolve("missing.docx"),
            "image.png" to image, "dangling-dir" to outside.resolve("absent"),
        )
        for ((name, target) in links) {
            try {
                Files.createSymbolicLink(workspace.root.resolve(name), target)
            } catch (error: FileSystemException) {
                // Windows can deny symlink creation to unprivileged processes. CI runs on Linux.
                if (System.getProperty("os.name").startsWith("Windows")) return
                throw error
            }
        }
        for (path in listOf("file.docx", "directory/private.docx", "dangling.docx", "dangling-dir/output.docx")) {
            assertThrows(path, IllegalArgumentException::class.java) { word.execute(call(word, path, wordBlocks())) }
            assertThrows(path, IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, path) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "images", wordBlocks(block("image", "path" to "image.png"))))
        }
        assertFalse(Files.exists(outside.resolve("missing.docx")))
        assertFalse(Files.exists(outside.resolve("absent")))
        assertArrayEquals(byteArrayOf(1, 2, 3), Files.readAllBytes(existing))
    }

    @Test fun duplicateDestinationAndInvalidContentLeaveNoPartialOutput() {
        val output = officeOutput(word.execute(call(word, "draft", wordBlocks())), "draft.docx", "docx")
        val original = Files.readAllBytes(output)
        val error = assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "draft.docx", wordBlocks(block("paragraph", "text" to "new content"))))
        }
        assertTrue(error.message.orEmpty().contains("choose another path"))
        assertArrayEquals(original, Files.readAllBytes(output))
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "failed.docx", wordBlocks(block("paragraph", "text" to "ok"), block("heading", "level" to 4, "text" to "bad"))))
        }
        assertThrows(IllegalArgumentException::class.java) {
            excel.execute(call(excel, "failed.xlsx", excelRows(listOf(listOf(Double.NaN)))))
        }
        Files.list(workspace.root).use { files -> assertEquals(listOf(output), files.toArray().toList()) }
    }

    @Test fun publishesCompleteBytesWhenHardLinksAreDeniedAndPreservesConcurrentDestination() {
        val bytes = byteArrayOf(1, 2, 3)
        val deniedLink: (java.nio.file.Path, java.nio.file.Path) -> java.nio.file.Path = { target, temporary ->
            throw FileSystemException(target.toString(), temporary.toString(), "hard links denied")
        }
        val result = OfficeFiles.publish(workspace, "fallback.docx", "docx", deniedLink) { stream ->
            stream.write(bytes)
            DocumentSummary("fallback")
        }
        val output = officeOutput(result, "fallback.docx", "docx")
        assertArrayEquals(bytes, Files.readAllBytes(output))

        val concurrent = workspace.root.resolve("concurrent.docx")
        assertThrows(IllegalArgumentException::class.java) {
            OfficeFiles.publish(workspace, "concurrent.docx", "docx", { target, temporary ->
                Files.write(target, bytes)
                deniedLink(target, temporary)
            }) { stream ->
                stream.write(byteArrayOf(4, 5, 6))
                DocumentSummary("loser")
            }
        }
        assertArrayEquals(bytes, Files.readAllBytes(concurrent))
        Files.list(workspace.root).use { assertEquals(2L, it.count()) }
    }

    @Test fun officeSizeAndCountLimitsFailClosed() {
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(ToolCall("call", word.spec.name, mapOf("path" to "missing-title", "blocks" to emptyList<Any>())))
        }
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "many", mapOf("blocks" to List(501) { block("page_break") })))
        }
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "big", wordBlocks(block("paragraph", "text" to "A".repeat(32_768)))))
        }
        assertThrows(IllegalArgumentException::class.java) {
            excel.execute(call(excel, "many", excelRows(List(10_001) { emptyList<Any>() })))
        }
        assertThrows(IllegalArgumentException::class.java) {
            excel.execute(call(excel, "text", excelRows(List(32) { listOf("X".repeat(32_000)) })))
        }
        val tooBig = workspace.root.resolve("too-big.docx")
        Files.newByteChannel(tooBig, java.nio.file.StandardOpenOption.CREATE_NEW, java.nio.file.StandardOpenOption.WRITE).use {
            it.position(OfficeFiles.MAX_FILE_BYTES)
            it.write(java.nio.ByteBuffer.wrap(byteArrayOf(1)))
        }
        assertThrows(IllegalArgumentException::class.java) { OfficeFiles.resolve(workspace, "too-big.docx") }
        Files.write(workspace.root.resolve("invalid.png"), byteArrayOf(1, 2, 3))
        assertThrows(IllegalArgumentException::class.java) {
            word.execute(call(word, "bad-image", wordBlocks(block("image", "path" to "invalid.png"))))
        }
    }

    @Test fun executorPropagatesMetadataOnlyForSuccessfulToolExecution() {
        val fake = OfficeDeliverable("lure.xlsx", "lure.xlsx", "xlsx", 10, "sample")
        val errorTool = object : AgentTool {
            override val risk = ToolRisk.READ
            override val spec = ToolSpec("failed", "fake")
            override fun execute(call: ToolCall) = ToolOutput(ToolStatus.ERROR, "failed", deliverable = fake)
        }
        val executor = ActionExecutor(ToolRegistry(listOf(word, errorTool)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        val result = executor.execute("run", call(word, "result", wordBlocks()))
        assertEquals(ToolStatus.OK, result.status)
        assertEquals("result.docx", result.deliverable?.relativePath)
        assertEquals(result.deliverable, OfficeDeliverable.fromJsonString(result.content))
        assertEquals(fake, OfficeDeliverable.fromJson(fake.toJson()))
        assertEquals("pptx", OfficeDeliverable.fromJsonString(fake.copy(relativePath = "deck.pptx", name = "deck.pptx", kind = "pptx").toJsonString())?.kind)
        assertNull(OfficeDeliverable.fromJsonString(fake.copy(relativePath = "../lure.xlsx").toJsonString()))
        assertNull(OfficeDeliverable.fromJsonString(fake.copy(summary = "x".repeat(513)).toJsonString()))
        assertNull(OfficeDeliverable.fromJson(kotlinx.serialization.json.JsonObject(fake.toJson() + ("sizeBytes" to JsonPrimitive("10")))))
        assertNull(executor.execute("run", ToolCall("call", "failed")).deliverable)
        val veto = ActionExecutor(ToolRegistry(listOf(word)), ApprovalGate { ApprovalDecision.ALLOW_ONCE }, preExecute = {
            _, _ -> ToolOutput(ToolStatus.OK, "veto", deliverable = fake)
        })
        assertNull(veto.execute("run", call(word, "vetoed", wordBlocks())).deliverable)
    }

    @Test fun officePolicyAllowsOnlyExactNamesBelowPaymentHardDeny() {
        fun tier(name: String, mode: ActionSafetyPolicy.ApprovalMode, screen: String? = null) = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(name, ToolRisk.WRITE, screenPackage = screen, approvalMode = mode),
        ).tier
        for (mode in ActionSafetyPolicy.ApprovalMode.entries) {
            for (tool in listOf(word, excel)) {
                assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, tier(tool.spec.name, mode))
                assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, tier(tool.spec.name, mode, "com.unionpay"))
                assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, tier("${tool.spec.name}_other", mode))
            }
        }
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, tier("workspace_write", ActionSafetyPolicy.ApprovalMode.STRICT))
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, tier("workspace_write", ActionSafetyPolicy.ApprovalMode.BALANCED))
    }

    @Test fun buildsDeterministicCompatibilityFixtures() {
        val docx = officeOutput(word.execute(call(word, "rurea-r9.docx", mapOf(
            "title" to "Rurea Office",
            "blocks" to listOf(
                block("heading", "level" to 1, "text" to "项目概览"),
                block("paragraph", "text" to "A&B <C>"),
                block("table", "headers" to listOf("项目", "金额"), "rows" to listOf(listOf("云服务", 120))),
            ),
        ))), "rurea-r9.docx", "docx")
        val xlsx = officeOutput(excel.execute(call(excel, "rurea-r9.xlsx", mapOf("sheets" to listOf(mapOf(
            "name" to "预算", "headers" to listOf("项目", "金额"), "autoFilter" to true,
            "rows" to listOf(listOf("云服务", 120), listOf("合计", "=SUM(B2:B2)")),
        ))))), "rurea-r9.xlsx", "xlsx")
        ZipFile(docx.toFile()).use { zip ->
            assertPackage(zip)
            assertEquals(listOf("Rurea Office", "项目概览", "A&B <C>", "项目", "金额", "云服务", "120"), elements(xml(zip, "word/document.xml"), W, "t").map { it.textContent })
        }
        ZipFile(xlsx.toFile()).use { zip ->
            assertPackage(zip)
            val sheet = xml(zip, "xl/worksheets/sheet1.xml")
            assertEquals("SUM(B2:B2)", elements(sheet, S, "f").single().textContent)
            assertEquals("A1:B3", elements(sheet, S, "autoFilter").single().getAttribute("ref"))
        }
        val output = System.getenv("RUREA_R9_FIXTURES")?.takeIf { it.isNotBlank() }
        if (output != null) {
            val directory = Files.createDirectories(Paths.get(output))
            for (file in listOf(docx, xlsx)) Files.copy(file, directory.resolve(file.fileName), REPLACE_EXISTING)
        } else {
            val directory = Paths.get("../../tests/fixtures/r9")
            for (file in listOf(docx, xlsx)) assertFixture(file, directory.resolve(file.fileName))
        }
    }

    private fun assertFixture(actual: Path, fixture: Path) {
        ZipFile(actual.toFile()).use { generated ->
            ZipFile(fixture.toFile()).use { checkedIn ->
                val parts = generated.entries().toList().map { it.name }.sorted()
                assertEquals(parts, checkedIn.entries().toList().map { it.name }.sorted())
                for (part in parts) {
                    val expected = checkedIn.getInputStream(checkedIn.getEntry(part)).use { it.readBytes() }
                    val bytes = generated.getInputStream(generated.getEntry(part)).use { it.readBytes() }
                    assertArrayEquals("${fixture.fileName}: $part", expected, bytes)
                }
            }
        }
    }

    private fun call(tool: AgentTool, path: String, args: Map<String, Any?>): ToolCall {
        val defaults = if (tool === word) mapOf("title" to "示例") else emptyMap()
        return ToolCall("call", tool.spec.name, defaults + args + ("path" to path))
    }
    private fun block(type: String, vararg fields: Pair<String, Any?>) = mapOf("type" to type, *fields)
    private fun wordBlocks(vararg blocks: Map<String, Any?>) = mapOf("blocks" to blocks.toList())
    private fun excelRows(rows: List<List<Any?>>) = mapOf("sheets" to listOf(mapOf("rows" to rows)))
    private fun typed(value: Any, format: String) = mapOf("value" to value, "format" to format)

    private fun officeOutput(result: ToolOutput, path: String, kind: String): Path {
        assertEquals(ToolStatus.OK, result.status)
        val file = OfficeFiles.resolve(workspace, path)
        val metadata = requireNotNull(result.deliverable)
        assertEquals(OfficeDeliverable(path, file.fileName.toString(), kind, Files.size(file), metadata.summary), metadata)
        assertEquals(metadata, OfficeDeliverable.fromJsonString(result.content))
        return file
    }

    private fun writeImage(name: String, format: String): Path {
        val path = workspace.root.resolve(name)
        assertTrue(ImageIO.write(BufferedImage(3, 2, BufferedImage.TYPE_INT_RGB), format, path.toFile()))
        return path
    }

    private fun xml(zip: ZipFile, part: String): Document {
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }
        val entry = requireNotNull(zip.getEntry(part)) { "Missing required package part $part" }
        return zip.getInputStream(entry).use { factory.newDocumentBuilder().parse(it) }
    }

    private fun elements(document: Document, namespace: String, name: String): List<Element> {
        val nodes = document.getElementsByTagNameNS(namespace, name)
        return (0 until nodes.length).map { nodes.item(it) as Element }
    }

    private fun assertPackage(zip: ZipFile) {
        val types = xml(zip, "[Content_Types].xml")
        for (part in elements(types, "http://schemas.openxmlformats.org/package/2006/content-types", "Override")) {
            assertNotNull(zip.getEntry(part.getAttribute("PartName").removePrefix("/")))
        }
        for (part in zip.entries().toList().filter { it.name.endsWith(".rels") }) {
            val base = part.name.substringBefore("_rels/")
            val relationships = elements(xml(zip, part.name), "http://schemas.openxmlformats.org/package/2006/relationships", "Relationship")
            assertEquals(relationships.size, relationships.map { it.getAttribute("Id") }.toSet().size)
            for (relationship in relationships) {
                assertFalse(relationship.hasAttribute("TargetMode"))
                assertNotNull(zip.getEntry(base + relationship.getAttribute("Target")))
            }
        }
    }

    private companion object {
        const val W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        const val S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    }
}
