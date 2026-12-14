package com.dshpocket.agent

import android.Manifest.permission
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.PhoneDataPolicy as Policy
import com.dshpocket.agent.core.SoulPersonaPolicy
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.Workspace
import org.json.JSONArray
import org.json.JSONObject

internal class PhoneDataTool(
    override val spec: ToolSpec,
    override val risk: ToolRisk,
    private val data: AndroidPhoneData,
    private val permissions: List<String>,
    private val operation: (Map<String, Any?>) -> (() -> JSONObject),
) : AgentTool {
    private fun denied(code: String, message: String, missing: List<String> = emptyList()) = ToolOutput(ToolStatus.DENIED,
        JSONObject().put("code", code).put("message", message).put("missing", JSONArray(missing)).toString())

    private fun permissionError(missing: List<String>) = denied("PHONE_DATA_PERMISSION_REQUIRED",
        "请在 Rurea 设置 → 手机操作与后台副屏 → 手机数据权限中授权后重试。", missing)

    private fun checked(call: ToolCall, execute: Boolean): ToolOutput? = try {
        val run = operation(call.arguments)
        val missing = data.missing(permissions)
        when {
            missing.isNotEmpty() -> permissionError(missing)
            execute -> ToolOutput(ToolStatus.OK, run().toString())
            else -> null
        }
    } catch (error: SecurityException) {
        permissionError(data.missing(permissions))
    } catch (error: IllegalArgumentException) {
        val message = error.message.orEmpty()
        denied(if (message.startsWith(SoulPersonaPolicy.RESERVED)) SoulPersonaPolicy.RESERVED else "INVALID_PHONE_DATA_ARGUMENT", message)
    } catch (error: Exception) {
        ToolOutput(ToolStatus.ERROR, JSONObject().put("code", "PHONE_DATA_UNAVAILABLE").put("message", error.message.orEmpty()).toString())
    }

    fun preflight(call: ToolCall) = checked(call, false)
    override fun execute(call: ToolCall) = checkNotNull(checked(call, true))
}

internal fun phoneDataTools(data: AndroidPhoneData, workspace: Workspace): List<AgentTool> {
    fun tool(name: String, description: String, risk: ToolRisk, permissions: List<String>, fields: Map<String, String>,
             required: List<String> = emptyList(), operation: (Map<String, Any?>) -> (() -> JSONObject)): AgentTool {
        val spec = ToolSpec(name, description, mapOf("type" to "object", "properties" to fields.mapValues { mapOf("type" to it.value) },
            "additionalProperties" to false, "required" to required))
        return PhoneDataTool(spec, risk, data, permissions) { args ->
            require(fields.keys.containsAll(args.keys)) { "unknown phone data argument" }
            operation(args)
        }
    }
    return listOf(
        tool("phone_calendar_list", "Read local events in [startMs,endMs), epoch milliseconds. Defaults to next 7 days, maximum 90 days and 50 events.",
            ToolRisk.READ, listOf(permission.READ_CALENDAR), mapOf("startMs" to "integer", "endMs" to "integer", "limit" to "integer")) { args ->
            val window = Policy.window(args, System.currentTimeMillis())
            return@tool { data.calendar(window) }
        },
        tool("phone_calendar_create", "Create one local calendar event after approval. Use epoch milliseconds, title (max 200), optional location (max 500).",
            ToolRisk.WRITE, listOf(permission.READ_CALENDAR, permission.WRITE_CALENDAR), mapOf("title" to "string", "startMs" to "integer",
                "endMs" to "integer", "location" to "string"), listOf("title", "startMs", "endMs")) { args ->
            val event = Policy.event(args)
            return@tool { data.create(event) }
        },
        tool("phone_contacts_search", "Search phone contacts by nonblank name or phone number. Maximum 15 matching contacts.",
            ToolRisk.READ, listOf(permission.READ_CONTACTS), mapOf("keyword" to "string", "limit" to "integer"), listOf("keyword")) { args ->
            val search = Policy.search(args)
            return@tool { data.contacts(search) }
        },
        tool("phone_gallery_list", "List up to 20 recent images, newest first. Optional exact album and sinceMs (epoch milliseconds, default last 30 days).",
            ToolRisk.READ, listOf(data.imagePermission), mapOf("album" to "string", "sinceMs" to "integer", "limit" to "integer")) { args ->
            val gallery = Policy.gallery(args, System.currentTimeMillis())
            return@tool { data.gallery(gallery) }
        },
        tool("phone_gallery_copy_to_workspace", "Copy one listed imageId into a new relative workspace path. Maximum 20 MiB.",
            ToolRisk.WRITE, listOf(data.imagePermission), mapOf("imageId" to "integer", "path" to "string"), listOf("imageId", "path")) { args ->
            Policy.imageId(args)
            Policy.destination(workspace, args)
            return@tool { data.copy(workspace, args) }
        },
    )
}
