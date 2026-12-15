package com.dshpocket.agent

import android.content.Context
import android.os.SystemClock
import android.util.Log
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
    private const val SEARCH_RESULT_TIMEOUT_MS = 60_000L
    private const val RESULT_STABLE_MS = 1_200L
    private const val POLL_INTERVAL_MS = 400L
    private const val WINDOW_TIMEOUT_MS = 8_000L
    private const val WAKE_SHARE_TEXT = "你好"
    private const val PREVIEW_CHARS = 160

    private val lock = Any()
    private val sequence = AtomicLong(0)

    // ── 探测 ────────────────────────────────────────────────────
    /**
     * 精准探测候选系统助手包名：遍历内置厂商适配表与用户自定义包名，
     * 逐个调用 `getPackageInfo(pkg, 0)`（匹配 AndroidManifest `<queries>` 白名单，
     * 不受 HyperOS「读取应用列表」权限拦截）。
     */
    private fun installedPackages(context: Context, customPackage: String? = null): Set<String> {
        val pm = context.packageManager
        val found = linkedSetOf<String>()
        for (pkg in SystemAssistantMcp.candidatePackages(customPackage)) {
            if (runCatching { pm.getPackageInfo(pkg, 0) }.isSuccess) {
                found += pkg
            }
        }
        return found
    }

    fun vendor(context: Context): Vendor? {
        val custom = AgentSettingsStore(context).systemAssistantCustomPackage().takeIf { it.isNotEmpty() }
        return SystemAssistantMcp.detect(installedPackages(context, custom), custom)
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
            .put("version", vendor?.packages?.firstNotNullOfOrNull { pkg ->
                versionOf(context, pkg).takeIf { it.isNotEmpty() }
            } ?: "")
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

    /** 发送前和轮询时都读取完整卡片，统一由跟踪器清洗。 */
    private fun currentCardText(
        service: OutpostAccessibilityService,
        vendor: Vendor,
        displayId: Int,
    ): String {
        val cardId = vendor.cardId ?: return ""
        return runCatching { service.resourceText(cardId, displayId, vendor.packages) }.getOrNull().orEmpty()
    }

    /**
     * 等待 `lyt_card` 相对 [beforeCard] **发生变化并稳定**，返回清洗后的新正文。
     *
     * 超级小爱是流式吐字且副屏可能残留上一轮（或唤醒词「你好」）的旧卡片，
     * 因此必须先确认内容相对发送前快照发生变化，再等文本稳定才返回。
     */
    private fun awaitCard(vendor: Vendor, displayId: Int, beforeCard: String, searchQuery: String?): String {
        val tracker = SystemAssistantMcp.CardReplyTracker(beforeCard, RESULT_STABLE_MS, searchQuery)
        val timeout = if (searchQuery != null) SEARCH_RESULT_TIMEOUT_MS else RESULT_TIMEOUT_MS
        val deadline = SystemClock.elapsedRealtime() + timeout
        while (SystemClock.elapsedRealtime() < deadline && !PhoneBridge.isCancelled()) {
            val service = OutpostAccessibilityService.instance ?: return ""
            val raw = currentCardText(service, vendor, displayId)
            tracker.update(raw, SystemClock.elapsedRealtime())?.let { return it }
            Thread.sleep(POLL_INTERVAL_MS)
        }
        return tracker.resultOrEmpty()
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
        var display = controller.status()
        var backgroundReady = display.optBoolean("connected") &&
            display.optBoolean("permissionGranted") && display.optInt("displayId", -1) > 0
        if (!backgroundReady && !PhoneBridge.isCancelled()) {
            // R27.9.8.2：调用 assistant_* 时按需静默唤醒已配置的后台副屏（不弹权限框）。
            display = controller.startAndWait(8_000L, requestPermission = false)
            backgroundReady = display.optBoolean("connected") &&
                display.optBoolean("permissionGranted") && display.optInt("displayId", -1) > 0
        }
        val displayId = display.optInt("displayId", -1)

        if (!backgroundReady) {
            // 副屏未就绪：默认只给引导，绝不擅自抢主屏。
            if (!settings.systemAssistantForegroundFallback()) {
                val reason = if (display.isNull("error")) "" else display.optString("error").trim()
                val detail = if (reason.isNotEmpty()) "（原因：$reason）" else ""
                return finish(ToolStatus.ERROR,
                    "BACKGROUND_DISPLAY_NOT_READY: 后台副屏未就绪$detail。请检查无线调试或 Shizuku 状态，或在「本机系统助手 MCP」设置中允许无副屏时前台执行")
            }
            return finish(ToolStatus.ERROR,
                "ASSISTANT_FOREGROUND_FALLBACK_UNAVAILABLE: 当前环境不支持前台兜底执行，请在后台副屏就绪后重试")
        }

        val service = OutpostAccessibilityService.instance
            ?: return finish(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED: 无障碍服务未连接")

        var restoreCardNodes = false
        return try {
            restoreCardNodes = service.setAssistantCardNodesIncluded(true)
            val beforeCard: String
            if (toolName == "assistant_search") {
                // 通道 1：ACTION_SEND 直投搜索。超级小爱自己补「搜索一下：」前缀。
                val share = vendor.shareComponent
                    ?: return finish(ToolStatus.ERROR, "ASSISTANT_SHARE_UNSUPPORTED: ${vendor.displayName} 不支持直投搜索")
                beforeCard = currentCardText(service, vendor, displayId)
                val receipt = controller.launchTextShareForTool(displayId, share, SystemAssistantMcp.searchShareText(command))
                if (receipt != "OK") return finish(ToolStatus.ERROR, "ASSISTANT_LAUNCH_FAILED: $receipt")
            } else {
                // 通道 2：先复用副屏已有助手悬浮窗；未打开时有 shareComponent 走 ShareReceiverActivity 拉起，
                // 避免对无 MAIN/LAUNCHER 入口的超级小爱盲调 controller.launch。
                val rootId = vendor.rootId
                    ?: return finish(ToolStatus.ERROR, "ASSISTANT_INPUT_UNSUPPORTED: ${vendor.displayName} 不支持文字指令通道")
                val alreadyOpen = runCatching { service.hasResource(rootId, displayId, vendor.packages) }.getOrDefault(false)
                if (!alreadyOpen) {
                    val share = vendor.shareComponent
                    if (share != null) {
                        val receipt = controller.launchTextShareForTool(displayId, share, WAKE_SHARE_TEXT)
                        if (receipt != "OK") return finish(ToolStatus.ERROR, "ASSISTANT_LAUNCH_FAILED: $receipt")
                    } else {
                        val launch = controller.launch(vendor.packages.first())
                        if (launch.opt("error") != JSONObject.NULL && !launch.isNull("error")) {
                            return finish(ToolStatus.ERROR, "ASSISTANT_LAUNCH_FAILED: ${launch.optString("error")}")
                        }
                    }
                    if (!waitFor(WINDOW_TIMEOUT_MS) {
                            runCatching { service.hasResource(rootId, displayId, vendor.packages) }.getOrDefault(false)
                        }
                    ) {
                        return finish(
                            ToolStatus.ERROR,
                            "ASSISTANT_WINDOW_TIMEOUT: 后台副屏已就绪（displayId=$displayId），但系统助手悬浮窗未在副屏出现",
                        )
                    }
                }
                val inputId = vendor.inputId
                    ?: return finish(ToolStatus.ERROR, "ASSISTANT_INPUT_UNSUPPORTED: ${vendor.displayName} 缺少文字输入入口")
                waitFor(2_000L, 200L) {
                    runCatching {
                        service.hasActiveEditText(displayId, vendor.packages) ||
                            service.hasResource(inputId, displayId, vendor.packages)
                    }.getOrDefault(false)
                }
                if (!runCatching { service.hasActiveEditText(displayId, vendor.packages) }.getOrDefault(false)) {
                    if (service.tapResource(inputId, displayId, vendor.packages) != "OK") {
                        return finish(ToolStatus.ERROR, "ASSISTANT_INPUT_UNAVAILABLE: 无法打开纯文字输入入口")
                    }
                    // 点击 input_asr_text_view 后才会展开真正的 EditText；等待真实输入框就绪。
                    waitFor(3_000L, 200L) {
                        runCatching { service.hasActiveEditText(displayId, vendor.packages) }.getOrDefault(false)
                    }
                }
                val typed = service.setTextInActiveEditText(command, displayId, inputId, vendor.packages)
                if (typed != "OK") return finish(ToolStatus.ERROR, "ASSISTANT_TYPE_FAILED: $typed")
                // 发送前记录 lyt_card 快照，防止误读上一轮或唤醒词「你好」的旧卡片。
                beforeCard = currentCardText(service, vendor, displayId)
                val sent = service.submitAssistantInput(displayId, vendor.packages)
                if (sent != "OK") return finish(ToolStatus.ERROR, "ASSISTANT_SEND_FAILED: $sent")
            }

            // 叠加 tts_mute，确保全程不朗读（与副屏自动静音账本双保险）。
            vendor.muteId?.let { runCatching { service.tapResource(it, displayId, vendor.packages) } }

            val answer = awaitCard(vendor, displayId, beforeCard, command.takeIf { toolName == "assistant_search" })
            if (PhoneBridge.isCancelled()) return finish(ToolStatus.ERROR, "CANCELLED")
            if (answer.isBlank()) {
                if (OutpostAccessibilityService.instance == null) {
                    return finish(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED: 无障碍服务已断开")
                }
                return finish(ToolStatus.ERROR, "${SystemAssistantMcp.NO_RESULT}: 等待系统助手回复超时，未取得稳定的新正文。")
            }
            finish(ToolStatus.OK, answer)
        } catch (error: Exception) {
            Log.w(TAG, "assistant invoke failed", error)
            finish(ToolStatus.ERROR, "ASSISTANT_FAILED: ${error.message ?: error.javaClass.simpleName}")
        } finally {
            if (restoreCardNodes) service.setAssistantCardNodesIncluded(false)
        }
    }
}
