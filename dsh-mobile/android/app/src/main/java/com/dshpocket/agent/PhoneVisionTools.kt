package com.dshpocket.agent

import android.util.Base64
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.ModelReply
import com.dshpocket.agent.core.ModelRequest
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.VisionRoles
import org.json.JSONObject

/**
 * R27.13 vision roles as phone tools.
 *
 * Both roles are answered by the model that can see, with no tools attached,
 * and neither ever receives a protected or payment screen. The image is
 * captured by this call, never by a timer.
 */
internal class PhoneVisionTools(
    private val screenshot: PhoneScreenshotTool,
    private val vision: (ModelRequest) -> ModelReply,
) {

    fun all(): List<AgentTool> = listOf(
        RoleTool(screenshot, vision, VisionRoles.Role.DESCRIBE),
        RoleTool(screenshot, vision, VisionRoles.Role.LOCATE),
        RoleTool(screenshot, vision, VisionRoles.Role.CONFIRM),
    )
}

private class RoleTool(
    private val screenshot: PhoneScreenshotTool,
    private val vision: (ModelRequest) -> ModelReply,
    private val role: VisionRoles.Role,
) : AgentTool {

    override val risk = ToolRisk.READ

    override val spec: ToolSpec = when (role) {
        VisionRoles.Role.DESCRIBE -> ToolSpec(
            name = "phone_describe",
            description = "Ask the vision model to describe the current screen in four fixed sections " +
                "(screen, interactive elements with 0-999 coordinates, notable, task clues). " +
                "It only describes; it never advises. Use it when the element tree is not good enough. " +
                "Never call it after every action.",
            parameters = mapOf("type" to "object", "properties" to emptyMap<String, Any?>()),
        )
        VisionRoles.Role.LOCATE -> ToolSpec(
            name = "phone_locate",
            description = "Ask the vision model to find one element on the current screen and return its " +
                "box in 0-1000 coordinates plus the text it actually read there, or null when the element " +
                "is absent or ambiguous. Use it only when the target is missing from phone_screen.",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf("target" to mapOf("type" to "string", "description" to "What to find, in plain words.")),
                "required" to listOf("target"),
            ),
        )
        VisionRoles.Role.CONFIRM -> ToolSpec(
            name = "phone_confirm",
            description = "Ask the vision model whether the element at the given box is the target. " +
                "Answers yes or no only. Use it to check a target before acting on a located box.",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "target" to mapOf("type" to "string"),
                    "box" to mapOf("type" to "array", "description" to "[left, top, right, bottom] from 0 to 1000 on the current screen. Confirmation never authorizes a tap.", "items" to mapOf("type" to "integer")),
                ),
                "required" to listOf("target", "box"),
            ),
        )
    }

    override fun execute(call: ToolCall): ToolOutput {
        val target = (call.arguments["target"] as? String).orEmpty().trim()
        if (role != VisionRoles.Role.DESCRIBE && (target.isEmpty() || target.length > 500)) {
            return ToolOutput(ToolStatus.ERROR, "INVALID_TARGET")
        }
        val box = if (role == VisionRoles.Role.CONFIRM) VisionRoles.confirmationBox(call.arguments["box"])
            ?: return ToolOutput(ToolStatus.ERROR, "INVALID_BOX") else null
        return screenshot.withCapture(true) { screen, shot, visible, validate ->
            val bytes = if (box == null) shot.jpegBytes else SomScreenshotRenderer.confirm(shot, screen, visible, box)
            if (bytes == null) return@withCapture ToolOutput(ToolStatus.DENIED, "VISION_FRAME_UNVERIFIABLE")
            val image = ModelImagePart("image/jpeg", Base64.encodeToString(bytes, Base64.NO_WRAP))
            validate()?.let { return@withCapture it }
            val reply = runCatching { vision(VisionRoles.request(role, image, target)) }.getOrNull()
            validate()?.let { return@withCapture it }
            if (reply !is ModelReply.Text) return@withCapture ToolOutput(ToolStatus.ERROR, "VISION_FAILED")
            receipt(reply.text, target, box)
        }
    }

    private fun receipt(text: String, target: String, box: List<Int>?): ToolOutput {
        val receipt = when (role) {
            VisionRoles.Role.DESCRIBE -> {
                val parsed = VisionRoles.parseDescribe(text)
                JSONObject()
                    .put("role", "describe")
                    .put("wellFormed", parsed.wellFormed)
                    .put("screen", parsed.screen)
                    .put("interactive", org.json.JSONArray(parsed.interactive))
                    .put("notable", parsed.notable)
                    .put("clues", org.json.JSONArray(parsed.clues))
                    .toString()
            }
            VisionRoles.Role.LOCATE -> VisionRoles.locateReceipt(target, VisionRoles.parseLocate(text)).toString()
            VisionRoles.Role.CONFIRM -> {
                val answer = VisionRoles.parseConfirm(text)
                JSONObject()
                    .put("role", "confirm")
                    .put("box", org.json.JSONArray(requireNotNull(box)))
                    .put("authorizesAction", false)
                    .put("target", target)
                    .put("answer", answer?.toString() ?: "unknown")
                    .toString()
            }
        }
        return ToolOutput(ToolStatus.OK, receipt)
    }
}
