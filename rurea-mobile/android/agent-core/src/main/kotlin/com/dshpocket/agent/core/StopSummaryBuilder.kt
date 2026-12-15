package com.dshpocket.agent.core

/** Only counters and labels from this allowlist can enter conversation history. */
class StopSummaryBuilder {
    private val actions = linkedMapOf<String, Int>()
    private var observed = "尚未取得屏幕观察"
    private var writes = 0
    private var breakpoint = "等待模型回复"

    fun started(name: String) {
        breakpoint = label(name)
    }

    fun finished(name: String, success: Boolean, outward: Boolean = false, elements: Int? = null) {
        val action = label(name)
        if (!success) {
            breakpoint = action + "未确认完成"
            return
        }
        actions[action] = (actions[action] ?: 0) + 1
        if (outward) writes++
        if (elements != null) observed = "最近一次安全屏幕观察有 "+elements.coerceAtLeast(0)+" 个控件"
        breakpoint = "等待下一步"
    }

    fun build(step: Int): String {
        val completed = actions.values.sum()
        val details = actions.entries.toList().takeLast(3).joinToString("、") { (action, count) -> "$action "+count+" 次" }
        return listOf(
            if (completed == 0) "已停止，尚无已完成的工具操作。" else "已完成 $completed 项操作（$details）。",
            "$observed。",
            "已确认对外发送或写入 $writes 次。",
            "停在第 "+step.coerceAtLeast(1)+" 步，$breakpoint。",
        ).joinToString("\n")
    }

    companion object {
        fun label(name: String) = when (name) {
            "phone_do_steps" -> "批处理"
            "phone_screen", "phone_screenshot" -> "查看屏幕"
            "phone_tap", "phone_tap_xy" -> "点击控件"
            "phone_type" -> "输入文字"
            "phone_scroll" -> "滚动页面"
            "phone_key" -> "导航"
            "phone_wait_for" -> "等待界面"
            "phone_open", "app_shortcut_open" -> "打开应用"
            "phone_share_file", "phone_share" -> "打开分享界面"
            "phone_clipboard_write" -> "写入剪贴板"
            "workspace_export_public", "workspace_export_media" -> "导出文件"
            "workspace_write", "workspace_append" -> "写入工作区"
            "web_search", "web_fetch" -> "查阅网页"
            "workspace_read", "workspace_list" -> "查看工作区"
            else -> if (name.startsWith("doc_")) "整理文档" else "调用工具"
        }
    }
}
