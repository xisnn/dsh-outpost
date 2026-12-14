package com.dshpocket.agent

import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.PhoneGesture
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.AgentTouchTelemetry
import com.dshpocket.agent.core.TouchFeedbackKind

internal class PhoneGestureTool(private val screenOutput: (String) -> ToolOutput) : AgentTool {
    private var prepared: Pair<ToolCall, OutpostAccessibilityService.GestureBinding>? = null
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec("phone_gesture", "Long-press or drag on the freshly observed active display. " +
        "Use element IDs or normalized coordinates. Requires user approval.", mapOf(
        "type" to "object",
        "required" to listOf("action", "durationMs"),
        "additionalProperties" to false,
        "properties" to buildMap {
            put("action", mapOf("type" to "string", "enum" to listOf("long_press", "drag")))
            put("durationMs", mapOf("type" to "integer", "description" to "400..2000 for long_press or 250..1500 for drag"))
            for (name in listOf("id", "fromId", "toId")) put(name, mapOf("type" to "string"))
            for (name in listOf("x", "y", "fromX", "fromY", "toX", "toY")) {
                put(name, mapOf("type" to "number", "minimum" to 0, "maximum" to 1))
            }
        },
    ))

    fun prepare(call: ToolCall): ToolOutput? {
        prepared = null
        val gesture = try {
            PhoneGesture.parse(call.arguments)
        } catch (error: IllegalArgumentException) {
            return ToolOutput(ToolStatus.ERROR, "INVALID_GESTURE: ${error.message}")
        }
        val service = OutpostAccessibilityService.instance ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        val binding = service.gestureBinding(gesture, PhoneBridge.currentDisplayId())
        return failure(binding) ?: run { prepared = call to binding; null }
    }

    private fun failure(binding: OutpostAccessibilityService.GestureBinding): ToolOutput? {
        val denial = binding.verdict?.takeIf { it.tier == ActionSafetyPolicy.Tier.HARD_DENY }
        if (denial != null) return ToolOutput(ToolStatus.DENIED, "${denial.code}: ${denial.reason}")
        return binding.error?.let { ToolOutput(ToolStatus.ERROR, it) }
    }

    fun verdict(call: ToolCall): ActionSafetyPolicy.Verdict? = prepared?.takeIf { it.first == call }?.second?.verdict

    override fun execute(call: ToolCall): ToolOutput {
        val bound = prepared?.takeIf { it.first == call }?.second ?: return ToolOutput(ToolStatus.ERROR, "STALE_SCREEN")
        prepared = null
        val service = OutpostAccessibilityService.instance ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        val current = service.gestureBinding(PhoneGesture.parse(call.arguments), bound.displayId)
        failure(current)?.let { return it }
        if (current != bound) return ToolOutput(ToolStatus.ERROR, "STALE_SCREEN")
        val result = PhoneBridge.gesture(current.displayId, checkNotNull(current.touch))
        if (result == "OK_GESTURE") {
            val touch = checkNotNull(current.touch)
            val service = OutpostAccessibilityService.instance
            service?.resolveDisplaySize(current.displayId)?.let { (width, height) ->
                AgentTouchFeedbackBridge.record(AgentTouchTelemetry.record(
                    if (touch.longPress) TouchFeedbackKind.LONG_PRESS else TouchFeedbackKind.DRAG,
                    current.displayId, touch.start.x, touch.start.y, width, height,
                    toX = touch.end.x, toY = touch.end.y,
                    label = if (touch.longPress) "长按" else "拖拽"))
            }
        }
        return if (result == "OK_GESTURE") screenOutput(result) else ToolOutput(ToolStatus.ERROR, result)
    }
}
