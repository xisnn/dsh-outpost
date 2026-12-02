package com.dshpocket.agent.core

/**
 * Minimal P6-0 loop: model -> one or more tool calls -> tool results -> model.
 * It owns no Android objects and no provider protocol; those live behind the ports.
 */
class AgentLoop(
    private val model: ModelClient,
    private val executor: ActionExecutor,
    private val store: RunStore,
    private val systemPrompt: String = DEFAULT_SYSTEM_PROMPT,
    private val control: RunControl = RunControl { true },
    private val observer: RunObserver = object : RunObserver {},
    private val contextBudget: ContextBudget = ContextBudget(),
    private val retryConfig: RetryConfig = RetryConfig(),
    private val collectionScreen: (() -> CollectionBudgetGuard.Screen?)? = null,
    private val isCollectionApplication: (String) -> Boolean = { true },
) {
    fun run(spec: RunSpec, navigationBudget: CollectionBudgetGuard? = null): RunResult {
        require(spec.id.isNotBlank()) { "run id required" }
        require(spec.goal.isNotBlank()) { "goal required" }
        require(spec.maxSteps > 0) { "maxSteps must be positive" }
        var messages = mutableListOf<AgentMessage>(AgentMessage.System(systemPrompt))
        messages += spec.priorMessages.filter { it is AgentMessage.User || it is AgentMessage.Assistant }
        messages += AgentMessage.User(spec.goal, spec.goalImages)
        val toolResults = mutableListOf<ToolResult>()
        val consecutiveFailures = mutableMapOf<String, Int>()
        val redundantActiveReadCount = mutableMapOf<String, Int>()
        val readLoopKeyByCallId = mutableMapOf<String, String>()
        val readHadImagesByCallId = mutableMapOf<String, Boolean>()
        val completedStepSummaries = mutableListOf<String>()
        var totalInputTokens = 0
        var totalOutputTokens = 0
        var compactionCount = 0
        var visionFallbackApplied = false
        var emptyReplyNudgeApplied = false
        val availableToolNames = executor.registry.specs.map { it.name }
        val collectionBudget = navigationBudget ?: collectionScreen?.let { CollectionBudgetGuard(spec.maxSteps, isCollectionApplication) }
        store.begin(spec)
        store.transition(spec.id, RunPhase.RUNNING)

        for (step in 1..spec.maxSteps) {
            if (!control.beforeStep()) {
                return interrupted(
                    spec,
                    messages,
                    toolResults,
                    completedStep = step - 1,
                    summaries = completedStepSummaries,
                    inputTokens = totalInputTokens,
                    outputTokens = totalOutputTokens,
                    compactionCount = compactionCount,
                )
            }
            store.step(spec.id, step)
            observer.onStepStarted(step)
            val (compactedMessages, compactionReport) = ContextCompactor.compactForRequest(messages, contextBudget)
            if (compactionReport.applied && (compactionReport.stage == "tool_prune" || compactionReport.stage == "turn_summary")) {
                compactionCount += 1
                observer.onContextCompacted(compactionReport)
                if (compactionReport.stage == "turn_summary") {
                    messages = compactedMessages.toMutableList()
                }
            }
            fun buildRequest(history: List<AgentMessage>): ModelRequest {
                val requestMessages = if (collectionBudget?.wrapUpDue(step) == true) {
                    history.mapIndexed { index, message ->
                        if (index == 0 && message is AgentMessage.System) {
                            message.copy(text = message.text + "\n\nThe collection wrap-up budget is active. Stop searching or browsing for material. Use the saved notes to finish the requested document, then export or share it and verify any recipient and delivery result.")
                        } else message
                    }
                } else history
                return ModelRequest(requestMessages, executor.registry.specs)
            }
            var request = buildRequest(compactedMessages)

            var reply: ModelReply
            var attempt = 0
            while (true) {
                val steers = control.claimSteers()
                if (steers.isNotEmpty()) {
                    messages.addAll(steers.map { AgentMessage.User(it) })
                    request = buildRequest(ContextCompactor.compactForRequest(messages, contextBudget).first)
                }
                reply = try {
                    if (model is StreamingModelClient) {
                        model.complete(request, { observer.onText(it) }, { observer.onThinking(it) })
                    } else {
                        model.complete(request)
                    }
                } catch (error: Exception) {
                    if (control.isStopped()) {
                        return interrupted(
                            spec,
                            messages,
                            toolResults,
                            completedStep = step - 1,
                            summaries = completedStepSummaries,
                            inputTokens = totalInputTokens,
                            outputTokens = totalOutputTokens,
                            compactionCount = compactionCount,
                        )
                    }
                    if (control.directionChanged()) continue
                    persistCheckpointIfStarted(spec, step - 1, completedStepSummaries, totalInputTokens, totalOutputTokens, compactionCount)
                    store.transition(spec.id, RunPhase.FAILED, "model-error")
                    return RunResult(spec.id, RunPhase.FAILED, null, "model-error: ${error.message}", messages.toList(), toolResults.toList())
                }
                if (!control.isStopped() && control.directionChanged()) continue
                if (control.isStopped()) {
                    return interrupted(
                        spec,
                        messages,
                        toolResults,
                        completedStep = step - 1,
                        summaries = completedStepSummaries,
                        inputTokens = totalInputTokens,
                        outputTokens = totalOutputTokens,
                        compactionCount = compactionCount,
                    )
                }
                if (
                    !visionFallbackApplied &&
                    reply is ModelReply.Failure &&
                    ToolRecoveryPolicy.isVisionUnsupportedModelFailure(reply.code, reply.message) &&
                    messages.any {
                        (it is AgentMessage.Tool && it.images.isNotEmpty()) ||
                            (it is AgentMessage.User && it.images.isNotEmpty())
                    }
                ) {
                    visionFallbackApplied = true
                    val notice = "\n[Harness Notice: Current model (${spec.modelName ?: "active model"}) does not support image/vision input (${reply.code}). Image pixels were stripped automatically so this run can continue; please inform the user clearly and suggest switching to a vision-capable model.]"
                    for (i in messages.indices) {
                        when (val existing = messages[i]) {
                            is AgentMessage.User -> if (existing.images.isNotEmpty()) {
                                messages[i] = existing.copy(text = (existing.text + notice).trim(), images = emptyList())
                            }
                            is AgentMessage.Tool -> if (existing.images.isNotEmpty()) {
                                messages[i] = existing.copy(content = (existing.content + notice).trim(), images = emptyList())
                            }
                            else -> Unit
                        }
                    }
                    observer.onModelRetry(attempt + 1, "vision-unsupported-fallback")
                    val (recompacted, _) = ContextCompactor.compactForRequest(messages, contextBudget)
                    request = buildRequest(recompacted)
                    continue
                }
                if (
                    reply is ModelReply.Failure &&
                    attempt < retryConfig.maxModelRetries &&
                    ToolRecoveryPolicy.isRetryableModelFailure(reply.code, reply.message)
                ) {
                    attempt += 1
                    observer.onModelRetry(attempt, reply.code)
                    val waitMs = retryConfig.baseDelayMs * attempt
                    if (!sleepAbortable(waitMs)) {
                        return interrupted(
                            spec,
                            messages,
                            toolResults,
                            completedStep = step - 1,
                            summaries = completedStepSummaries,
                            inputTokens = totalInputTokens,
                            outputTokens = totalOutputTokens,
                            compactionCount = compactionCount,
                        )
                    }
                    continue
                }
                if (
                    !emptyReplyNudgeApplied &&
                    reply is ModelReply.Failure &&
                    reply.code == "empty-reply" &&
                    !control.isStopped()
                ) {
                    emptyReplyNudgeApplied = true
                    messages += AgentMessage.User(
                        "[Harness Notice: Your previous response ended without any visible text or complete tool call (possibly truncated during long thinking). Do not over-think: output your next tool call or your concise final answer directly.]",
                    )
                    observer.onModelRetry(attempt + 1, "empty-reply-nudge")
                    val (recompacted, _) = ContextCompactor.compactForRequest(messages, contextBudget)
                    request = buildRequest(recompacted)
                    continue
                }
                if (reply is ModelReply.Text && !control.acceptFinalReply()) continue
                break
            }

            val replyUsage = when (reply) {
                is ModelReply.Text -> reply.usage
                is ModelReply.Calls -> reply.usage
                is ModelReply.Failure -> null
            }
            if (replyUsage != null && (replyUsage.inputTokens > 0 || replyUsage.outputTokens > 0 || replyUsage.totalTokens > 0)) {
                totalInputTokens += replyUsage.inputTokens.coerceAtLeast(0)
                totalOutputTokens += replyUsage.outputTokens.coerceAtLeast(0)
                observer.onUsage(replyUsage)
            }
            when (reply) {
                is ModelReply.Text -> {
                    messages += AgentMessage.Assistant(reply.text)
                    completedStepSummaries += sanitizeRunEventDetail("step $step: completed answer", 140)
                    store.saveCheckpoint(
                        spec.id,
                        RunCheckpoint(
                            step = step,
                            modelName = spec.modelName,
                            profileId = spec.profileId,
                            summaryLines = completedStepSummaries.takeLast(16),
                            inputTokens = totalInputTokens,
                            outputTokens = totalOutputTokens,
                            compactionCount = compactionCount,
                        ),
                    )
                    store.setResult(spec.id, reply.text)
                    store.transition(spec.id, RunPhase.COMPLETED, "model-completed")
                    return RunResult(spec.id, RunPhase.COMPLETED, reply.text, null, messages.toList(), toolResults.toList())
                }

                is ModelReply.Failure -> {
                    persistCheckpointIfStarted(
                        spec,
                        step - 1,
                        completedStepSummaries,
                        totalInputTokens,
                        totalOutputTokens,
                        compactionCount,
                    )
                    store.transition(spec.id, RunPhase.FAILED, reply.code)
                    return RunResult(spec.id, RunPhase.FAILED, null, "${reply.code}: ${reply.message}", messages.toList(), toolResults.toList())
                }

                is ModelReply.Calls -> {
                    if (reply.calls.isEmpty()) {
                        persistCheckpointIfStarted(
                            spec,
                            step - 1,
                            completedStepSummaries,
                            totalInputTokens,
                            totalOutputTokens,
                            compactionCount,
                        )
                        store.transition(spec.id, RunPhase.FAILED, "empty-tool-calls")
                        return RunResult(spec.id, RunPhase.FAILED, null, "empty-tool-calls", messages.toList(), toolResults.toList())
                    }
                    messages += AgentMessage.Assistant(reply.text, reply.calls)
                    for (call in reply.calls) {
                        if (!control.beforeTool(call)) {
                            return interrupted(
                                spec,
                                messages,
                                toolResults,
                                completedStep = step - 1,
                                summaries = completedStepSummaries,
                                inputTokens = totalInputTokens,
                                outputTokens = totalOutputTokens,
                                compactionCount = compactionCount,
                            )
                        }
                        if (control.directionChanged()) {
                            val skipped = ToolResult(call.id, call.name, ToolStatus.DENIED, "skipped_for_new_message", digestArguments(call.arguments))
                            toolResults += skipped
                            messages += AgentMessage.Tool(call.id, call.name, skipped.content)
                            store.toolFinished(spec.id, call.id, skipped.status.name)
                            continue
                        }
                        val tool = executor.registry.find(call.name)
                        val digest = digestArguments(call.arguments)
                        val trackScreen = tool != null && collectionBudget?.needsScreen(call) == true
                        val beforeScreen = if (trackScreen) collectionScreen?.invoke() else null
                        val collectionBlock = if (tool != null) collectionBudget?.before(call, step, beforeScreen) else null
                        if (collectionBlock != null) {
                            val blocked = ToolResult(call.id, call.name, ToolStatus.ERROR, collectionBlock.content(), digest)
                            observer.onToolStarted(call)
                            observer.onToolFinished(call, blocked)
                            store.toolFinished(spec.id, call.id, blocked.status.name)
                            toolResults += blocked
                            completedStepSummaries += "step $step: ${call.name} blocked by ${collectionBlock.code}"
                            messages += AgentMessage.Tool(call.id, call.name, blocked.content)
                            continue
                        }
                        val loopKey = "${call.name}:$digest"
                        val alreadyActiveInContext = call.name in IDEMPOTENT_READ_LOOP_TOOLS &&
                            request.messages.any { msg ->
                                msg is AgentMessage.Tool &&
                                    readLoopKeyByCallId[msg.callId] == loopKey &&
                                    !msg.content.contains("omitted to fit the context window") &&
                                    !msg.content.contains("omitted after inspection") &&
                                    !msg.content.contains("omitted to fit context window") &&
                                    (readHadImagesByCallId[msg.callId] != true || msg.images.isNotEmpty())
                            }
                        if (!alreadyActiveInContext) {
                            redundantActiveReadCount.remove(loopKey)
                        }
                        if (alreadyActiveInContext && (redundantActiveReadCount[loopKey] ?: 0) >= 1) {
                            val blocked = ToolResult(
                                call.id,
                                call.name,
                                ToolStatus.ERROR,
                                "LOOP_GUARD: redundant identical call to ${call.name} skipped because this exact result is already active in your context window; use the content/image already provided above.",
                                digest,
                            )
                            observer.onToolStarted(call)
                            observer.onToolFinished(call, blocked)
                            store.toolFinished(spec.id, call.id, blocked.status.name)
                            toolResults += blocked
                            val feedback = ToolRecoveryPolicy.formatToolFeedback(
                                call = call,
                                tool = tool,
                                result = blocked,
                                availableToolNames = availableToolNames,
                                repeatFailureCount = 3,
                            )
                            messages += AgentMessage.Tool(call.id, call.name, clip(feedback))
                            continue
                        }
                        val priorFailures = consecutiveFailures[loopKey] ?: 0
                        if (priorFailures >= 3) {
                            val blocked = ToolResult(
                                call.id,
                                call.name,
                                ToolStatus.ERROR,
                                "LOOP_GUARD: identical failing call to ${call.name} blocked after 3 consecutive failures; change approach or report to user",
                                digest,
                            )
                            observer.onToolStarted(call)
                            observer.onToolFinished(call, blocked)
                            store.toolFinished(spec.id, call.id, blocked.status.name)
                            toolResults += blocked
                            val feedback = ToolRecoveryPolicy.formatToolFeedback(
                                call = call,
                                tool = tool,
                                result = blocked,
                                availableToolNames = availableToolNames,
                                repeatFailureCount = priorFailures + 1,
                            )
                            messages += AgentMessage.Tool(call.id, call.name, clip(feedback))
                            continue
                        }
                        val mayHaveSideEffect = tool != null && tool.risk != ToolRisk.READ
                        val needsApproval = tool != null && executor.requiresApproval(tool, call)
                        if (needsApproval) {
                            store.toolAwaitingApproval(spec.id, call.id, call.name, digest, mayHaveSideEffect)
                        }
                        observer.onToolStarted(call)
                        val result = executor.execute(spec.id, call) {
                            store.toolStarted(spec.id, call.id, call.name, digest, mayHaveSideEffect)
                        }
                        val afterScreen = if (trackScreen) collectionScreen?.invoke() else null
                        collectionBudget?.after(call, result.status, beforeScreen, afterScreen, step, result.content)
                        if (result.status == ToolStatus.OK) {
                            result.deliverable?.let { store.recordDeliverable(spec.id, it) }
                        }
                        observer.onToolFinished(call, result)
                        store.toolFinished(spec.id, call.id, result.status.name)
                        toolResults += result
                        val repeatFailureCount = if (result.status == ToolStatus.OK) {
                            consecutiveFailures.remove(loopKey)
                            val targetHint = (call.arguments["path"] ?: call.arguments["package"] ?: call.arguments["query"])
                                ?.toString()
                                ?.let { sanitizeRunEventDetail(it, 60) }
                            val note = if (targetHint.isNullOrBlank()) {
                                "step $step: ${call.name} OK"
                            } else {
                                "step $step: ${call.name}($targetHint) OK"
                            }
                            completedStepSummaries += note
                            0
                        } else {
                            val nextFailures = priorFailures + 1
                            consecutiveFailures[loopKey] = nextFailures
                            nextFailures
                        }
                        if (tool != null && tool.risk != ToolRisk.READ) {
                            redundantActiveReadCount.clear()
                            readLoopKeyByCallId.clear()
                            readHadImagesByCallId.clear()
                        }
                        var feedback = ToolRecoveryPolicy.formatToolFeedback(
                            call = call,
                            tool = tool,
                            result = result,
                            availableToolNames = availableToolNames,
                            repeatFailureCount = repeatFailureCount,
                        )
                        if (result.status == ToolStatus.OK && call.name in IDEMPOTENT_READ_LOOP_TOOLS) {
                            readLoopKeyByCallId[result.callId] = loopKey
                            readHadImagesByCallId[result.callId] = result.images.isNotEmpty()
                            if (alreadyActiveInContext) {
                                val redundant = (redundantActiveReadCount[loopKey] ?: 0) + 1
                                redundantActiveReadCount[loopKey] = redundant
                                if (redundant == 1) {
                                    feedback += "\n[Harness Notice: This exact ${call.name} result is already active in your context window above. Inspect the attached content/image directly instead of calling ${call.name} on the same path again.]"
                                }
                            }
                        }
                        val imagesForMessage = result.images.take(MAX_IMAGES_PER_TOOL_RESULT)
                        messages += AgentMessage.Tool(
                            result.callId,
                            result.name,
                            clip(feedback),
                            images = imagesForMessage,
                        )
                    }
                    store.saveCheckpoint(
                        spec.id,
                        RunCheckpoint(
                            step = step,
                            modelName = spec.modelName,
                            profileId = spec.profileId,
                            summaryLines = completedStepSummaries.takeLast(16),
                            inputTokens = totalInputTokens,
                            outputTokens = totalOutputTokens,
                            compactionCount = compactionCount,
                        ),
                    )
                }
            }
        }
        if (spec.synthesizeOnStepLimit && toolResults.isNotEmpty() && !control.isStopped()) {
            observer.onStepStarted(spec.maxSteps)
            messages += AgentMessage.User(
                "[Harness Notice: Maximum tool step budget (${spec.maxSteps} steps) reached for this turn; tools are now disabled. Summarize everything you have already discovered or completed clearly for the user, and state concisely what remains if they want to reply \"继续\".]",
            )
            val (compactedSynth, _) = ContextCompactor.compactForRequest(messages, contextBudget)
            val synthRequest = ModelRequest(compactedSynth, emptyList())
            val synthReply = runCatching {
                if (model is StreamingModelClient) {
                    model.complete(synthRequest, { observer.onText(it) }, { observer.onThinking(it) })
                } else {
                    model.complete(synthRequest)
                }
            }.getOrNull()
            val synthUsage = when (synthReply) {
                is ModelReply.Text -> synthReply.usage
                is ModelReply.Calls -> synthReply.usage
                else -> null
            }
            if (synthUsage != null && (synthUsage.inputTokens > 0 || synthUsage.outputTokens > 0 || synthUsage.totalTokens > 0)) {
                totalInputTokens += synthUsage.inputTokens.coerceAtLeast(0)
                totalOutputTokens += synthUsage.outputTokens.coerceAtLeast(0)
                observer.onUsage(synthUsage)
            }
            if (synthReply is ModelReply.Text && synthReply.text.isNotBlank() && !control.isStopped()) {
                messages += AgentMessage.Assistant(synthReply.text)
                completedStepSummaries += sanitizeRunEventDetail("step ${spec.maxSteps}: synthesized summary at step budget", 140)
                store.saveCheckpoint(
                    spec.id,
                    RunCheckpoint(
                        step = spec.maxSteps,
                        modelName = spec.modelName,
                        profileId = spec.profileId,
                        summaryLines = completedStepSummaries.takeLast(16),
                        inputTokens = totalInputTokens,
                        outputTokens = totalOutputTokens,
                        compactionCount = compactionCount,
                    ),
                )
                store.setResult(spec.id, synthReply.text)
                store.transition(spec.id, RunPhase.COMPLETED, "step-limit-synthesized")
                return RunResult(spec.id, RunPhase.COMPLETED, synthReply.text, null, messages.toList(), toolResults.toList())
            }
        }
        persistCheckpointIfStarted(
            spec,
            spec.maxSteps,
            completedStepSummaries,
            totalInputTokens,
            totalOutputTokens,
            compactionCount,
        )
        store.transition(spec.id, RunPhase.FAILED, "step-limit")
        return RunResult(spec.id, RunPhase.FAILED, null, "step-limit", messages.toList(), toolResults.toList())
    }

    private fun sleepAbortable(totalMs: Long): Boolean {
        if (totalMs <= 0L) return !control.isStopped()
        var remaining = totalMs
        while (remaining > 0L) {
            if (control.isStopped()) return false
            if (control.directionChanged()) return true
            val slice = minOf(remaining, 50L)
            try {
                Thread.sleep(slice)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return false
            }
            remaining -= slice
        }
        return !control.isStopped()
    }

    private fun persistCheckpointIfStarted(
        spec: RunSpec,
        completedStep: Int,
        summaries: List<String>,
        inputTokens: Int,
        outputTokens: Int,
        compactionCount: Int,
    ) {
        if (completedStep <= 0 && summaries.isEmpty()) return
        store.saveCheckpoint(
            spec.id,
            RunCheckpoint(
                step = completedStep.coerceAtLeast(0),
                modelName = spec.modelName,
                profileId = spec.profileId,
                summaryLines = summaries.takeLast(16),
                inputTokens = inputTokens,
                outputTokens = outputTokens,
                compactionCount = compactionCount,
            ),
        )
    }

    /**
     * Only the model request is trimmed. [RunResult.toolResults] keeps every
     * full payload, so the UI and the run store still see what really came back.
     */
    private fun clip(content: String): String =
        if (content.length <= MAX_TOOL_RESULT_CHARS) {
            content
        } else {
            content.take(MAX_TOOL_RESULT_CHARS) +
                "\n…[truncated ${content.length - MAX_TOOL_RESULT_CHARS} chars; re-read a narrower range if you need more]"
        }

    private fun interrupted(
        spec: RunSpec,
        messages: List<AgentMessage>,
        toolResults: List<ToolResult>,
        completedStep: Int,
        summaries: List<String>,
        inputTokens: Int,
        outputTokens: Int,
        compactionCount: Int,
    ): RunResult {
        persistCheckpointIfStarted(
            spec,
            completedStep,
            summaries,
            inputTokens,
            outputTokens,
            compactionCount,
        )
        val reason = control.stopReason().ifBlank { "stopped-by-user" }
        store.transition(spec.id, RunPhase.INTERRUPTED, reason)
        return RunResult(
            spec.id,
            RunPhase.INTERRUPTED,
            null,
            reason,
            messages,
            toolResults,
        )
    }

    companion object {
        /** workspace_read alone can return 256KB; one result must not own the window. */
        const val MAX_TOOL_RESULT_CHARS = 16_000

        /** Tool results kept verbatim; older ones are replaced by a placeholder. */
        const val RECENT_TOOL_RESULTS = 4

        /** Max images retained per single tool result to bound multimodal token usage. */
        const val MAX_IMAGES_PER_TOOL_RESULT = 4

        /** Idempotent read tools guarded against silent proxy-drop repeat loops. */
        private val IDEMPOTENT_READ_LOOP_TOOLS = setOf("workspace_read", "workspace_list", "web_fetch")

        const val DEFAULT_SYSTEM_PROMPT =
            "You are a local phone butler. Use only the provided tools; never claim a tool succeeded unless its result says OK. " +
                "All file paths are relative to the workspace. Ask for approval through the tool layer, never bypass it."
    }
}
