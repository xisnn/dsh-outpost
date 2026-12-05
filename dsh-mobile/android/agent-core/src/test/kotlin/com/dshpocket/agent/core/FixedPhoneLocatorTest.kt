package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import javax.imageio.ImageIO

class FixedPhoneLocatorTest {
    @Test fun scoresTargetsAgainstThePairedFrameAndClassifiesAbstentions() {
        val fixtures = File("../../tests/fixtures/r272")
        val data = Json.parseToJsonElement(File(fixtures,"samples.json").readText()).jsonObject
        val scenes = data.getValue("scenes").jsonObject
        fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
        var targets = 0; var hits = 0; var abstentions = 0
        val results = buildJsonArray {
            for (sample in data.getValue("cases").jsonArray.map { it.jsonObject }) {
                val scene = scenes.getValue(sample.text("scene")).jsonObject
                val file = File(fixtures,scene.text("image")); val image = ImageIO.read(file)
                assertEquals(scene.text("sha256"), MessageDigest.getInstance("SHA-256").digest(file.readBytes()).joinToString("") { "%02x".format(it) })
                val capturedTree = scene["tree"]?.jsonPrimitive?.content
                val elements = if (capturedTree == null) scene.getValue("nodes").jsonArray
                    else Json.parseToJsonElement(File(fixtures, capturedTree).readText()).jsonArray
                val nodes = elements.map { it.jsonObject }.filter { it["role"]?.jsonPrimitive?.content in setOf(null, "button") }
                val title = scene["title"]?.jsonPrimitive?.content ?: "Offline guide"
                val page = RoutePage(StepScreen("fixture",2,1,"fixed",listOf(title),true),nodes.map { n -> RouteControl(
                    n.text("id"),n.text("resource"),n.getValue("labels").jsonArray.map { it.jsonPrimitive.content },false,true) },null,scene.getValue("obscured").jsonPrimitive.boolean)
                val rule = PlaybookRule.parse(mapOf("name" to "read", "startCondition" to title, "target" to sample.text("target"),
                    "resourceId" to sample.text("resource"), "context" to sample.text("context"), "postCheck" to "Read"))
                val matches = page.target(rule,false)
                val predicted = page.unsafe(2) ?: when(matches.size) { 0 -> "TARGET_NOT_FOUND"; 1 -> "located"; else -> "AMBIGUOUS_TARGET" }
                val expected = sample.getValue("expected")
                val passed = if (expected is JsonArray) {
                    targets++
                    val point = matches.singleOrNull()?.let { match -> nodes.single { it.text("id") == match.id }.getValue("center").jsonArray.map { it.jsonPrimitive.int } }
                    val box = expected.map { it.jsonPrimitive.int }
                    assertTrue(box[0] in 0..box[2] && box[2] < image.width && box[1] in 0..box[3] && box[3] < image.height)
                    val reference = image.getRGB(box[0], box[1])
                    val visible = (box[1]..box[3] step 2).any { y -> (box[0]..box[2] step 2).any { x -> image.getRGB(x, y) != reference } }
                    val hit = predicted == "located" && visible && point != null && point[0] in box[0]..box[2] && point[1] in box[1]..box[3]
                    if (hit) hits++; hit
                } else (predicted == expected.jsonPrimitive.content).also { if (it) abstentions++ }
                add(buildJsonObject { put("case",sample.text("name"));put("outcome",predicted);put("passed",passed) })
            }
        }
        val report = buildJsonObject { put("targets",targets);put("correctTargets",hits);put("correctAbstentions",abstentions);put("cases",results) }
        val file = File("build/reports/r272-localization.json");file.parentFile.mkdirs();file.writeText(report.toString())
        assertTrue(report.toString(),results.all { it.jsonObject.getValue("passed").jsonPrimitive.boolean })
    }
}
