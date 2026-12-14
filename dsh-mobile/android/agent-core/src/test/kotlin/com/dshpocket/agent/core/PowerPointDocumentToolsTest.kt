package com.dshpocket.agent.core

import java.awt.image.BufferedImage
import java.net.URI
import java.nio.ByteBuffer
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.StandardOpenOption.WRITE
import java.util.Base64
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import javax.imageio.ImageIO
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.w3c.dom.Element
import org.xml.sax.SAXException

class PowerPointDocumentToolsTest {
    @get:Rule val temporary = TemporaryFolder()
    private val workspace by lazy { Workspace(temporary.newFolder("workspace").toPath()) }
    private val ppt by lazy { DocCreatePptTool(workspace) }

    @Test fun allLayoutsProduceWellFormedEditablePartsWithValidRelationships() {
        ZipFile(fixtureDeck("reports/计划").toFile()).use { zip ->
            val xml = validatePackage(zip)
            val presentationPart = target("", relationships(xml, "").values.single { it.isType("officeDocument") })
            val presentation = xml.getValue(presentationPart)
            val size = presentation.elements(P, "sldSz").single()
            assertEquals("12192000", size.getAttribute("cx"))
            assertEquals("6858000", size.getAttribute("cy"))
            val presentationRels = relationships(xml, presentationPart)
            val slideParts = presentation.elements(P, "sldId").map { id ->
                val relation = presentationRels.getValue(id.getAttributeNS(R, "id"))
                assertTrue(relation.isType("slide"))
                target(presentationPart, relation)
            }
            assertEquals(7, slideParts.size)
            assertEquals(7, slideParts.toSet().size)
            val slides = slideParts.map(xml::getValue)
            for ((slide, title) in slides.zip(TITLES)) {
                assertEquals(P, slide.namespaceURI)
                assertEquals("sld", slide.localName)
                val content = slide.elements(P, "cSld").single()
                assertSame(slide, content.parentNode)
                val shapes = content.elements(P, "spTree").single()
                assertSame(content, shapes.parentNode)
                assertTrue("Missing title $title", title in shapes.textRuns())
            }
            val cover = slides[0].textRuns()
            assertTrue(cover.containsAll(listOf("季度回顾", "内部 & <仅限>")))
            assertTrue(cover.any { "林 & 王" in it })
            assertTrue(cover.any { "2026-11-27" in it })
            assertTrue(slides[1].textRuns().any { it.endsWith("业务进展") })
            assertTrue(slides[2].textRuns().any { it.endsWith("稳定 & <可靠>") })
            val left = shapeWithText(slides[3], "当前方案").elements(A, "off").single()
            val right = shapeWithText(slides[3], "下一步").elements(A, "off").single()
            assertTrue(left.getAttribute("x").toLong() < right.getAttribute("x").toLong())
            assertTrue(slides[3].textRuns().any { it.endsWith("统一入口") })
            assertTrue(slides[3].textRuns().any { it.endsWith("扩大试点") })
            assertTrue(slides[6].textRuns().any { it.endsWith("确认下一阶段目标") })

            val graphic = slides[4].elements(A, "graphicData").single()
            assertEquals("http://schemas.openxmlformats.org/drawingml/2006/table", graphic.getAttribute("uri"))
            val table = graphic.elements(A, "tbl").single()
            assertEquals(2, table.elements(A, "gridCol").size)
            assertEquals(TABLE_ROWS, table.elements(A, "tr").map { row ->
                row.elements(A, "tc").map { it.textRuns().joinToString("") }
            })

            assertImage(zip, xml, slideParts[5], slides[5])
            val notesRelation = relationships(xml, slideParts[0]).values.single { it.isType("notesSlide") }
            val notesPart = target(slideParts[0], notesRelation)
            val notes = xml.getValue(notesPart)
            assertEquals("notes", notes.localName)
            val noteLines = COVER_NOTES.lines()
            val body = shapeWithText(notes, noteLines.first())
            assertEquals("body", body.elements(P, "ph").single().getAttribute("type"))
            assertEquals(noteLines, body.textRuns())
            val notesRels = relationships(xml, notesPart).values
            val backReference = notesRels.single { it.isType("slide") }
            assertEquals(slideParts[0], target(notesPart, backReference))
            val masterReference = notesRels.single { it.isType("notesMaster") }
            val notesMasterPart = target(notesPart, masterReference)
            assertEquals("notesMaster", xml.getValue(notesMasterPart).localName)
            val notesMasterId = presentation.elements(P, "notesMasterId").single().getAttributeNS(R, "id")
            val presentationMasterReference = presentationRels.getValue(notesMasterId)
            assertTrue(presentationMasterReference.isType("notesMaster"))
            assertEquals(notesMasterPart, target(presentationPart, presentationMasterReference))
            val slideMasterPart = target(presentationPart, presentationRels.values.single { it.isType("slideMaster") })
            val slideTheme = target(slideMasterPart, relationships(xml, slideMasterPart).values.single { it.isType("theme") })
            val notesTheme = target(notesMasterPart, relationships(xml, notesMasterPart).values.single { it.isType("theme") })
            assertNotEquals("PowerPoint requires separate theme parts for the two masters", slideTheme, notesTheme)
        }

        val jpeg = workspace.root.resolve("portrait.JPG")
        assertTrue(ImageIO.write(BufferedImage(4, 8, BufferedImage.TYPE_INT_RGB), "jpeg", jpeg.toFile()))
        val portrait = output(ppt.execute(call("portrait", listOf(imageSlide("portrait.JPG")))), "portrait.pptx")
        ZipFile(portrait.toFile()).use { zip ->
            val xml = validatePackage(zip)
            val slidePart = "ppt/slides/slide1.xml"
            val image = relationships(xml, slidePart).values.single { it.isType("image") }
            val media = target(slidePart, image)
            assertTrue(media.endsWith(".jpeg"))
            assertArrayEquals(Files.readAllBytes(jpeg), zip.partBytes(media))
            val dimensions = xml.getValue(slidePart).elements(P, "pic").single().elements(A, "ext").single()
            assertEquals(dimensions.getAttribute("cy").toLong(), dimensions.getAttribute("cx").toLong() * 2)
        }
    }

    @Test fun allThreeThemesApplyDistinctColorsAndBusinessIsTheDefault() {
        val slides = listOf(slide("summary", "总结", "subtitle" to "感谢参与 & <下次见>"))
        val backgrounds = listOf(null, "business", "minimal", "dark").map { theme ->
            val path = "themes/${theme ?: "default"}.pptx"
            ZipFile(output(ppt.execute(call(path, slides, theme)), path).toFile()).use { zip ->
                val xml = validatePackage(zip)
                val presentation = "ppt/presentation.xml"
                val slideId = xml.getValue(presentation).elements(P, "sldId").single().getAttributeNS(R, "id")
                val relation = relationships(xml, presentation).getValue(slideId)
                val page = xml.getValue(target(presentation, relation))
                assertTrue("感谢参与 & <下次见>" in page.textRuns())
                val background = page.elements(P, "bg").single().elements(A, "srgbClr").single().getAttribute("val")
                assertTrue(background.matches(Regex("[0-9A-Fa-f]{6}")))
                background
            }
        }
        assertEquals(backgrounds[1], backgrounds[0])
        assertEquals(3, backgrounds.drop(1).toSet().size)
    }

    @Test fun rejectsUnsafePathsAndPreservesExistingOutputs() {
        val report = output(ppt.execute(call("draft")), "draft.pptx")
        val original = Files.readAllBytes(report)
        val outside = Files.write(temporary.root.toPath().resolve("private.png"), PNG)
        val directory = Files.createDirectory(workspace.root.resolve("directory.pptx"))
        for (path in listOf("../escape.pptx", "nested/../escape.pptx", "C:/escape.pptx", "/escape.pptx", "deck.docx", "directory.pptx", "draft.pptx")) {
            assertThrows(path, IllegalArgumentException::class.java) { ppt.execute(call(path)) }
        }
        for (path in listOf("../private.png", outside.toString(), "missing.png")) {
            assertThrows(path, IllegalArgumentException::class.java) {
                ppt.execute(call("rejected.pptx", listOf(COVER, imageSlide(path))))
            }
        }
        assertArrayEquals(original, Files.readAllBytes(report))
        assertArrayEquals(PNG, Files.readAllBytes(outside))
        assertFalse(Files.exists(temporary.root.toPath().resolve("escape.pptx")))
        Files.list(workspace.root).use { assertEquals(setOf(report, directory), it.toList().toSet()) }
    }

    @Test fun rejectsRedirectedImageInputsAndOutputDirectories() {
        val outside = temporary.newFolder("outside").toPath()
        val image = Files.write(outside.resolve("private.png"), PNG)
        try {
            Files.createSymbolicLink(workspace.root.resolve("link.png"), image)
            Files.createSymbolicLink(workspace.root.resolve("redirect"), outside)
        } catch (error: FileSystemException) {
            // Windows can deny symlink creation for an unprivileged JVM.
            if (System.getProperty("os.name").startsWith("Windows")) return
            throw error
        }
        for (path in listOf("link.png", "redirect/private.png")) {
            assertThrows(path, IllegalArgumentException::class.java) {
                ppt.execute(call("rejected.pptx", listOf(imageSlide(path))))
            }
        }
        assertThrows(IllegalArgumentException::class.java) { ppt.execute(call("redirect/deck.pptx")) }
        assertFalse(Files.exists(workspace.root.resolve("rejected.pptx")))
        assertFalse(Files.exists(outside.resolve("deck.pptx")))
        assertArrayEquals(PNG, Files.readAllBytes(image))
    }

    @Test fun rejectsInvalidSlidesAndOversizedFilesWithoutLeavingPackages() {
        Files.write(workspace.root.resolve("invalid.png"), byteArrayOf(1, 2, 3))
        val oversized = workspace.root.resolve("oversized.png")
        Files.newByteChannel(oversized, CREATE_NEW, WRITE).use {
            it.write(ByteBuffer.wrap(PNG))
            it.position(4L * 1024 * 1024)
            it.write(ByteBuffer.wrap(byteArrayOf(0)))
        }
        val invalidSlides = mapOf(
            "empty" to emptyList(),
            "too-many" to List(51) { COVER },
            "bad-layout" to listOf(COVER, slide("unsupported", "未知")),
            "too-many-table-rows" to listOf(tableSlide(List(19) { listOf("项目", it) })),
            "bad-image" to listOf(COVER, imageSlide("invalid.png")),
            "too-big-image" to listOf(COVER, imageSlide("oversized.png")),
        )
        for ((name, slides) in invalidSlides) {
            assertThrows(name, IllegalArgumentException::class.java) { ppt.execute(call("$name.pptx", slides)) }
        }
        assertThrows(IllegalArgumentException::class.java) { ppt.execute(call("bad-theme.pptx", theme = "neon")) }
        Files.list(workspace.root).use {
            assertEquals(setOf("invalid.png", "oversized.png"), it.toList().map { path -> path.fileName.toString() }.toSet())
        }
    }

    @Test fun pptPolicyAllowsExactLocalCreationAndStillDeniesPaymentScreens() {
        assertEquals("doc_create_ppt", ppt.spec.name)
        assertEquals(ToolRisk.WRITE, ppt.risk)
        fun verdict(name: String, mode: ActionSafetyPolicy.ApprovalMode, screen: String? = null) =
            ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(name, ToolRisk.WRITE, screenPackage = screen, approvalMode = mode))

        for (mode in ActionSafetyPolicy.ApprovalMode.entries) {
            assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, verdict(ppt.spec.name, mode).tier)
            assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, verdict("doc_create_ppt_other", mode).tier)
            assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, verdict(ppt.spec.name, mode, "com.unionpay").tier)
        }
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, verdict("workspace_write", ActionSafetyPolicy.ApprovalMode.STRICT).tier)
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, verdict("workspace_write", ActionSafetyPolicy.ApprovalMode.BALANCED).tier)

        var screen: String? = null
        val executor = ActionExecutor(ToolRegistry(listOf(ppt)), ApprovalGate { error("Unexpected approval request") }, safetyPolicy = { tool, _ ->
            verdict(tool.spec.name, ActionSafetyPolicy.ApprovalMode.STRICT, screen)
        })
        val created = executor.execute("run", call("generated"))
        assertEquals(ToolStatus.OK, created.status)
        assertEquals("generated.pptx", created.deliverable?.relativePath)
        assertEquals(created.deliverable, OfficeDeliverable.fromJsonString(created.content))
        screen = "com.unionpay"
        val denied = executor.execute("run", call("denied"))
        assertEquals(ToolStatus.DENIED, denied.status)
        assertTrue(denied.content.contains("PAYMENT_HARD_DENIED"))
        assertNull(denied.deliverable)
        assertFalse(Files.exists(workspace.root.resolve("denied.pptx")))
    }

    @Test fun outlineFollowsPresentationOrderAndIgnoresUnreferencedSlides() {
        val parts = outlineParts("slides/./slide2.xml", "/ppt/slides/slide1.xml") + mapOf(
            "ppt/slides/slide1.xml" to slideXml("第二页"),
            "ppt/slides/slide2.xml" to slideXml("第一页"),
            "ppt/slides/slide3.xml" to slideXml("未引用"),
        )
        val outline = outline(writeArchive("order.pptx", parts))
        assertEquals(2, outline.getValue("slideCount").jsonPrimitive.int)
        assertFalse(outline.getValue("truncated").jsonPrimitive.boolean)
        val slides = outline.slideObjects()
        assertEquals(listOf(1, 2), slides.map { it.getValue("index").jsonPrimitive.int })
        assertEquals(listOf("第一页", "第二页"), slides.map { it.getValue("title").jsonPrimitive.content })
    }

    @Test fun outlineFlagsBoundedTableRows() {
        val rows = List(18) { listOf("条目 ${it + 1}", it + 1) }
        val path = output(ppt.execute(call("many-rows", listOf(tableSlide(rows)))), "many-rows.pptx")
        val outline = outline(path)
        assertTrue(outline.getValue("truncated").jsonPrimitive.boolean)
        assertEquals(1, outline.getValue("slideCount").jsonPrimitive.int)
        val expected = listOf(TABLE_HEADERS) + rows.map { row -> row.map { it.toString() } }
        assertEquals(expected.take(12), outline.slideObjects().single().tableRows())
    }

    @Test fun outlineRejectsMissingSlidesEscapingTargetsAndDocumentTypes() {
        val slidePart = "ppt/slides/slide1.xml"
        val parts = outlineParts("slides/slide1.xml")
        assertThrows(IllegalArgumentException::class.java) {
            PptOutlineExtractor.extract(writeArchive("missing-slide.pptx", parts))
        }
        val escaping = outlineParts("../../slide1.xml") + ("slide1.xml" to slideXml("第一页"))
        assertThrows(IllegalArgumentException::class.java) {
            PptOutlineExtractor.extract(writeArchive("escaping-target.pptx", escaping))
        }
        val withDoctype = parts + (slidePart to "<!DOCTYPE p:sld>${slideXml("第一页")}")
        val error = assertThrows(IllegalArgumentException::class.java) {
            PptOutlineExtractor.extract(writeArchive("doctype.pptx", withDoctype))
        }
        assertTrue(error.cause is SAXException)
    }

    @Test fun outlineRejectsExcessiveArchivePartsAndUncompressedSize() {
        val slidePart = "ppt/slides/slide1.xml"
        val page = slideXml("第一页")
        val parts = outlineParts("slides/slide1.xml") + (slidePart to page)
        val tooMany = writeArchive("too-many-parts.pptx", parts) {
            repeat(1024) { writePart("ppt/media/extra$it.png", byteArrayOf(0)) }
        }
        val tooLarge = writeArchive("too-large-expanded.pptx", parts) {
            putNextEntry(ZipEntry("ppt/media/padding.png"))
            val padding = ByteArray(1024 * 1024)
            repeat(65) { write(padding) }
            closeEntry()
        }
        val tooLargeXml = writeArchive("too-large-xml.pptx", parts + (slidePart to (" ".repeat(1024 * 1024) + page)))
        assertTrue(Files.size(tooLarge) < OfficeFiles.MAX_FILE_BYTES)
        for (path in listOf(tooMany, tooLarge, tooLargeXml)) {
            assertThrows(path.fileName.toString(), IllegalArgumentException::class.java) { PptOutlineExtractor.extract(path) }
        }
    }

    @Test fun buildsDeterministicPowerPointAndOutlineFixtures() {
        val pptx = fixtureDeck("rurea-r9.pptx")
        val outlineJson = PptOutlineExtractor.extract(pptx)
        val outline = Json.parseToJsonElement(outlineJson).jsonObject
        assertEquals(7, outline.getValue("slideCount").jsonPrimitive.int)
        assertFalse(outline.getValue("truncated").jsonPrimitive.boolean)
        val slides = outline.slideObjects()
        assertEquals((1..7).toList(), slides.map { it.getValue("index").jsonPrimitive.int })
        assertEquals(TITLES, slides.map { it.getValue("title").jsonPrimitive.content })
        assertEquals(COVER_NOTES, slides[0].getValue("notes").jsonPrimitive.content)
        assertEquals("", slides[1].getValue("notes").jsonPrimitive.content)
        assertEquals(TABLE_ROWS, slides[4].tableRows())
        assertEquals(listOf(0, 0, 0, 0, 0, 1, 0), slides.map { it.getValue("imageCount").jsonPrimitive.int })
        assertTrue(slides[5].getValue("items").jsonArray.any { it.jsonPrimitive.content == CAPTION })
        assertTrue(slides[2].getValue("items").jsonArray.any { it.jsonPrimitive.content.endsWith("稳定 & <可靠>") })

        val export = System.getenv("RUREA_R9_PPT_FIXTURES")?.takeIf { it.isNotBlank() }
        val outlineName = "rurea-r9-ppt-outline.json"
        if (export != null) {
            val directory = Files.createDirectories(Path.of(export))
            Files.copy(pptx, directory.resolve(pptx.fileName), REPLACE_EXISTING)
            Files.writeString(directory.resolve(outlineName), outlineJson, Charsets.UTF_8)
        } else {
            val directory = Path.of("../../tests/fixtures/r9")
            ZipFile(directory.resolve(pptx.fileName).toFile()).use { expected ->
                ZipFile(pptx.toFile()).use { actual ->
                    val parts = expected.entries().toList().map { it.name }.sorted()
                    assertEquals(parts, actual.entries().toList().map { it.name }.sorted())
                    for (part in parts) assertArrayEquals(part, expected.partBytes(part), actual.partBytes(part))
                }
            }
            assertArrayEquals(Files.readAllBytes(directory.resolve(outlineName)), outlineJson.toByteArray(Charsets.UTF_8))
        }
    }

    private fun call(path: String, slides: List<Map<String, Any?>> = listOf(COVER), theme: String? = null) =
        ToolCall("call", ppt.spec.name, buildMap {
            put("path", path)
            put("slides", slides)
            theme?.let { put("theme", it) }
        })

    private fun output(result: ToolOutput, path: String): Path {
        assertEquals(ToolStatus.OK, result.status)
        val file = OfficeFiles.resolve(workspace, path)
        val metadata = requireNotNull(result.deliverable)
        assertEquals(OfficeDeliverable(path, file.fileName.toString(), "pptx", Files.size(file), metadata.summary), metadata)
        assertEquals(metadata, OfficeDeliverable.fromJsonString(result.content))
        return file
    }

    private fun fixtureDeck(path: String): Path {
        Files.write(workspace.root.resolve("diagram.png"), PNG)
        val slides = listOf(
            COVER + ("footer" to "内部 & <仅限>"),
            slide("toc", TITLES[1], "items" to listOf("业务进展", "后续计划")),
            slide("bullets", TITLES[2], "items" to listOf("稳定 & <可靠>", "继续验证")),
            slide("two_column", TITLES[3],
                "left" to mapOf("title" to "当前方案", "items" to listOf("统一入口")),
                "right" to mapOf("title" to "下一步", "items" to listOf("扩大试点"))),
            tableSlide(TABLE_DATA),
            imageSlide("diagram.png"),
            slide("summary", TITLES[6], "items" to listOf("确认下一阶段目标")),
        )
        val relativePath = if (path.endsWith(".pptx")) path else "$path.pptx"
        return output(ppt.execute(call(path, slides)), relativePath)
    }

    private fun tableSlide(rows: List<List<Any>>) = slide("table", TITLES[4], "headers" to TABLE_HEADERS, "rows" to rows)

    private fun imageSlide(path: String) = slide("image_text", TITLES[5], "path" to path,
        "items" to listOf("图示展示架构"), "caption" to CAPTION)

    private fun assertImage(zip: ZipFile, xml: Map<String, Element>, source: String, slide: Element) {
        assertTrue(slide.textRuns().contains(CAPTION))
        assertTrue(slide.textRuns().any { it.endsWith("图示展示架构") })
        val picture = slide.elements(P, "pic").single()
        val embed = picture.elements(A, "blip").single().getAttributeNS(R, "embed")
        val relation = relationships(xml, source).getValue(embed)
        assertTrue(relation.isType("image"))
        val imageName = target(source, relation)
        val embedded = zip.partBytes(imageName)
        assertArrayEquals(PNG, embedded)
        val image = requireNotNull(ImageIO.read(embedded.inputStream()))
        assertEquals(8, image.width)
        assertEquals(4, image.height)
        val extent = picture.elements(A, "ext").single()
        val width = extent.getAttribute("cx").toDouble()
        val height = extent.getAttribute("cy").toDouble()
        assertTrue(width > 0 && height > 0)
        assertEquals(image.width.toDouble() / image.height, width / height, 0.00001)
        val pngType = xml.getValue("[Content_Types].xml").elements(CT, "Default")
            .single { it.getAttribute("Extension") == "png" }
        assertEquals("image/png", pngType.getAttribute("ContentType"))
    }

    private fun validatePackage(zip: ZipFile): Map<String, Element> {
        val parts = zip.entries().toList().filterNot { it.isDirectory }.map { it.name }
        assertEquals(parts.size, parts.toSet().size)
        assertTrue(parts.all { path -> path.split('/').none { it.isEmpty() || it == "." || it == ".." || '\\' in it } })
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }
        val xml = parts.filter { it.endsWith(".xml") || it.endsWith(".rels") }.associateWith { part ->
            zip.getInputStream(zip.getEntry(part)).use { factory.newDocumentBuilder().parse(it).documentElement }
        }
        val contentTypes = xml.getValue("[Content_Types].xml")
        assertEquals(CT, contentTypes.namespaceURI)
        assertEquals("Types", contentTypes.localName)
        val overrides = contentTypes.elements(CT, "Override").map { override ->
            val name = override.getAttribute("PartName")
            assertTrue(name.startsWith('/'))
            assertTrue("Unresolved type override $name", name.removePrefix("/") in parts)
            assertTrue(override.getAttribute("ContentType").isNotBlank())
            name.removePrefix("/")
        }
        val defaults = contentTypes.elements(CT, "Default").map { it.getAttribute("Extension") }
        assertTrue(parts.filterNot { it == "[Content_Types].xml" }.all { it in overrides || it.substringAfterLast('.') in defaults })
        for ((part, document) in xml.filterKeys { it.endsWith(".rels") }) {
            assertEquals(PR, document.namespaceURI)
            assertEquals("Relationships", document.localName)
            val source = if (part == "_rels/.rels") "" else {
                part.replace("_rels/", "").removeSuffix(".rels").also {
                    assertTrue("Missing relationship source $it", it in parts)
                }
            }
            val relations = document.elements(PR, "Relationship")
            val ids = relations.map { it.getAttribute("Id") }
            assertTrue(ids.all(String::isNotBlank))
            assertEquals("Relationship IDs in $part", ids.size, ids.toSet().size)
            for (relation in relations) {
                val destination = target(source, relation)
                assertTrue("Unresolved relationship $part → $destination", destination in parts)
            }
        }
        return xml
    }

    private fun target(source: String, relationship: Element): String {
        assertFalse(relationship.getAttribute("TargetMode").equals("External", ignoreCase = true))
        val target = URI.create(relationship.getAttribute("Target"))
        assertNull(target.scheme)
        assertNull(target.rawAuthority)
        assertNull(target.rawQuery)
        assertNull(target.rawFragment)
        assertFalse(target.rawPath.contains(Regex("(?i)%2f|%5c")))
        val resolved = URI.create("/$source").resolve(target).normalize().path.removePrefix("/")
        assertTrue("Invalid relationship target $target in $source", resolved.split('/').none {
            it.isEmpty() || it == "." || it == ".." || '\\' in it
        })
        return resolved
    }

    private fun relationships(xml: Map<String, Element>, source: String): Map<String, Element> {
        val prefix = source.substringBeforeLast('/', "").let { if (it.isEmpty()) "" else "$it/" }
        val part = "$prefix" + "_rels/${source.substringAfterLast('/')}.rels"
        return xml.getValue(part).elements(PR, "Relationship").associateBy { it.getAttribute("Id") }
    }

    private fun Element.elements(namespace: String, localName: String): List<Element> =
        getElementsByTagNameNS(namespace, localName).let { nodes -> (0 until nodes.length).map { nodes.item(it) as Element } }

    private fun Element.isType(type: String) = getAttribute("Type") == "$R/$type"
    private fun Element.textRuns() = elements(A, "t").map { it.textContent }
    private fun shapeWithText(slide: Element, text: String) = slide.elements(P, "sp").single { text in it.textRuns() }
    private fun ZipFile.partBytes(name: String) = getInputStream(requireNotNull(getEntry(name)) { "Missing part $name" }).use { it.readBytes() }

    private fun outline(path: Path) = Json.parseToJsonElement(PptOutlineExtractor.extract(path)).jsonObject
    private fun JsonObject.slideObjects() = getValue("slides").jsonArray.map { it.jsonObject }
    private fun JsonObject.tableRows() = getValue("tableRows").jsonArray.map { row -> row.jsonArray.map { it.jsonPrimitive.content } }

    private fun writeArchive(name: String, parts: Map<String, String>, extra: ZipOutputStream.() -> Unit = {}): Path {
        val path = workspace.root.resolve(name)
        ZipOutputStream(Files.newOutputStream(path)).use { zip ->
            for ((part, xml) in parts) zip.writePart(part, xml.toByteArray(Charsets.UTF_8))
            zip.extra()
        }
        return path
    }

    private fun ZipOutputStream.writePart(name: String, bytes: ByteArray) {
        putNextEntry(ZipEntry(name))
        write(bytes)
        closeEntry()
    }

    private fun outlineParts(vararg targets: String): Map<String, String> {
        val ids = targets.indices.joinToString("") { """<p:sldId id="${256 + it}" r:id="rId${it + 1}"/>""" }
        val rels = targets.mapIndexed { i, target ->
            """<Relationship Id="rId${i + 1}" Type="$R/slide" Target="$target"/>"""
        }.joinToString("")
        return linkedMapOf(
            "[Content_Types].xml" to """<Types xmlns="$CT">
                <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                <Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
                <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
                </Types>""".trimIndent(),
            "_rels/.rels" to """<Relationships xmlns="$PR"><Relationship Id="rId1" Type="$R/officeDocument" Target="ppt/presentation.xml"/></Relationships>""",
            "ppt/presentation.xml" to """<p:presentation xmlns:p="$P" xmlns:r="$R"><p:sldIdLst>$ids</p:sldIdLst></p:presentation>""",
            "ppt/_rels/presentation.xml.rels" to """<Relationships xmlns="$PR">$rels</Relationships>""",
        )
    }

    private fun slideXml(title: String) = """
        <p:sld xmlns:p="$P" xmlns:a="$A"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>$title</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>
    """.trimIndent()

    private companion object {
        const val P = "http://schemas.openxmlformats.org/presentationml/2006/main"
        const val A = "http://schemas.openxmlformats.org/drawingml/2006/main"
        const val R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        const val PR = "http://schemas.openxmlformats.org/package/2006/relationships"
        const val CT = "http://schemas.openxmlformats.org/package/2006/content-types"
        const val COVER_NOTES = "开场提示\n欢迎大家"
        const val CAPTION = "架构示意 & <简图>"
        val TITLES = listOf("Rurea 演示 & <计划>", "目录", "业务要点", "方案比较", "预算表", "架构图", "总结")
        val TABLE_HEADERS = listOf("项目", "金额")
        val TABLE_DATA = listOf(listOf("云服务", 120), listOf("维护 & <升级>", 80))
        val TABLE_ROWS = listOf(TABLE_HEADERS) + TABLE_DATA.map { row -> row.map { it.toString() } }
        val PNG: ByteArray = Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAMUlEQVR4nGPglrfilrfSb3ir3/A2u2pCdtWEr99/ff3+iwFTCKKUAVMIopQBUwiiFADmYzLZz9PN2wAAAABJRU5ErkJggg==",
        )
        val COVER = slide("cover", TITLES[0], "subtitle" to "季度回顾", "author" to "林 & 王",
            "date" to "2026-11-27", "notes" to COVER_NOTES)

        fun slide(layout: String, title: String, vararg fields: Pair<String, Any?>): Map<String, Any?> =
            mapOf("layout" to layout, "title" to title, *fields)
    }
}
