package com.dshpocket.agent.core

object BackgroundKeepAlivePolicy {
    const val WAKE_TIMEOUT_MS = 20 * 60 * 1000L

    val visionTools = setOf("phone_describe", "phone_locate", "phone_confirm")
    private val displayTools = visionTools + setOf("phone_screen", "phone_screenshot", "phone_open", "app_shortcut_open",
        "phone_tap", "phone_tap_xy", "phone_gesture", "phone_wait_for", "phone_do_steps", "phone_type",
        "phone_scroll", "phone_key", "phone_handoff", "phone_share_file")
    private val mainTools = setOf("phone_share", "phone_open_url")

    fun renewLease(sameRuns: Boolean, hasRuns: Boolean, held: Boolean, elapsedMs: Long) =
        !sameRuns || hasRuns && (!held || elapsedMs >= WAKE_TIMEOUT_MS / 2)

    fun needsPhoneSeat(tool: String, risk: ToolRisk) = risk == ToolRisk.PHONE || tool in displayTools || tool in mainTools || tool in SystemControlPolicy.writes

    fun needsMainScreen(tool: String?, displayId: Int, handedOver: Boolean): Boolean =
        handedOver || tool in mainTools || (tool in displayTools && displayId == 0)

    fun actionLabel(tool: String?): String = when {
        tool == null -> "正在等待模型回复"
        tool.startsWith("doc_") || tool.startsWith("workspace_") -> "正在整理文档"
        tool.startsWith("web_") -> "正在查阅网页"
        tool in displayTools || tool in mainTools -> "正在操作手机"
        else -> "正在使用工具"
    }

    fun interruption(run: RunSnapshot): String? {
        if (run.sessionId == null || run.interruptionReported || run.phase != RunPhase.INTERRUPTED ||
            run.reason?.startsWith("process-interrupted:") != true) return null
        val completed = run.events.filter { it.type == "tool_finished" && it.status == "OK" }
            .takeLast(4).mapNotNull { it.toolName }.map { StopSummaryBuilder.label(it) }
        val progress = if (completed.isEmpty()) "尚无已完成的操作记录。" else "最近完成了" + completed.joinToString("、") + "。"
        val hint = if (run.requiresReconciliation) "最后一次操作的结果待核对，请先查看现场，再决定是否继续。"
            else if (RunRecovery.isResumable(run)) "可在运行记录里点「续跑」，从已记录的进度继续。" else "可在这里重新发送任务。"
        return "上次运行因进程退出而中断，停在第 " + run.step.coerceAtLeast(1) + " 步。" + progress + "\n" + hint
    }
}
