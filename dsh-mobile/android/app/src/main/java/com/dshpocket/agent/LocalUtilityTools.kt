package com.dshpocket.agent

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.LocalActionUrlPolicy
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Standalone mobile utility tools that work without a paired PC or accessibility focus:
 * - Read-only: phone_device_info, phone_clipboard_read, memory_search
 * - Local writes (autonomous in Balanced/Full Access, approval-gated in Strict): phone_clipboard_write, phone_remind, memory_save
 * - Approval-gated outbound: phone_open_url, phone_share
 */
class LocalUtilityTools(
    private val app: Context,
    private val memory: AgentMemoryStore,
    private val reminders: AgentReminderStore,
    private val project: String? = null,
) {
    private val tools: List<AgentTool> = listOf(
        PhoneDeviceInfoTool(),
        PhoneClipboardReadTool(),
        PhoneClipboardWriteTool(),
        PhoneOpenUrlTool(),
        PhoneShareTool(),
        PhoneRemindTool(),
        MemorySearchTool(),
        MemorySaveTool(),
    )

    fun all(): List<AgentTool> = tools

    fun runDirect(toolName: String, arguments: Map<String, Any?>): JSONObject {
        val cleanName = toolName.trim()
        if (cleanName !in DIRECT_ALLOWED_TOOLS) {
            return JSONObject()
                .put("ok", false)
                .put("toolName", cleanName)
                .put("status", ToolStatus.DENIED.name)
                .put("content", "Tool $cleanName is not permitted for offline direct run")
                .put("latencyMs", 0L)
        }
        val tool = tools.firstOrNull { it.spec.name == cleanName }
            ?: return JSONObject()
                .put("ok", false)
                .put("toolName", cleanName)
                .put("status", ToolStatus.ERROR.name)
                .put("content", "Unknown local tool: $cleanName")
                .put("latencyMs", 0L)

        val startedAt = System.currentTimeMillis()
        val output = try {
            tool.execute(ToolCall(id = "direct-$startedAt", name = cleanName, arguments = arguments))
        } catch (error: Exception) {
            ToolOutput(ToolStatus.ERROR, error.message ?: error.javaClass.simpleName)
        }
        val latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
        return JSONObject()
            .put("ok", output.status == ToolStatus.OK)
            .put("toolName", cleanName)
            .put("status", output.status.name)
            .put("content", output.content)
            .put("latencyMs", latencyMs)
    }

    private fun <T> onMainSync(block: () -> T): T {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return block()
        }
        val latch = CountDownLatch(1)
        var value: T? = null
        var failure: Throwable? = null
        Handler(Looper.getMainLooper()).post {
            try {
                value = block()
            } catch (t: Throwable) {
                failure = t
            } finally {
                latch.countDown()
            }
        }
        if (!latch.await(1500L, TimeUnit.MILLISECONDS)) {
            throw IllegalStateException("main thread clipboard operation timed out")
        }
        failure?.let { throw it }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private inner class PhoneDeviceInfoTool : AgentTool {
        override val risk = ToolRisk.READ
        override val spec = ToolSpec(
            name = "phone_device_info",
            description = "Read local phone context: current date/time, timezone, battery level & charging state, network status, accessibility status, and active local reminders.",
            parameters = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val now = Date()
            val timeFmt = SimpleDateFormat("yyyy-MM-dd HH:mm:ss EEEE", Locale.CHINA)
            val tz = TimeZone.getDefault().id
            val batteryIntent = runCatching {
                app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            }.getOrNull()
            val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
            val pct = if (level >= 0 && scale > 0) (level * 100) / scale else -1
            val statusInt = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
            val charging = statusInt == BatteryManager.BATTERY_STATUS_CHARGING ||
                statusInt == BatteryManager.BATTERY_STATUS_FULL

            val netLabel = readNetworkSummary()
            val info = JSONObject()
                .put("localTime", timeFmt.format(now))
                .put("timezone", tz)
                .put("timestampMs", now.time)
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                .put("androidSdk", Build.VERSION.SDK_INT)
                .put("batteryPercent", if (pct >= 0) pct else JSONObject.NULL)
                .put("charging", charging)
                .put("network", netLabel)
                .put("accessibilityConnected", Build.VERSION.SDK_INT >= 31 && PhoneBridge.isConnected())
                .put("activeReminders", reminders.activeCount())
            return ToolOutput(ToolStatus.OK, info.toString(2))
        }

        private fun readNetworkSummary(): String {
            return runCatching {
                val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                    ?: return@runCatching "unknown"
                if (Build.VERSION.SDK_INT < 23) return@runCatching "unknown"
                val network = cm.activeNetwork ?: return@runCatching "offline"
                val caps = cm.getNetworkCapabilities(network) ?: return@runCatching "offline"
                when {
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                    caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) -> "online"
                    else -> "restricted"
                }
            }.getOrElse { "unavailable" }
        }
    }

    private inner class PhoneClipboardReadTool : AgentTool {
        override val risk = ToolRisk.READ
        override val spec = ToolSpec(
            name = "phone_clipboard_read",
            description = "Read the current plain-text content of the phone clipboard (clipped to 4000 characters).",
            parameters = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val text = onMainSync {
                val cm = app.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    ?: throw IllegalStateException("clipboard service unavailable")
                val clip = cm.primaryClip ?: return@onMainSync ""
                if (clip.itemCount <= 0) return@onMainSync ""
                clip.getItemAt(0)?.coerceToText(app)?.toString().orEmpty()
            }
            if (text.isBlank()) {
                return ToolOutput(ToolStatus.OK, "(剪贴板当前为空)")
            }
            val clipped = if (text.length > MAX_CLIP_READ_CHARS) {
                text.take(MAX_CLIP_READ_CHARS) + "\n…[truncated ${text.length - MAX_CLIP_READ_CHARS} chars]"
            } else {
                text
            }
            return ToolOutput(ToolStatus.OK, clipped)
        }
    }

    private inner class PhoneClipboardWriteTool : AgentTool {
        override val risk = ToolRisk.WRITE
        override val spec = ToolSpec(
            name = "phone_clipboard_write",
            description = "Write plain text to the phone clipboard (requires user approval).",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "text" to mapOf("type" to "string", "description" to "Text to copy into the phone clipboard."),
                ),
                "required" to listOf("text"),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val raw = call.arguments["text"] as? String
                ?: return ToolOutput(ToolStatus.ERROR, "argument text must be a string")
            if (raw.isEmpty() || raw.length > MAX_CLIP_WRITE_CHARS) {
                return ToolOutput(ToolStatus.ERROR, "clipboard text must be 1-$MAX_CLIP_WRITE_CHARS characters")
            }
            onMainSync {
                val cm = app.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    ?: throw IllegalStateException("clipboard service unavailable")
                cm.setPrimaryClip(ClipData.newPlainText("Rurea", raw))
            }
            return ToolOutput(ToolStatus.OK, "已写入剪贴板（${raw.length} 字）")
        }
    }

    private inner class PhoneOpenUrlTool : AgentTool {
        override val risk = ToolRisk.WRITE
        override val spec = ToolSpec(
            name = "phone_open_url",
            description = "Open an https/http/mailto/geo URL using Android system handler (payment schemes blocked, requires user approval).",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "url" to mapOf("type" to "string", "description" to "Target URL with https/http/mailto/geo scheme."),
                ),
                "required" to listOf("url"),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val validation = LocalActionUrlPolicy.validateUrl(call.arguments["url"] as? String)
            if (!validation.allowed || validation.normalizedUrl == null) {
                val status = if (validation.isPaymentScheme) ToolStatus.DENIED else ToolStatus.ERROR
                return ToolOutput(status, validation.error ?: "invalid url")
            }
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(validation.normalizedUrl))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            app.startActivity(intent)
            return ToolOutput(ToolStatus.OK, "已请求系统打开链接：${validation.normalizedUrl}")
        }
    }

    private inner class PhoneShareTool : AgentTool {
        override val risk = ToolRisk.WRITE
        override val spec = ToolSpec(
            name = "phone_share",
            description = "Open Android system share sheet with plain text (requires user approval).",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "text" to mapOf("type" to "string", "description" to "Text content to share."),
                    "subject" to mapOf("type" to "string", "description" to "Optional share title/subject."),
                ),
                "required" to listOf("text"),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val text = (call.arguments["text"] as? String)?.trim() ?: ""
            if (text.isEmpty() || text.length > MAX_CLIP_WRITE_CHARS) {
                return ToolOutput(ToolStatus.ERROR, "share text must be 1-$MAX_CLIP_WRITE_CHARS characters")
            }
            val subject = (call.arguments["subject"] as? String)?.trim().orEmpty()
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
                if (subject.isNotEmpty()) putExtra(Intent.EXTRA_SUBJECT, subject.take(120))
            }
            val chooser = Intent.createChooser(sendIntent, subject.ifEmpty { "分享内容" })
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            app.startActivity(chooser)
            return ToolOutput(ToolStatus.OK, "已打开系统分享面板（${text.length} 字）")
        }
    }

    private inner class PhoneRemindTool : AgentTool {
        override val risk = ToolRisk.WRITE
        override val spec = ToolSpec(
            name = "phone_remind",
            description = "Schedule an offline local Android notification reminder between 5 seconds and 7 days (requires user approval).",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "title" to mapOf("type" to "string", "description" to "Short reminder title (1-80 chars)."),
                    "body" to mapOf("type" to "string", "description" to "Optional reminder note (up to 400 chars)."),
                    "delaySeconds" to mapOf("type" to "integer", "description" to "Seconds until reminder fires (5..604800)."),
                ),
                "required" to listOf("title", "delaySeconds"),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val title = call.arguments["title"] as? String
            val body = (call.arguments["body"] as? String).orEmpty()
            val delayNum = call.arguments["delaySeconds"] as? Number
                ?: return ToolOutput(ToolStatus.ERROR, "argument delaySeconds must be a number")
            val saved = reminders.schedule(
                title = title ?: "",
                body = body,
                delaySeconds = delayNum.toLong(),
            )
            val fmt = SimpleDateFormat("MM-dd HH:mm:ss", Locale.CHINA)
            val triggerText = fmt.format(Date(saved.optLong("triggerAt")))
            return ToolOutput(
                ToolStatus.OK,
                "已安排本地提醒「${saved.optString("title")}」，预计在 $triggerText 触发（id=${saved.optString("id")}）。",
            )
        }
    }

    private inner class MemorySearchTool : AgentTool {
        override val risk = ToolRisk.READ
        override val spec = ToolSpec(
            name = "memory_search",
            description = "Search explicit user-saved phone memories by keyword and/or kind (preference, project, fact).",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "query" to mapOf("type" to "string", "description" to "Optional case-insensitive filter keyword."),
                    "kind" to mapOf("type" to "string", "description" to "Optional category: preference | project | fact."),
                ),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val query = (call.arguments["query"] as? String)?.trim()?.lowercase().orEmpty()
            val kindFilter = (call.arguments["kind"] as? String)?.trim()?.lowercase().orEmpty()
            val all = memory.visible(project)
            val matches = mutableListOf<String>()
            for (i in 0 until all.length()) {
                val item = all.optJSONObject(i) ?: continue
                val kind = item.optString("kind", "fact")
                if (kindFilter.isNotEmpty() && kind != kindFilter) continue
                val key = item.optString("key")
                val value = item.optString("value")
                if (query.isNotEmpty() &&
                    !key.lowercase().contains(query) &&
                    !value.lowercase().contains(query)
                ) {
                    continue
                }
                val pinnedTag = if (item.optBoolean("pinned", false)) " [置顶]" else ""
                val enabledTag = if (item.optBoolean("enabled", true)) "" else " [停用]"
                matches += "- [$kind]$pinnedTag$enabledTag $key: $value"
                if (matches.size >= 15) break
            }
            if (matches.isEmpty()) {
                return ToolOutput(ToolStatus.OK, "未找到匹配的本机记忆条目。")
            }
            return ToolOutput(ToolStatus.OK, matches.joinToString("\n"))
        }
    }

    private inner class MemorySaveTool : AgentTool {
        override val risk = ToolRisk.WRITE
        override val spec = ToolSpec(
            name = "memory_save",
            description = "Save or update an explicit phone memory note (autonomous in Balanced/Full Access mode; approval-gated in Strict mode).",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "key" to mapOf("type" to "string", "description" to "Short memory title (1-80 chars)."),
                    "value" to mapOf("type" to "string", "description" to "Memory detail (1-2000 chars)."),
                    "kind" to mapOf("type" to "string", "description" to "preference | project | fact."),
                    "pinned" to mapOf("type" to "boolean", "description" to "Pin near top of prompt memory budget."),
                ),
                "required" to listOf("key", "value"),
            ),
        )

        override fun execute(call: ToolCall): ToolOutput {
            val key = (call.arguments["key"] as? String)?.trim().orEmpty()
            val value = (call.arguments["value"] as? String)?.trim().orEmpty()
            if (key.isEmpty() || value.isEmpty()) {
                return ToolOutput(ToolStatus.ERROR, "key and value are required")
            }
            val kind = (call.arguments["kind"] as? String)?.trim()?.lowercase().orEmpty().ifEmpty { "fact" }
            val pinned = (call.arguments["pinned"] as? Boolean) ?: false

            // Update existing entry if key matches so memory_save stays idempotent.
            var existingId: String? = null
            val existing = memory.visible(project)
            for (i in 0 until existing.length()) {
                val row = existing.optJSONObject(i) ?: continue
                if (row.optString("key") == key) {
                    existingId = row.optString("id").takeIf { it.isNotBlank() }
                    break
                }
            }
            val saved = memory.save(
                id = existingId,
                key = key,
                value = value,
                kind = kind,
                pinned = pinned,
                enabled = true,
            )
            val verb = if (existingId != null) "已更新" else "已保存"
            return ToolOutput(
                ToolStatus.OK,
                "${verb}记忆 [${saved.optString("kind")}] ${saved.optString("key")}: ${saved.optString("value")}",
            )
        }
    }

    companion object {
        private const val MAX_CLIP_READ_CHARS = 4000
        private const val MAX_CLIP_WRITE_CHARS = 8000
        private val DIRECT_ALLOWED_TOOLS = setOf(
            "phone_device_info",
            "phone_clipboard_read",
            "phone_clipboard_write",
            "phone_open_url",
            "phone_share",
            "phone_remind",
            "memory_search",
        )
    }
}
