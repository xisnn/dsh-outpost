package com.dshpocket.agent.core

object ToolPacks {
    // R27.9.8/R27.10：新增独立包一律追加在末尾，不改动既有包的顺序与
    // 归属判定 —— R27.6 的 Prompt Cache 静态前缀依赖既有排序保持不变。
    val labels = linkedMapOf("phone" to "手机控屏与副屏", "browser" to "内置浏览器", "sandbox" to "Linux 沙箱",
        "miniapps" to "Mini Apps", "data" to "手机原生数据", "office" to "Office 文档", "mcp" to "远程 MCP",
        "schedule" to "定时任务", "system_assistant" to "本机系统助手", "media" to "本地视频理解")
    val modes = setOf("always", "catalog", "off")
    const val SYSTEM_ASSISTANT = "system_assistant"
    fun owner(name: String): String? = when {
        name == "video_inspect" -> "media"
        name.startsWith("assistant_") -> "system_assistant"
        name.startsWith("phone_calendar_") || name.startsWith("phone_gallery_") || name.startsWith("phone_contacts_") -> "data"
        name == "phone_remind" || name == "schedule_task" -> "schedule"
        name.startsWith("doc_") -> "office"
        name.startsWith("sandbox_") -> "sandbox"
        name.startsWith("browser_") -> "browser"
        name.startsWith("miniapp_") -> "miniapps"
        name.startsWith("mcp__") -> "mcp"
        name.startsWith("phone_") || name.startsWith("app_") || name.startsWith("media_") ||
            name in setOf("do_each", "workspace_export_media", "workspace_export_public") -> "phone"
        else -> null
    }
}

data class PackSelection(val modes: Map<String, String>, val mounted: List<String>) {
    fun mode(pack: String) = modes[pack] ?: "catalog"
    fun enabled(pack: String) = mode(pack) == "always" || mode(pack) == "catalog" && pack in mounted
}

class SessionToolPacks(
    available: List<AgentTool>,
    private val selection: () -> PackSelection,
    private val change: (String, Boolean) -> PackSelection,
    private val guide: (String) -> String = { "" },
) {
    private val groups = available.mapNotNull { ToolPacks.owner(it.spec.name) }.toSet()
    private var previousSpecs: List<ToolSpec>? = null
    private var previousSelection: PackSelection? = null
    private var previousOrder = emptyList<ToolSpec>()
    fun rejection(name: String): String? {
        val pack = ToolPacks.owner(name) ?: return null
        val state = selection()
        return when {
            state.mode(pack) == "off" -> "PACK_OFF: $pack"
            !state.enabled(pack) -> "PACK_NOT_MOUNTED: use_pack($pack)"
            else -> null
        }
    }
    @Synchronized fun ordered(specs: List<ToolSpec>): List<ToolSpec> {
        val state = selection()
        if (specs === previousSpecs && state == previousSelection) return previousOrder
        val groups = specs.groupBy { ToolPacks.owner(it.name) }
        val order = buildList {
            addAll(groups[null].orEmpty().filterNot { it.name == "read_skill" })
            addAll(specs.filter { spec -> ToolPacks.owner(spec.name)?.let { state.mode(it) == "always" } == true })
            addAll(groups[null].orEmpty().filter { it.name == "read_skill" })
            for (pack in state.mounted.distinct()) if (state.mode(pack) == "catalog" && pack != ToolPacks.SYSTEM_ASSISTANT) addAll(groups[pack].orEmpty())
            // 自动挂载只在 catalog 模式下把整包追加到末尾；off 模式下工具既不进工具表也不进静态前缀。
            if (state.mode(ToolPacks.SYSTEM_ASSISTANT) == "catalog" && ToolPacks.SYSTEM_ASSISTANT in state.mounted) {
                addAll(groups[ToolPacks.SYSTEM_ASSISTANT].orEmpty())
            }
        }
        previousSpecs = specs
        previousSelection = state
        previousOrder = order
        return order
    }
    fun catalog(): String {
        val state = selection()
        val ids = ToolPacks.labels.keys.filter { it in groups && state.mode(it) == "catalog" }
        return if (ids.isEmpty()) "" else "\nuse_pack / drop_pack: " + ids.joinToString(",")
    }
    fun controls() = listOf(control(true), control(false))
    private fun control(mount: Boolean) = object : AgentTool {
        override val spec = ToolSpec(if (mount) "use_pack" else "drop_pack",
            if (mount) "Load a catalog pack for this conversation." else "Unload a catalog pack from this conversation.",
            mapOf("type" to "object", "properties" to mapOf("pack" to mapOf("type" to "string")), "required" to listOf("pack")))
        override val risk = ToolRisk.READ
        override fun execute(call: ToolCall): ToolOutput {
            val pack = call.arguments["pack"] as? String ?: return ToolOutput(ToolStatus.ERROR, "PACK_REQUIRED")
            if (pack !in ToolPacks.labels) return ToolOutput(ToolStatus.ERROR, "PACK_UNKNOWN")
            if (selection().mode(pack) == "off") return ToolOutput(ToolStatus.DENIED, "PACK_OFF: $pack")
            if (pack !in groups) return ToolOutput(ToolStatus.ERROR, "PACK_UNAVAILABLE: $pack")
            val state = change(pack, mount)
            if (state.mode(pack) == "off") return ToolOutput(ToolStatus.DENIED, "PACK_OFF: $pack")
            if (!mount && state.mode(pack) == "always") return ToolOutput(ToolStatus.DENIED, "PACK_ALWAYS: $pack")
            return ToolOutput(ToolStatus.OK, if (mount) "Mounted $pack. " + guide(pack) else "Dropped $pack.")
        }
    }
}
