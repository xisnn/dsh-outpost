package com.dshpocket.agent.core

/**
 * Startup-only reconciliation for runs left active by a previous process.
 *
 * A pending approval is intentionally not restored: the old call id and
 * argument digest are gone from memory, so nothing can be approved or replayed
 * after a process death. If the process died between toolStarted and
 * toolFinished, the tool's side effect is unknown; the run is marked
 * INTERRUPTED + requiresReconciliation and is never retried automatically.
 */
object RunRecovery {
    private val ACTIVE_PHASES = setOf(
        RunPhase.QUEUED,
        RunPhase.PREPARING,
        RunPhase.RUNNING,
        RunPhase.WAITING_USER,
        RunPhase.STOPPING,
    )

    fun recover(store: RunStore): RunSnapshot? {
        val recovered = mutableListOf<RunSnapshot>()
        for (run in store.list()) {
            if (run.phase !in ACTIVE_PHASES) continue
            val unknownTool = run.lastToolStatus == "STARTED" && run.lastToolMayHaveSideEffect
            val reason = when {
                unknownTool -> "process-interrupted: tool result unknown; old approval discarded; not replayed"
                run.lastToolStatus == "AWAITING_APPROVAL" -> "process-interrupted: pending approval discarded; not replayed"
                run.lastToolStatus == "STARTED" -> "process-interrupted: read-only tool was interrupted; not replayed"
                else -> "process-interrupted: run was not resumed"
            }
            // Recovery is all-or-nothing if it throws: one unwritable run file
            // would leave every other interrupted run looking active forever.
            // Reconcile what can be reconciled and leave the rest as found.
            val reconciled = runCatching {
                store.transition(
                    runId = run.id,
                    phase = RunPhase.INTERRUPTED,
                    reason = reason,
                    requiresReconciliation = unknownTool,
                )
                store.snapshot(run.id)
            }.getOrNull()
            reconciled?.let { recovered += it }
        }
        return recovered.maxByOrNull { it.updatedAt }
    }

    /**
     * Returns the newest terminal run whose crash/corrupt state still owes the
     * user an acknowledgement across restarts ([requiresReconciliation] == true
     * and [RunSnapshot.reconciledAt] == null).
     */
    fun pendingReconciliation(store: RunStore): RunSnapshot? =
        store.list()
            .filter {
                it.phase in FileRunStore.TERMINAL_PHASES &&
                    it.requiresReconciliation &&
                    it.reconciledAt == null
            }
            .maxByOrNull { it.updatedAt }

    /**
     * Explicit user-initiated resumption is allowed only when the run failed or was
     * interrupted cleanly (never when [RunSnapshot.requiresReconciliation] is set).
     */
    fun isResumable(snapshot: RunSnapshot): Boolean {
        if (snapshot.phase != RunPhase.INTERRUPTED && snapshot.phase != RunPhase.FAILED) return false
        if (snapshot.requiresReconciliation) return false
        if (snapshot.goal.isNullOrBlank() || snapshot.goal == FileRunStore.PRIVATE_TURN) return false
        return (snapshot.checkpoint?.step ?: 0) > 0 || snapshot.events.isNotEmpty()
    }

    fun buildResumeContext(snapshot: RunSnapshot): String {
        val goal = sanitizeRunEventDetail(snapshot.goal.orEmpty(), maxLen = 600)
        val cp = snapshot.checkpoint
        val stepNum = maxOf(snapshot.step, cp?.step ?: 0)
        val progressLines = when {
            cp != null && cp.summaryLines.isNotEmpty() -> cp.summaryLines.map { sanitizeRunEventDetail(it, 200) }
            else -> snapshot.events
                .filter { it.type == "tool_finished" }
                .takeLast(8)
                .map { evt ->
                    val status = evt.status ?: "UNKNOWN"
                    "${evt.toolName ?: "tool"} [$status]: ${sanitizeRunEventDetail(evt.detail, 120)}"
                }
        }
        return buildString {
            append("[断点续跑恢复上下文]\n")
            append("原始任务目标：").append(goal).append('\n')
            if (stepNum > 0) append("上次中断前已推进到第 ").append(stepNum).append(" 步。\n")
            if (!cp?.modelName.isNullOrBlank()) {
                append("此前使用模型：").append(sanitizeRunEventDetail(cp!!.modelName!!, 80)).append('\n')
            }
            if (progressLines.isNotEmpty()) {
                append("已完成或已记录的步骤摘要：\n")
                for (line in progressLines) {
                    if (line.isNotBlank()) append("- ").append(line).append('\n')
                }
            }
            append("请从以上检查点继续推进未完成的任务步骤，避免重复已确认完成的操作；若仍缺少信息或需再次确认风险动作，请正常调用工具处理。")
        }
    }
}
