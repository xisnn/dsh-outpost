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
    private val context: android.content.Context,
    private val vision: (ModelRequest) -> ModelReply,
) {

    fun all(): List<AgentTool> = listOf(
        RoleTool(context, vision, VisionRoles.Role.DESCRIBE),
        RoleTool(context, vision, VisionRoles.Role.LOCATE),
        RoleTool(context, vision, VisionRoles.Role.CONFIRM),
    )
}

private class RoleTool(
    private val context: android.content.Context,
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
                    "box" to mapOf("type" to "array", "items" to mapOf("type" to "integer")),
                ),
                "required" to listOf("target", "box"),
            ),
        )
    }

    override fun execute(call: ToolCall): ToolOutput {
        val screen = PhoneBridge.stableSnapshot()
        val denial = VisionRoles.denialFor(
            packageName = screen.packageName,
            sensitive = screen.sensitive,
            sensitiveReason = screen.sensitiveReason,
            hasPasswordNode = screen.elements.any { it.isPassword },
            locked = screen.locked,
        )
        if (denial != null) return ToolOutput(ToolStatus.DENIED, "$denial: this screen is never shown to the vision model")
        if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
        val service = OutpostAccessibilityService.instance
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        val captured = PhoneBridge.captureScreenshot(context, recordCoordinates = false)
        val bytes = captured.jpegBytes ?: return ToolOutput(ToolStatus.ERROR, captured.error ?: "SCREENSHOT_EMPTY")
        val image = ModelImagePart("image/jpeg", Base64.encodeToString(bytes, Base64.NO_WRAP))
        val target = (call.arguments["target"] as? String).orEmpty()
        if (role != VisionRoles.Role.DESCRIBE && target.isBlank()) {
            return ToolOutput(ToolStatus.ERROR, "TARGET_REQUIRED: say what to look for")
        }
        val reply = runCatching { vision(VisionRoles.request(role, image, target)) }.getOrNull()
            ?: return ToolOutput(ToolStatus.ERROR, "VISION_UNAVAILABLE: the vision model did not answer")
        if (reply is ModelReply.Failure) return ToolOutput(ToolStatus.ERROR, "VISION_FAILED: " + reply.code)
        val text = (reply as? ModelReply.Text)?.text.orEmpty()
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
                    .put("target", target)
                    .put("answer", answer?.toString() ?: "unknown")
                    .toString()
            }
        }
        return ToolOutput(ToolStatus.OK, receipt)
    }
}