package com.dshpocket.agent

import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import org.json.JSONObject

internal class ScheduleTaskTool(private val manage: (String, JSONObject) -> JSONObject) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "schedule_task",
        description = "List, create, pause, resume or delete a schedule in this conversation. At each window, an unattended run works on the goal and returns the result here. Fixed notification reminders can use kind=reminder. Conditional tasks check one workspace file or public HTTPS endpoint before executing. Choose a clear title and goal. Show the returned nextRunAt to the user in local time.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "op" to mapOf("type" to "string", "enum" to listOf("list", "create", "pause", "resume", "delete")),
                "id" to mapOf("type" to "string", "description" to "Existing plan ID for pause, resume or delete"),
                "title" to mapOf("type" to "string"),
                "goal" to mapOf("type" to "string"),
                "kind" to mapOf("type" to "string", "enum" to listOf("task", "reminder")),
                "schedule" to mapOf("type" to "object", "properties" to mapOf(
                    "type" to mapOf("type" to "string", "enum" to listOf("once", "daily", "weekly", "interval")),
                    "at" to mapOf("type" to "integer", "description" to "Once: future Unix epoch milliseconds"),
                    "delaySeconds" to mapOf("type" to "integer", "description" to "Once: 5–604800 seconds from now, instead of at"),
                    "time" to mapOf("type" to "string", "description" to "Daily or weekly: local HH:mm"),
                    "zone" to mapOf("type" to "string", "description" to "Optional IANA time zone. Default: current device time zone"),
                    "weekdays" to mapOf("type" to "array", "items" to mapOf("type" to "integer"), "description" to "Weekly: ISO weekdays 1 (Monday) to 7 (Sunday)"),
                    "intervalMinutes" to mapOf("type" to "integer", "description" to "Interval: minimum 15 minutes"),
                ), "required" to listOf("type")),
                "condition" to mapOf("type" to "object", "properties" to mapOf(
                    "workspacePath" to mapOf("type" to "string"),
                    "publicUrl" to mapOf("type" to "string", "description" to "Public HTTPS endpoint, instead of workspacePath. Requires automatic web access."),
                    "jsonField" to mapOf("type" to "string", "description" to "Dot-separated JSON path, for example current.precipitation"),
                    "operator" to mapOf("type" to "string", "enum" to listOf("above", "below", "contains", "changed")),
                    "operand" to mapOf("type" to "string", "description" to "Threshold or keyword. Omit for changed"),
                    "cooldownMinutes" to mapOf("type" to "integer"),
                    "maxNotificationsPerDay" to mapOf("type" to "integer"),
                ), "required" to listOf("operator")),
            ),
            "required" to listOf("op"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val args = JSONObject(call.arguments)
        val op = args.optString("op")
        if (op !in setOf("list", "create", "pause", "resume", "delete")) {
            return ToolOutput(ToolStatus.ERROR, "INVALID_SCHEDULE_OPERATION")
        }
        return ToolOutput(ToolStatus.OK, manage(op, args).toString())
    }
}
