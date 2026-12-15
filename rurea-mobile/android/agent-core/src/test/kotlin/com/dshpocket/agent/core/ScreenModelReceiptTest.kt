package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ScreenModelReceiptTest {
    private fun page(offset: Int) = buildJsonObject {
        put("screenId", 7)
        put("displayId", 2)
        put("windowId", 4)
        put("locked", false)
        put("sensitive", false)
        put("offset", offset)
        put("treeQuality", "mixed")
        put("truncated", true)
        put("textStatus", "partial")
        put("ocrLines", buildJsonArray { repeat(100) { add("可见内容".repeat(20)) } })
        put("elements", buildJsonArray {
            repeat(120) { index -> add(buildJsonObject {
                put("id", "n" + index)
                put("path", "w4/0/" + index)
                put("bounds", buildJsonArray { add(0); add(index); add(100); add(index + 1) })
                put("enabled", true)
                put("masked", index == 1)
                put("text", when (index) {
                    1 -> "PRIVATE"
                    119 -> "下一页 次へ التالي"
                    else -> "测试📱Проверка".repeat(80)
                })
            }) }
        })
    }

    @Test fun denseScreenIsPageableAndLastActionIsAddressable() {
        val visited = mutableSetOf<String>()
        var offset = 0
        do {
            val result = ScreenModelReceipt.project("phone_screen", page(offset).toString(), 16000)!!
            assertTrue(result.length <= 16000 && "PRIVATE" !in result)
            val body = Json.parseToJsonElement(result).jsonObject
            assertEquals(JsonPrimitive(true), body["modelTruncated"])
            assertEquals(JsonPrimitive("partial"), body["textStatus"])
            val nodes = body.getValue("elements").jsonArray.map { it.jsonArray }
            val target = nodes.single { it[2] == JsonPrimitive("下一页 次へ التالي") }
            assertEquals(JsonPrimitive("n119"), target[0])
            assertEquals(JsonPrimitive("w4/0/119"), target[1])
            assertEquals("[0,119,100,120]", target.last().toString())
            visited.addAll(nodes.map { it[0].jsonPrimitive.content })
            val next = body["nextOffset"]?.jsonPrimitive?.int ?: break
            assertTrue(next > offset)
            offset = next
        } while (true)
        assertEquals(120, visited.size)
    }

    @Test fun pressureKeepsValidReceiptsAndSafetyMetadata() {
        val raw = page(0)
        val first = ScreenModelReceipt.project("phone_screen", raw.toString(), 16000)!!
        val tool = AgentMessage.Tool("id", "phone_screen", first)
        val (messages, report) = ContextCompactor.compactForRequest(listOf(tool), ContextBudget(2048))
        assertTrue(report.applied)
        val shrunk = Json.parseToJsonElement((messages.single() as AgentMessage.Tool).content).jsonObject
        for (key in listOf("locked", "windowId", "displayId", "sensitive", "treeQuality", "truncated")) {
            assertEquals(raw[key], shrunk[key])
        }
        val blocked = JsonObject(raw + ("locked" to JsonPrimitive(true)))
        val receipt = ScreenModelReceipt.project("phone_screen", blocked.toString(), 16000)!!
        assertFalse("elements" in receipt || "ocrLines" in receipt)
        assertNull(ScreenModelReceipt.project("workspace_read", raw.toString(), 16000))
    }
}
