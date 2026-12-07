package com.dshpocket.agent

import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import android.view.Display
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.SystemAssistantMcp
import com.dshpocket.agent.core.SystemAssistantMcp.Vendor
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolStatus
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicLong

/**
 * R27.9.8 本机系统助手 MCP —— Android 原生副屏静默驱动桥。
 *
 * 纯契约与护栏在 agent-core 的 [SystemAssistantMcp] / [SystemAssistantGuard]；
 * 本类只负责「把净指令真的投到后台副屏里的系统助手，并把结果卡片读回来」。
 *
 * ## 两条黄金通道（小米 K70 / HyperOS 实机实证）
 *
 * 1. **搜索**：`ACTION_SEND(text/plain)` 直投 `ShareReceiverActivity`，超级小爱
 *    自动补「搜索一下：」并联网，在 `lyt_card` 输出可读回答。全程副屏，不碰主屏。
 * 2. **指令**：窗口拉起后点 `input_asr_text_view` 切纯文字输入，`ACTION_SET_TEXT`
 *    填入**不带**搜索前缀的净指令，发送后读 `lyt_card`。
 *
 * 两条通道都叠加 Rurea 副屏自动静音账本 + 点击 `tts_mute` 防朗读。
 */
object SystemAssistantBridge {
    private const val TAG = "DshSystemAssistant"
    private const val LOG_FILE = "r2798-system-assistant-log.json"
    private const val MAX_LOG_ENTRIES = 50
    private const val RESULT_TIMEOUT_MS = 15_000L
    private const val RESULT_STABLE_MS = 1_200L
    private const val POLL_INTERVAL_MS = 400L
    private const val WINDOW_TIMEOUT_MS = 8_000L
    private const val PREVIEW_CHARS = 160

    private val lock = Any()
    private val sequence = AtomicLong(0)

    // ── 探测 ────────────────────────────────────────────────────
    private fun installedPackages(context: Context): Set<String> = runCatching {
        context.packageManager.getInstalledPackages(PackageManager.GET_META_DATA)
            .mapNotNull { it.packageName }.toSet()
    }.getOrDefault(emptySet())

    fun vendor(context: Context): Vendor? {
        val custom = AgentSettingsStore(context).systemAssistantCustomPackage()
        return SystemAssistantMcp.detect(installedPackages(context), custom.takeIf { it.isNotEmpty() })
    }

    private fun versionOf(context: Context, packageName: String): String = runCatching {
        context.packageManager.getPackageInfo(packageName, 0).versionName.orEmpty()
    }.getOrDefault("")

    /**
     * 探测状态快照，供设置页与工具回执共用。
     *
     * `available` 是「包已装 + 开关已开 + 通道能力齐备」的总判定。
     */
    fun status(context: Context): JSONObject {
        val settings = AgentSettingsStore(context)
        val vendor = vendor(context)
        val enabled = settings.systemAssistantEnabled()
        val fallback = settings.systemAssistantForegroundFallback()
        val display = BackgroundDisplayController.get(context).status()
        val backgroundReady = display.optBoolean("connected") &&
            display.optBoolean("permissionGranted") && display.optInt("displayId", -1) > 0
        return JSONObject()
            .put("packageName", vendor?.packages?.firstOrNull() ?: JSONObject.NULL)
            .put("vendorId", vendor?.id ?: JSONObject.NULL)
            .put("displayName", vendor?.displayName ?: JSONObject.NULL)
            .put("version", vendor?.let { versionOf(context, it.packages.first()) } ?: "")
            .put("verified", vendor?.verified == true)
            .put("detected", vendor != null)
            .put("enabled", enabled)
            .put("foregroundFallback", fallback)
            .put("backgroundReady", backgroundReady)
            .put("backgroundDisplayId", display.optInt("displayId", -1))
            .put("available", vendor != null && enabled && (backgroundReady || fallback))
            .put("statusLine", SystemAssistantMcp.statusLine(vendor, enabled))
            .put("tools", JSONArray(SystemAssistantMcp.SPECS.map { it.name }))
            .put("recent", JSONArray(recent(context)))
    }

    // ── 调用日志 ────────────────────────────────────────────────
    private fun logFile(context: Context) = File(context.filesDir, LOG_FILE)

    /** 脱敏摘要：只留前 24 字，且不记录任何凭据类文本。 */
    private fun redact(text: String): String {
        val flat = text.replace(Regex("[\\r\\n\\t]+"), " ").trim()
        val masked = flat.replace(Regex("\\d{4,}"), "[数字]")
        return if (masked.length <= 24) masked else masked.take(23) + "…"
    }

    private fun recent(context: Context): List<JSONObject> = synchronized(lock) {
        val file = logFile(context)
        if (!file.exists()) return emptyList()
        runCatching {
            val array = JSONArray(file.readText(Charsets.UTF_8))
            (0 until array.length()).mapNotNull { array.optJSONObject(it) }
        }.getOrDefault(emptyList())
    }

    private fun record(context: Context, entry: JSONObject) {
        synchronized(lock) {
            val file = logFile(context)
            val existing = if (file.exists()) {
                runCatching { JSONArray(file.readText(Charsets.UTF_8)) }.getOrDefault(JSONArray())
            } else {
                JSONArray()
            }
            val rows = mutableListOf<JSONObject>()
            rows += entry
            for (index in 0 until existing.length()) existing.optJSONObject(index)?.let { rows += it }
            val trimmed = JSONArray(rows.take(MAX_LOG_ENTRIES))
            runCatching { file.writeText(trimmed.toString(), Charsets.UTF_8) }
                .onFailure { Log.w(TAG, "call log write failed", it) }
        }
    }

    /** 一键清空调用日志。 */
    fun clearLog(context: Context): Boolean = synchronized(lock) {
        val file = logFile(context)
        !file.exists() || runCatching { file.delete() }.getOrDefault(false)
    }

    // ── 副屏驱动 ────────────────────────────────────────────────
    private fun waitFor(
        timeoutMs: Long,
        intervalMs: Long = POLL_INTERVAL_MS,
        condition: () -> Boolean,
    ): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(intervalMs)
        }
        return condition()
    }

    /**
     * 等待 `lyt_card` 出现并稳定（连续两次采样内容一致），返回清洗后的正文。
     *
     * 超级小爱是流式吐字，所以不能读到第一段就返回；必须等文本不再变化。
     */
    private fun awaitCard(vendor: Vendor, displayId: Int, startedAt: Long): String {
        val service = OutpostAccessibilityService.instance ?: return ""
        val cardId = vendor.cardId ?: return ""
        var previous: String? = null
        var stableSince = 0L
        while (System.currentTimeMillis() - startedAt < RESULT_TIMEOUT_MS) {
            val raw = runCatching { service.resourceText(cardId, displayId) }.getOrNull().orEmpty()
            val cleaned = SystemAssistantMcp.cleanCardText(raw)
            if (cleaned.isNotBlank()) {
                if (cleaned == previous) {
                    if (stableSince == 0L) stableSince = System.currentTimeMillis()
                    if (System.currentTimeMillis() - stableSince >= RESULT_STABLE_MS) return cleaned
                } else {
                    previous = cleaned
                    stableSince = 0L
                }
            }
            Thread.sleep(POLL_INTERVAL_MS)
        }
        return SystemAssistantMcp.cleanCardText(previous.orEmpty())
    }

    /**
     * 执行一次系统助手调用。
     *
     * 返回 [ToolOutput]：护栏已在 agent-core 拦过一遍，这里只处理驱动层失败。
     */
    fun invoke(context: Context, toolName: String, arguments: Map<String, Any?>): ToolOutput {
        val startedAt = System.currentTimeMillis()
        val command = (arguments["composedCommand"] as? String)
            ?: SystemAssistantMcp.composeCommand(toolName, arguments)
        val settings = AgentSettingsStore(context)
        val vendor = vendor(context)

        fun finish(status: ToolStatus, content: String, note: String = ""): ToolOutput {
            val elapsed = System.currentTimeMillis() - startedAt
            record(context, JSONObject()
                .put("id", sequence.incrementAndGet())
                .put("at", startedAt)
                .put("tool", toolName)
                .put("summary", redact(command))
                .put("status", status.name)
                .put("elapsedMs", elapsed)
                .put("preview", redact(content))
                .put("note", note))
            return ToolOutput(status, content)
        }

        if (vendor == null) {
            return finish(ToolStatus.ERROR, "ASSISTANT_NOT_DETECTED: 未检测到受支持的系统助手，请在设置中查看支持的机型")
        }
        if (!settings.systemAssistantEnabled()) {
            return finish(ToolStatus.DENIED, "ASSISTANT_DISABLED: 本机系统助手 MCP 已在设置中停用")
        }
        if (!vendor.verified && vendor.cardId == null) {
            return finish(ToolStatus.ERROR,
                "ASSISTANT_VENDOR_UNSUPPORTED: ${vendor.displayName} 尚未适配副屏通道，仅小米超级小爱已完成实机验证")
        }

        val controller = BackgroundDisplayController.get(context)
        val display = controller.status()
        val backgroundReady = display.optBoolean("connected") &&
            display.optBoolean("permissionGranted") && display.optInt("displayId", -1) > 0
        val displayId = display.optInt("displayId", -1)

        if (!backgroundReady) {
            // 副屏未就绪：默认只给引导，绝不擅自抢主屏。
            if (!settings.systemAssistantForegroundFallback()) {
                return finish(ToolStatus.ERROR,
                    "BACKGROUND_DISPLAY_NOT_READY: 后台副屏未就绪。请开启后台副屏，或在「本机系统助手 MCP」设置中允许无副屏时前台执行")
            }
            return finish(ToolStatus.ERROR,
                "ASSISTANT_FOREGROUND_FALLBACK_UNAVAILABLE: 当前环境不支持前台兜底执行，请在后台副屏就绪后重试")
        }

        val service = OutpostAccessibilityService.instance
            ?: return finish(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED: 无障碍服务未连接")

        return try {
            if (toolName == "assistant_search") {
                // 通道 1：ACTION_SEND 直投搜索。超级小爱自己补「搜索一下：」前缀。
                val share = vendor.shareComponent
                    ?: return finish(ToolStatus.ERROR, "ASSISTANT_SHARE_UNSUPPORTED: ${vendor.displayName} 不支持直投搜索")
                val receipt = controller.launchTextShareForTool(displayId, share, SystemAssistantMcp.searchShareText(command))
                if (receipt != "OK") return finish(ToolStatus.ERROR, "ASSISTANT_LAUNCH_FAILED: $receipt")
            } else {
                // 通道 2：先在副屏拉起助手窗口，再走纯文字输入框。
                val rootId = vendor.rootId
                    ?: return finish(ToolStatus.ERROR, "ASSISTANT_INPUT_UNSUPPORTED: ${vendor.displayName} 不支持文字指令通道")
                val launch = controller.launch(vendor.packages.first())
                if (launch.opt("error") != JSONObject.NULL && !launch.isNull("error")) {
                    return finish(ToolStatus.ERROR, "ASSISTANT_LAUNCH_FAILED: ${launch.optString("error")}")
                }
                if (!waitFor(WINDOW_TIMEOUT_MS) { runCatching { service.hasResource(rootId, displayId) }.getOrDefault(false) }) {
                    return finish(ToolStatus.ERROR, "ASSISTANT_WINDOW_TIMEOUT: 系统助手窗口未在副屏出现")
                }
                val inputId = vendor.inputId
                    ?: return finish(ToolStatus.ERROR, "ASSISTANT_INPUT_UNSUPPORTED: ${vendor.displayName} 缺少文字输入入口")
                if (service.tapResource(inputId, displayId) != "OK") {
                    return finish(ToolStatus.ERROR, "ASSISTANT_INPUT_UNAVAILABLE: 无法打开纯文字输入入口")
                }
                // 输入框展开需要一点时间；等它可编辑再填。
                waitFor(3_000L) { runCatching { service.hasResource(inputId, displayId) }.getOrDefault(false) }
                val typed = service.setTextResource(inputId, command, displayId)
                if (typed != "OK") return finish(ToolStatus.ERROR, "ASSISTANT_TYPE_FAILED: $typed")
                // 发送：再次点击输入入口在小米上是发送语义；失败则明确报错而非静默。
                if (service.tapResource(inputId, displayId) != "OK") {
                    return finish(ToolStatus.ERROR, "ASSISTANT_SEND_FAILED: 无法发送指令")
                }
            }

            // 叠加 tts_mute，确保全程不朗读（与副屏自动静音账本双保险）。
            vendor.muteId?.let { runCatching { service.tapResource(it, displayId) } }

            val answer = awaitCard(vendor, displayId, startedAt)
            if (answer.isBlank()) {
                return finish(ToolStatus.ERROR, "ASSISTANT_NO_RESULT: 系统助手未返回可读结果")
            }
            finish(ToolStatus.OK, answer)
        } catch (error: Exception) {
            Log.w(TAG, "assistant invoke failed", error)
            finish(ToolStatus.ERROR, "ASSISTANT_FAILED: ${error.message ?: error.javaClass.simpleName}")
        }
    }
}
