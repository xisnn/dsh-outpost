package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test
import java.util.Base64
import javax.imageio.ImageIO

class ModelCapabilityProbeTest {
    private val palette = mapOf(0xe53935 to "red", 0x194ad8 to "blue", 0x168535 to "green", 0xffdf00 to "yellow", 0x151515 to "black", 0xffffff to "white")
    private fun exercise(vision: Boolean = true, tools: Boolean = true, timeout: Boolean = false, malformed: Boolean = false): ModelCapabilityProbe.Result {
        val requests = mutableListOf<ModelRequest>()
        val result = ModelCapabilityProbe.run(object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                requests += request
                val user = request.messages.single() as AgentMessage.User
                if (timeout) return ModelReply.Failure("model-transport", "read timed out")
                if (user.images.isNotEmpty()) {
                    if (!vision) return ModelReply.Failure("http-415", "unsupported input")
                    val part = user.images.single(); assertEquals("image/png", part.mimeType)
                    val image = ImageIO.read(Base64.getDecoder().decode(part.base64Data).inputStream())
                    val answer = (0..2).map { palette.getValue(image.getRGB((it*2+1)*image.width/6, image.height/2) and 0xffffff) }
                    assertEquals(3,answer.distinct().size);assertTrue(answer.none { it in user.text.lowercase().split(' ') })
                    return ModelReply.Text(if (malformed) "OK" else answer.joinToString(", "))
                }
                if (request.tools.isNotEmpty()) {
                    val spec = request.tools.single(); assertEquals(listOf("code"), spec.parameters["required"])
                    if (!tools) return ModelReply.Text("I cannot use tools")
                    val code = user.text.substringAfterLast(' ')
                    return ModelReply.Calls(listOf(ToolCall("sample",spec.name,mapOf("code" to if (malformed) "wrong" else code))))
                }
                return ModelReply.Text("OK")
            }
        })
        assertEquals(if (timeout) 1 else 3,requests.size)
        return result
    }
    @Test fun identifiesPixelsAndValidatesArguments() { val r=exercise();assertTrue(r.connected);assertEquals(ModelCapabilityProbe.Status.SUPPORTED,r.vision);assertEquals(r.vision,r.tools) }
    @Test fun rejectedImageStillTestsTools() { val r=exercise(vision=false);assertEquals(ModelCapabilityProbe.Status.UNSUPPORTED,r.vision);assertEquals(ModelCapabilityProbe.Status.SUPPORTED,r.tools) }
    @Test fun textCannotStandInForToolCall() { val r=exercise(tools=false);assertEquals(ModelCapabilityProbe.Status.UNSUPPORTED,r.tools);assertEquals(ModelCapabilityProbe.Status.SUPPORTED,r.vision) }
    @Test fun timeoutLeavesBothUnconfirmed() { val r=exercise(timeout=true);assertFalse(r.connected);assertEquals("timeout",r.error);assertEquals(ModelCapabilityProbe.Status.UNKNOWN,r.tools);assertEquals(r.tools,r.vision) }
    @Test fun wrongAnswerAndArgumentsFailSeparately() { val r=exercise(malformed=true);assertEquals(ModelCapabilityProbe.Status.UNSUPPORTED,r.tools);assertEquals(r.tools,r.vision) }
}
