package com.dshpocket.agent

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.dshpocket.agent.core.ActionExecutor
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AgentLoop
import com.dshpocket.agent.core.AgentMessage
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.ApprovalDecision
import com.dshpocket.agent.core.ApprovalGate
import com.dshpocket.agent.core.ApprovalNodeBinding
import com.dshpocket.agent.core.ApprovalRequest
import com.dshpocket.agent.core.ApprovalTtl
import com.dshpocket.agent.core.CloudModelClient
import com.dshpocket.agent.core.FileRunStore
import com.dshpocket.agent.core.InterruptPolicy
import com.dshpocket.agent.core.McpToolAdapter
import com.dshpocket.agent.core.ModelClient
import com.dshpocket.agent.core.ModelConfig
import com.dshpocket.agent.core.ModelReply
import com.dshpocket.agent.core.ModelRequest
import com.dshpocket.agent.core.RunControl
import com.dshpocket.agent.core.RunDeadline
import com.dshpocket.agent.core.RunEventRecord
import com.dshpocket.agent.core.RunObserver
import com.dshpocket.agent.core.RunPhase
import com.dshpocket.agent.core.RunRecovery
import com.dshpocket.agent.core.RunSnapshot
import com.dshpocket.agent.core.RunSpec
import com.dshpocket.agent.core.StorageMigrator
import com.dshpocket.agent.core.StreamableHttpMcpClient
import com.dshpocket.agent.core.StreamingModelClient
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRegistry
import com.dshpocket.agent.core.ToolResult
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.Workspace
import com.dshpocket.agent.core.WorkspaceListTool
import com.dshpocket.agent.core.WorkspaceReadTool
import com.dshpocket.agent.core.WorkspaceWriteTool
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.background.BackgroundModeStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/**
 * P6-0 process-wide owner for the self-hosted agent. The service holds the
 * foreground lifecycle; this object holds the run and its pending approval.
 * The model is deliberately a fixed demo model until P6-1 adapters land.
 */
class AgentRuntime private constructor(context: Context) {
    companion object {
        @Volatile
        private var instance: AgentRuntime? = null

        fun get(context: Context): AgentRuntime =
            instance ?: synchronized(this) {
                instance ?: AgentRuntime(context.applicationContext).also { instance = it }
            }

        private const val MAX_QUEUED_TASKS = 8

        private const val LOCAL_TOOLS_PROMPT_ADDENDUM =
            "\n\nStandalone mobile tools available even without a paired PC or accessibility focus:\n" +
                "- Read-only: phone_device_info (time/battery/network/reminders), phone_clipboard_read, memory_search.\n" +
                "- Approval-gated: phone_clipboard_write, phone_open_url (safe web/mailto/geo links; payment schemes denied), phone_share, phone_remind (local notification reminder 5s..7d), memory_save."
    }

    private val app = context.applicationContext
    // Stop-the-world schema check & v1 -> v2 migration BEFORE stores or recovery run.
    private val migrationReport: StorageMigrator.MigrationReport =
        StorageMigrator.migrateIfNeeded(app.filesDir.toPath())
    private val workspace = Workspace(File(app.filesDir, "agent-workspace").toPath())
    private val runs = FileRunStore(File(app.filesDir, StorageMigrator.RUNS_DIR).toPath())
    private val memory = AgentMemoryStore(app)
    private val thread = AgentThreadStore(app)
    private val mcpStore = AgentMcpStore(app)
    private val skills = AgentSkillStore(app)
    private val reminders = AgentReminderStore(app)
    private val localUtilityTools = LocalUtilityTools(app, memory, reminders)
    private val queue = ArrayDeque<QueuedTask>()
    private var recovery: RunSnapshot? = if (migrationReport.status == StorageMigrator.MigrationStatus.DOWNGRADE_BLOCKED) {
        null
    } else {
        RunRecovery.recover(runs) ?: RunRecovery.pendingReconciliation(runs)
    }
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val lock = ReentrantLock()
    private val approvalChanged = lock.newCondition()
    private val controlChanged = lock.newCondition()

    private var runId: String? = null
    private var currentGoal: String? = null
    private var active = false
    private var currentStep = 0
    private var pending: ApprovalRequest? = null
    // P6-next candidate 3: node identity captured when the approval is rendered.
    @Volatile private var approvalBoundElement = false
    @Volatile private var approvalNodeIdentity: String? = null
    // P6-next #17/#23: approval issue time and run start for TTL/deadline gates.
    @Volatile private var approvalIssuedAt: Long? = null
    @Volatile private var runStartedAt: Long? = null
    @Volatile private var activeModel: ModelClient? = null
    @Volatile private var activeMcpClients: List<StreamableHttpMcpClient> = emptyList()
    @Volatile private var activeRedactionTokens: List<String> = emptyList()
    @Volatile private var networkInFlight = false
    @Volatile private var toolLoopRunning = false
    @Volatile private var streamListener: ((StreamUpdate) -> Unit)? = null
    private var decision: ApprovalDecision? = null
    private var pendingHandoff: String? = null
    private var handoffResume: Boolean? = null
    private var paused = false
    private var stopped = false
    private var stopReason: String = "stopped-by-user"
    private var backgroundLost = false
    private var finalText: String? = null
    private var lastError: String? = null
    private var fallbackPhase: String = "idle"
    @Volatile
    private var finished: (() -> Unit)? = null

    /** Set when a run ended while no service had registered a callback yet. */
    @Volatile
    private var finishUnobserved = false
    private val liveText = StringBuilder()
    private val liveEvents = mutableListOf<JSONObject>()
    private var eventSequence = 0

    data class StreamUpdate(
        val runId: String?,
        val phase: String,
        val step: Int,
        val streamText: String?,
        val immediate: Boolean,
    )

    fun setStreamListener(listener: ((StreamUpdate) -> Unit)?) {
        streamListener = listener
    }

    private fun buildStreamUpdateLocked(immediate: Boolean): StreamUpdate {
        val phase = when {
            pending != null || pendingHandoff != null -> "waiting_user"
            stopped -> fallbackPhase
            active -> RunPhase.RUNNING.name.lowercase()
            else -> fallbackPhase
        }
        val text = if (active && liveText.isNotEmpty()) liveText.toString() else null
        return StreamUpdate(runId, phase, currentStep, text, immediate)
    }

    private fun emitStream(update: StreamUpdate?) {
        if (update != null) streamListener?.invoke(update)
    }

    private fun isRunStopped(): Boolean {
        lock.lock()
        return try {
            stopped
        } finally {
            lock.unlock()
        }
    }

    private fun currentStopReason(): String {
        lock.lock()
        return try {
            stopReason
        } finally {
            lock.unlock()
        }
    }

    private inner class TrackedModelClient(
        private val delegate: ModelClient,
    ) : StreamingModelClient {
        override fun complete(request: ModelRequest): ModelReply = complete(request) { }

        override fun complete(request: ModelRequest, onText: (String) -> Unit): ModelReply {
            if (isRunStopped()) {
                return ModelReply.Failure("cancelled", currentStopReason())
            }
            networkInFlight = true
            return try {
                if (delegate is StreamingModelClient) {
                    delegate.complete(request, onText)
                } else {
                    delegate.complete(request)
                }
            } finally {
                networkInFlight = false
            }
        }

        override fun cancelInFlight() {
            delegate.cancelInFlight()
        }
    }

    private fun buildSafetyContext(tool: AgentTool, call: ToolCall): ActionSafetyPolicy.ActionContext {
        val isPhone = tool.risk == ToolRisk.PHONE
        val displayId = if (isPhone) PhoneBridge.currentDisplayId() else 0
        val snap = if (isPhone) OutpostAccessibilityService.instance?.snapshotSummary(displayId) else null
        val elementId = call.arguments["element"] as? String
        val el = if (!elementId.isNullOrBlank()) snap?.elements?.firstOrNull { it.id == elementId } else null
        val targetPkg = if (tool.spec.name == "phone_open") call.arguments["package"] as? String else null
        return ActionSafetyPolicy.ActionContext(
            toolName = tool.spec.name,
            risk = tool.risk,
            arguments = call.arguments,
            targetPackage = targetPkg,
            screenPackage = snap?.packageName,
            targetText = el?.text,
            targetDescription = el?.description,
            screenSensitiveReason = snap?.sensitiveReason,
            sensitivePackage = !targetPkg.isNullOrBlank() && PhoneBridge.isSensitivePackage(targetPkg),
        )
    }

    private data class QueuedTask(
        val id: String,
        val goal: String,
        val config: ModelConfig,
        val backgroundExpected: Boolean,
    )

    fun setOnFinished(callback: (() -> Unit)?) {
        finished = callback
        // The bridge starts the run right after startForegroundService, so a
        // fast finish (a workspace error, or the demo model) can precede
        // onCreate. Replay it, or the service stays in the foreground with no
        // run left to report.
        if (callback != null && finishUnobserved) {
            finishUnobserved = false
            callback()
        }
    }

    /**
     * A Run must use the background screen when auto-start is on or when a
     * background display is already active. Capturing this at enqueue time
     * keeps a queued task from silently falling back to the main screen if the
     * display disappears before the task starts.
     */
    private fun expectedBackground(): Boolean =
        BackgroundModeStore(app).enabled() ||
            PhoneBridge.hasBackgroundDisplay() ||
            PhoneBridge.runUsesBackground()

    fun isStorageDowngradeBlocked(): Boolean =
        migrationReport.status == StorageMigrator.MigrationStatus.DOWNGRADE_BLOCKED

    fun startDemo(): JSONObject {
        if (isStorageDowngradeBlocked()) return error("STORAGE_DOWNGRADE_BLOCKED")
        val demoGoal = "P6 demo: read input and write output"
        val backgroundExpected = expectedBackground()
        val id = beginRun(demoGoal) ?: return snapshot()
        lock.lock()
        try { queue.clear() } finally { lock.unlock() }
        try {
            val input = workspace.resolve("input.txt")
            if (!Files.exists(input)) Files.write(input, "P6_INPUT_OK\n".toByteArray(Charsets.UTF_8))
            Files.deleteIfExists(workspace.resolve("p6-demo-output.txt"))
        } catch (error: Exception) {
            finishWithFailure(id, "workspace-error: ${error.message}")
            return snapshot()
        }
        worker.execute {
            executeRun(
                id = id,
                model = DemoModel(),
                goal = demoGoal,
                maxSteps = 6,
                backgroundExpected = backgroundExpected,
            )
        }
        return snapshot()
    }

    /**
     * P6-1 cloud run. The provider/model is fixed before the run starts; a
     * provider failure ends this run and is never retried against another
     * provider. The API key stays in the native Keystore-backed store.
     */
    fun startCloud(goal: String): JSONObject {
        if (isStorageDowngradeBlocked()) return error("STORAGE_DOWNGRADE_BLOCKED")
        if (goal.isBlank()) return error("EMPTY_GOAL")
        val config = AgentSettingsStore(app).modelConfig() ?: return error("MODEL_NOT_CONFIGURED")
        // Read the preference and the active display outside the lock; the
        // queued task keeps this expectation until it starts.
        val backgroundExpected = expectedBackground()
        val id: String
        lock.lock()
        try {
            if (active) {
                if (queue.size >= MAX_QUEUED_TASKS) return error("QUEUE_FULL")
                queue.addLast(
                    QueuedTask(
                        UUID.randomUUID().toString(),
                        goal.trim(),
                        config,
                        backgroundExpected,
                    ),
                )
                return snapshotLocked()
            }
            id = startRunLocked(goal.trim())
        } finally {
            lock.unlock()
        }
        worker.execute {
            executeRun(
                id = id,
                model = CloudModelClient(config),
                goal = goal.trim(),
                maxSteps = 12,
                recordThread = true,
                backgroundExpected = backgroundExpected,
                includeRemoteMcp = true,
            )
        }
        return snapshot()
    }

    private fun beginRun(goal: String? = null): String? {
        lock.lock()
        try {
            if (active) return null
            return startRunLocked(goal)
        } finally {
            lock.unlock()
        }
    }

    private fun startRunLocked(goal: String? = null): String {
        val id = UUID.randomUUID().toString()
        runId = id
        currentGoal = goal
        active = true
        currentStep = 0
        // A finish recorded for a previous run must not stop the service that
        // this run is about to ask for.
        finishUnobserved = false
        liveText.setLength(0)
        liveEvents.clear()
        eventSequence = 0
        pending = null
        decision = null
        pendingHandoff = null
        handoffResume = null
        paused = false
        stopped = false
        stopReason = "stopped-by-user"
        networkInFlight = false
        toolLoopRunning = false
        backgroundLost = false
        finalText = null
        lastError = null
        fallbackPhase = RunPhase.QUEUED.name.lowercase()
        return id
    }

    private fun executeRun(
        id: String,
        model: ModelClient,
        goal: String,
        maxSteps: Int,
        recordThread: Boolean = false,
        backgroundExpected: Boolean = expectedBackground(),
        includeRemoteMcp: Boolean = false,
    ) {
        val trackedModel = TrackedModelClient(model)
        runStartedAt = System.currentTimeMillis()
        activeModel = trackedModel
        OutpostAccessibilityService.instance?.cancelRequested = false
        val targetSessionId = if (recordThread) thread.activeSessionId() else null
        val prior = if (recordThread) thread.priorMessages() else emptyList()
        if (recordThread) thread.appendToSession(targetSessionId, "user", goal)
        var result: com.dshpocket.agent.core.RunResult? = null
        var interruptedByStop = false
        var interruptedPartial: String? = null
        var recordedStopReason = "stopped-by-user"
        var backgroundBound = false
        try {
            val toolList = mutableListOf<AgentTool>(
                WorkspaceReadTool(workspace),
                WorkspaceWriteTool(workspace),
                WorkspaceListTool(workspace),
            )
            toolList += localUtilityTools.all()
            if (Build.VERSION.SDK_INT >= 31 && PhoneBridge.isConnected()) {
                toolList += PhoneTools(app) { reason -> awaitHandoff(reason) }.all()
                // Keep the enqueue-time expectation. If the display is gone,
                // runBackgroundLost() becomes true and beforeStep pauses
                // before the first model request instead of using the main
                // display.
                PhoneBridge.beginRun(backgroundExpected)
                backgroundBound = true
            }
            val remoteClients = mutableListOf<StreamableHttpMcpClient>()
            val remoteTokens = mutableListOf<String>()
            val remotePromptLines = mutableListOf<String>()
            val seenNames = toolList.mapTo(HashSet()) { it.spec.name }
            var mountedRemoteCount = 0
            if (includeRemoteMcp) {
                val bindings = mcpStore.activeNodeBindings()
                for (binding in bindings) {
                    if (mountedRemoteCount >= AgentMcpStore.MAX_ACTIVE_REMOTE_TOOLS) break
                    val client = StreamableHttpMcpClient(binding.config)
                    val nodeToolNames = mutableListOf<String>()
                    for (remoteTool in binding.tools) {
                        if (mountedRemoteCount >= AgentMcpStore.MAX_ACTIVE_REMOTE_TOOLS) break
                        val adapter = McpToolAdapter(
                            nodeId = binding.config.id,
                            nodeName = binding.config.name,
                            remoteTool = remoteTool,
                            client = client,
                            allowAutonomousRead = binding.config.allowAutonomousRead,
                        )
                        if (seenNames.add(adapter.spec.name)) {
                            toolList += adapter
                            nodeToolNames += adapter.spec.name
                            mountedRemoteCount += 1
                        }
                    }
                    if (nodeToolNames.isNotEmpty()) {
                        remoteClients += client
                        binding.config.authToken?.trim()?.takeIf { it.isNotEmpty() }?.let { remoteTokens += it }
                        remotePromptLines += "- Node \"${binding.config.name}\": ${nodeToolNames.joinToString(", ")}"
                    }
                }
            }
            activeMcpClients = remoteClients
            activeRedactionTokens = remoteTokens
            val mcpPromptBlock = if (remotePromptLines.isEmpty()) {
                ""
            } else {
                "\n\nConnected remote MCP computer/agent nodes (use these prefixed tools when computer workspace or coding tools are needed; every call goes through user approval unless marked read-only and explicitly permitted):\n" +
                    remotePromptLines.joinToString("\n")
            }
            val gate = ApprovalGate { request -> awaitApproval(request) }
            val toolStartTimes = ConcurrentHashMap<String, Long>()
            val toolArgsPreviews = ConcurrentHashMap<String, String>()
            val observer = object : RunObserver {
                override fun onStepStarted(step: Int) {
                    val update: StreamUpdate?
                    lock.lock()
                    try {
                        currentStep = step
                        if (active) liveText.setLength(0)
                        update = if (active) buildStreamUpdateLocked(immediate = true) else null
                    } finally {
                        lock.unlock()
                    }
                    emitStream(update)
                }

                override fun onText(delta: String) {
                    if (delta.isEmpty()) return
                    val update: StreamUpdate?
                    lock.lock()
                    try {
                        if (active && !stopped) {
                            liveText.append(delta)
                            update = buildStreamUpdateLocked(immediate = false)
                        } else {
                            update = null
                        }
                    } finally {
                        lock.unlock()
                    }
                    emitStream(update)
                }

                override fun onToolStarted(call: com.dshpocket.agent.core.ToolCall) {
                    toolLoopRunning = true
                    toolStartTimes[call.id] = System.currentTimeMillis()
                    val argsPreview = if (call.arguments.isNotEmpty()) {
                        runCatching { JSONObject(call.arguments).toString().take(600) }.getOrNull()
                    } else {
                        null
                    }
                    if (argsPreview != null) toolArgsPreviews[call.id] = argsPreview
                    appendEvent(
                        targetRunId = id,
                        type = "tool_started",
                        toolName = call.name,
                        status = null,
                        detail = call.id,
                        argsPreview = argsPreview,
                    )
                }

                override fun onToolFinished(call: com.dshpocket.agent.core.ToolCall, result: ToolResult) {
                    toolLoopRunning = false
                    val durationMs = toolStartTimes.remove(call.id)?.let {
                        (System.currentTimeMillis() - it).coerceAtLeast(0L)
                    }
                    val argsPreview = toolArgsPreviews.remove(call.id)
                    appendEvent(
                        targetRunId = id,
                        type = "tool_finished",
                        toolName = call.name,
                        status = result.status.name,
                        detail = result.content.take(120),
                        argsPreview = argsPreview,
                        fullDetail = result.content.take(2400),
                        durationMs = durationMs,
                    )
                }
            }
            val runResult = AgentLoop(
                trackedModel,
                ActionExecutor(
                    ToolRegistry(toolList),
                    gate,
                    preApproval = { tool, call ->
                        // Shared rule with PhoneKeyTool: reject unsupported
                        // background keys before asking the user for approval.
                        if (tool.spec.name == "phone_key" &&
                            PhoneBridge.isUnsupportedBackgroundKey(
                                call.arguments["key"] as? String,
                                PhoneBridge.currentDisplayId(),
                            )
                        ) {
                            ToolOutput(ToolStatus.ERROR, "BACKGROUND_KEY_UNSUPPORTED")
                        } else {
                            null
                        }
                    },
                    preExecute = { tool, call ->
                        // The approval may have been pending when the background
                        // display disappeared. Fail closed right before execution;
                        // the next beforeStep pauses the Run.
                        if (tool.risk == ToolRisk.PHONE && PhoneBridge.runBackgroundLost()) {
                            ToolOutput(ToolStatus.ERROR, "BACKGROUND_DISPLAY_LOST")
                        } else {
                            val bindingFailure = if (tool.risk == ToolRisk.PHONE && approvalBoundElement) {
                                // P6-next candidate 3: re-resolve the approved ordinal
                                // and compare node identity. Refusal only; a stale or
                                // unverifiable node requires a fresh snapshot+approval.
                                val live = OutpostAccessibilityService.instance?.nodeIdentity(
                                    call.arguments["element"] as? String ?: "",
                                    PhoneBridge.currentDisplayId(),
                                )
                                when (ApprovalNodeBinding.decision(approvalNodeIdentity, live)) {
                                    ApprovalNodeBinding.Binding.ALLOW -> null
                                    ApprovalNodeBinding.Binding.STALE_NODE ->
                                        ToolOutput(ToolStatus.ERROR, "STALE_NODE: approval bound to a different node; re-snapshot and re-approve")
                                    ApprovalNodeBinding.Binding.UNVERIFIABLE ->
                                        ToolOutput(ToolStatus.ERROR, "APPROVAL_NODE_UNVERIFIABLE")
                                }
                            } else {
                                null
                            }
                            if (bindingFailure != null) {
                                bindingFailure
                            } else if (tool.risk == ToolRisk.PHONE) {
                                // Defense-in-depth: re-evaluate C2 payment hard-deny right before execution.
                                val verdict = ActionSafetyPolicy.evaluate(buildSafetyContext(tool, call))
                                if (verdict.tier == ActionSafetyPolicy.Tier.HARD_DENY) {
                                    ToolOutput(ToolStatus.DENIED, "${verdict.code}: ${verdict.reason}")
                                } else {
                                    null
                                }
                            } else {
                                null
                            }
                        }
                    },
                    safetyPolicy = { tool, call ->
                        ActionSafetyPolicy.evaluate(buildSafetyContext(tool, call))
                    },
                ),
                runs,
                systemPrompt = AgentLoop.DEFAULT_SYSTEM_PROMPT +
                    LOCAL_TOOLS_PROMPT_ADDENDUM +
                    memory.promptBlock() +
                    mcpPromptBlock,
                control = object : RunControl {
                    override fun beforeStep(): Boolean = this@AgentRuntime.beforeStep()
                    override fun isStopped(): Boolean = this@AgentRuntime.isRunStopped()
                    override fun stopReason(): String = this@AgentRuntime.currentStopReason()
                },
                observer = observer,
            ).run(RunSpec(id, goal, maxSteps = maxSteps, priorMessages = prior))
            result = runResult
            var terminalUpdate: StreamUpdate? = null
            lock.lock()
            try {
                val partial = liveText.toString().trim().ifEmpty { null }
                val abortedInFlight = stopped &&
                    runResult.phase == RunPhase.FAILED &&
                    runResult.error?.startsWith("model-transport:") == true
                interruptedByStop = abortedInFlight || runResult.phase == RunPhase.INTERRUPTED
                recordedStopReason = if (runResult.phase == RunPhase.INTERRUPTED && !runResult.error.isNullOrBlank()) {
                    runResult.error!!
                } else {
                    stopReason
                }
                if (interruptedByStop) interruptedPartial = partial
                pending = null
                pendingHandoff = null
                handoffResume = null
                decision = null
                paused = false
                backgroundLost = false
                active = false
                liveText.setLength(0)
                fallbackPhase = if (abortedInFlight) {
                    RunPhase.INTERRUPTED.name.lowercase()
                } else {
                    runResult.phase.name.lowercase()
                }
                finalText = runResult.finalText
                lastError = if (abortedInFlight) recordedStopReason else runResult.error
                terminalUpdate = buildStreamUpdateLocked(immediate = true)
            } finally {
                lock.unlock()
            }
            emitStream(terminalUpdate)
        } catch (error: Exception) {
            finishWithFailure(id, "agent-error: ${error.message}")
        } finally {
            networkInFlight = false
            toolLoopRunning = false
            activeMcpClients = emptyList()
            activeRedactionTokens = emptyList()
            if (backgroundBound) PhoneBridge.endRun()
            if (recordThread) {
                val answer = result?.finalText
                    ?: if (interruptedByStop) {
                        val stopTag = when (recordedStopReason) {
                            "run-deadline-exceeded" -> "已超时自动停止（30 分钟上限）"
                            "fgs-system-timeout" -> "系统前台服务超时，已优雅停止"
                            "screen-off" -> "屏幕已关闭，任务已自动停止"
                            else -> "已中断"
                        }
                        val partial = interruptedPartial
                        if (!partial.isNullOrBlank()) "$partial\n\n（$stopTag）" else "任务$stopTag"
                    } else {
                        result?.let { "任务未完成：${it.error ?: it.phase.name.lowercase()}" }
                            ?: "任务失败：${lastError ?: "未知错误"}"
                    }
                thread.appendToSession(targetSessionId, "assistant", answer)
            }
            var next: QueuedTask? = null
            lock.lock()
            try {
                if (!stopped && active.not() && queue.isNotEmpty()) {
                    val candidate = queue.removeFirst()
                    // Reuse the same reset path as a fresh run; this keeps the
                    // service alive and carries the thread into the next task.
                    runId = candidate.id
                    currentGoal = candidate.goal
                    active = true
                    currentStep = 0
                    stopReason = "stopped-by-user"
                    liveText.setLength(0)
                    liveEvents.clear()
                    eventSequence = 0
                    pending = null
                    decision = null
                    pendingHandoff = null
                    handoffResume = null
                    paused = false
                    backgroundLost = false
                    finalText = null
                    lastError = null
                    fallbackPhase = RunPhase.QUEUED.name.lowercase()
                    next = candidate
                }
            } finally {
                lock.unlock()
            }
            if (next != null) {
                worker.execute {
                    // Never downgrade a background expectation; upgrade it if
                    // auto-start or a display is active by the time the task
                    // actually starts.
                    val useBackground = next!!.backgroundExpected || expectedBackground()
                    executeRun(
                        id = next!!.id,
                        model = CloudModelClient(next!!.config),
                        goal = next!!.goal,
                        maxSteps = 12,
                        recordThread = true,
                        backgroundExpected = useBackground,
                        includeRemoteMcp = true,
                    )
                }
            } else {
                if (BackgroundModeStore(app).enabled()) {
                    runCatching { BackgroundDisplayController.stopIfRunning() }
                }
                val callback = finished
                if (callback != null) main.post(callback) else finishUnobserved = true
            }
        }
    }

    /**
     * @param digest the argument digest the caller actually rendered. Providers
     *   that omit call ids get synthetic ones, and a decision can outlive the
     *   call it was made for; binding to the digest as well means a decision
     *   can never be applied to a different call that happens to share an id.
     */
    fun decide(callId: String, digest: String, allow: Boolean): JSONObject {
        lock.lock()
        try {
            val request = pending
                ?: return error("NO_PENDING_APPROVAL")
            if (request.call.id != callId || request.digest != digest) return error("STALE_APPROVAL")
            // P6-next #17: an expired or unverifiable approval is never applicable
            // (butler local-approvals parity: now >= expiresAt => rejected).
            if (allow) {
                when (ApprovalTtl.decision(approvalIssuedAt, System.currentTimeMillis())) {
                    ApprovalTtl.Ttl.EXPIRED -> {
                        decision = ApprovalDecision.REJECT
                        approvalChanged.signalAll()
                        return error("APPROVAL_EXPIRED")
                    }
                    ApprovalTtl.Ttl.UNVERIFIABLE -> {
                        decision = ApprovalDecision.REJECT
                        approvalChanged.signalAll()
                        return error("APPROVAL_TTL_UNVERIFIABLE")
                    }
                    ApprovalTtl.Ttl.VALID -> {}
                }
            }
            // First decision wins. The inline card and the native overlay can
            // both answer; a reject followed by a stale allow must not flip
            // the decision before awaitApproval consumes it.
            if (decision != null) return error("DECISION_IN_PROGRESS")
            // Keep the approval pending instead of silently converting the
            // user's allow into a denial. The UI disables allow and offers a
            // retry; this is the server-side backstop.
            if (allow && request.risk == ToolRisk.PHONE && PhoneBridge.runBackgroundLost()) {
                android.util.Log.w(
                    "DshAgentRuntime",
                    "approval refused: background display lost call=${request.call.id}",
                )
                return error("BACKGROUND_DISPLAY_LOST")
            }
            decision = if (allow) ApprovalDecision.ALLOW_ONCE else ApprovalDecision.REJECT
            approvalChanged.signalAll()
        } finally {
            lock.unlock()
        }
        return snapshot()
    }

    private fun redactRunText(raw: String): String {
        var safe = raw
        for (token in activeRedactionTokens) {
            if (token.isNotEmpty()) safe = safe.replace(token, "[redacted]")
        }
        return safe
    }

    private fun appendEvent(
        targetRunId: String?,
        type: String,
        toolName: String?,
        status: String?,
        detail: String,
        argsPreview: String? = null,
        fullDetail: String? = null,
        durationMs: Long? = null,
    ) {
        val safeDetail = redactRunText(detail)
        val safeArgs = argsPreview?.let { redactRunText(it) }
        val safeFull = fullDetail?.let { redactRunText(it) }
        val record: RunEventRecord
        lock.lock()
        try {
            if (!active || (targetRunId != null && targetRunId != runId)) return
            eventSequence += 1
            val seq = eventSequence
            val now = System.currentTimeMillis()
            record = RunEventRecord(
                seq = seq,
                type = type,
                toolName = toolName,
                status = status,
                detail = safeDetail,
                at = now,
            )
            liveEvents += JSONObject()
                .put("seq", seq)
                .put("type", type)
                .put("toolName", toolName ?: JSONObject.NULL)
                .put("status", status ?: JSONObject.NULL)
                .put("detail", safeDetail)
                .put("at", now)
                .apply {
                    if (safeArgs != null) put("argsPreview", safeArgs)
                    if (safeFull != null) put("fullDetail", safeFull)
                    if (durationMs != null) put("durationMs", durationMs)
                }
            while (liveEvents.size > 40) liveEvents.removeAt(0)
        } finally {
            lock.unlock()
        }
        if (targetRunId != null && !isStorageDowngradeBlocked()) {
            runCatching { runs.recordEvent(targetRunId, record) }
        }
    }

    fun storageStatus(): JSONObject {
        val allQuarantined = LinkedHashSet<String>().apply {
            addAll(migrationReport.quarantinedFiles)
            addAll(memory.quarantinedFiles())
            addAll(thread.quarantinedFiles())
        }
        val warnings = LinkedHashSet<String>().apply {
            addAll(migrationReport.warnings)
            if (memory.quarantinedFiles().isNotEmpty()) {
                add("检测到损坏的记忆文件，已隔离保留副本并恢复可用列表。")
            }
            if (thread.quarantinedFiles().isNotEmpty()) {
                add("检测到损坏的对话记录文件，已隔离保留副本。")
            }
        }
        return JSONObject()
            .put("schemaVersion", StorageMigrator.CURRENT_SCHEMA_VERSION)
            .put("fromVersion", migrationReport.fromVersion)
            .put("toVersion", migrationReport.toVersion)
            .put("status", migrationReport.status.name.lowercase())
            .put("downgradeBlocked", isStorageDowngradeBlocked())
            .put("migratedAt", migrationReport.migratedAt)
            .put("backupPath", migrationReport.backupPath ?: JSONObject.NULL)
            .put("quarantinedFiles", JSONArray(allQuarantined.toList()))
            .put("warnings", JSONArray(warnings.toList()))
            .put("error", migrationReport.error ?: JSONObject.NULL)
    }

    fun thread(): JSONArray = thread.json()

    fun sessions(): JSONObject = thread.sessionsStateJson()

    private fun ensureSessionMutable(allowDuringRun: Boolean = false) {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        if (allowDuringRun) return
        lock.lock()
        try {
            if (active || queue.isNotEmpty()) throw IllegalStateException("RUN_ACTIVE")
        } finally {
            lock.unlock()
        }
    }

    fun createSession(title: String? = null): JSONObject {
        ensureSessionMutable()
        return thread.createSession(title)
    }

    fun switchSession(sessionId: String): JSONObject {
        ensureSessionMutable()
        return thread.switchSession(sessionId)
    }

    fun renameSession(sessionId: String, title: String): JSONObject {
        ensureSessionMutable(allowDuringRun = true)
        return thread.renameSession(sessionId, title)
    }

    fun deleteSession(sessionId: String): JSONObject {
        ensureSessionMutable()
        return thread.deleteSession(sessionId)
    }

    fun clearThread(): JSONObject {
        if (isStorageDowngradeBlocked()) return error("STORAGE_DOWNGRADE_BLOCKED")
        lock.lock()
        try {
            if (active || queue.isNotEmpty()) return error("RUN_ACTIVE")
        } finally {
            lock.unlock()
        }
        thread.clear()
        return snapshot()
    }

    fun getMemory(): JSONArray = memory.list()

    fun getMemoryBudget(): JSONObject = memory.promptBudget()

    fun saveMemory(id: String?, key: String, value: String): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return memory.save(id, key, value)
    }

    fun saveMemoryEntry(
        id: String?,
        key: String,
        value: String,
        kind: String,
        pinned: Boolean,
        enabled: Boolean,
    ): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return memory.save(id, key, value, kind, pinned, enabled)
    }

    fun deleteMemory(id: String): Boolean {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return memory.delete(id)
    }

    fun listMcpNodes(): JSONArray = mcpStore.listJson()

    fun saveMcpNode(
        id: String?,
        name: String,
        url: String,
        authToken: String?,
        clearToken: Boolean,
        enabled: Boolean,
        allowLanHttp: Boolean,
        allowAutonomousRead: Boolean,
    ): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return mcpStore.saveNode(
            id = id,
            name = name,
            url = url,
            authToken = authToken,
            clearToken = clearToken,
            enabled = enabled,
            allowLanHttp = allowLanHttp,
            allowAutonomousRead = allowAutonomousRead,
        )
    }

    fun setMcpNodeEnabled(id: String, enabled: Boolean): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return mcpStore.setEnabled(id, enabled)
    }

    fun deleteMcpNode(id: String): Boolean {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return mcpStore.deleteNode(id)
    }

    fun testMcpNode(id: String): JSONObject {
        val config = mcpStore.resolveNodeConfig(id)
            ?: throw IllegalArgumentException("MCP_NODE_NOT_FOUND")
        val discovery = StreamableHttpMcpClient(config).discover()
        val updatedNode = mcpStore.recordDiscovery(
            id = id,
            result = discovery,
            persist = !isStorageDowngradeBlocked(),
        )
        return JSONObject()
            .put("ok", discovery.ok)
            .put("node", updatedNode)
            .put(
                "discovery",
                JSONObject()
                    .put("ok", discovery.ok)
                    .put("serverName", discovery.serverName ?: JSONObject.NULL)
                    .put("serverVersion", discovery.serverVersion ?: JSONObject.NULL)
                    .put("protocolVersion", discovery.protocolVersion ?: JSONObject.NULL)
                    .put("latencyMs", discovery.latencyMs)
                    .put("toolCount", discovery.tools.size)
                    .put("errorCode", discovery.errorCode ?: JSONObject.NULL)
                    .put("message", discovery.message ?: JSONObject.NULL),
            )
    }

    fun listWorkspaceFiles(relativePath: String? = null): JSONArray {
        val cleanRel = relativePath?.trim()?.takeIf { it.isNotEmpty() } ?: "."
        val dir = workspace.resolve(cleanRel)
        require(Files.isDirectory(dir)) { "not a directory: $cleanRel" }
        val entries = Files.list(dir).use { stream ->
            stream.collect(java.util.stream.Collectors.toList())
        }.filter { entry ->
            val name = entry.fileName.toString()
            !name.startsWith(".agent-") && !name.endsWith(".tmp")
        }.sortedWith(
            compareByDescending<java.nio.file.Path> { Files.isDirectory(it) }
                .thenBy { it.fileName.toString().lowercase() },
        )
        return JSONArray().apply {
            for (entry in entries) {
                val isDir = Files.isDirectory(entry)
                val rel = workspace.root.relativize(entry).toString().replace('\\', '/')
                val size = if (isDir) 0L else runCatching { Files.size(entry) }.getOrDefault(0L)
                val updatedAt = runCatching { Files.getLastModifiedTime(entry).toMillis() }.getOrDefault(0L)
                put(
                    JSONObject()
                        .put("name", entry.fileName.toString())
                        .put("path", rel)
                        .put("isDirectory", isDir)
                        .put("size", size)
                        .put("updatedAt", updatedAt),
                )
            }
        }
    }

    fun readWorkspaceFile(relativePath: String): JSONObject {
        val target = workspace.resolve(relativePath)
        require(Files.isRegularFile(target)) { "file not found: $relativePath" }
        val size = Files.size(target)
        require(size <= 256 * 1024) { "file exceeds 256 KB preview limit" }
        val rel = workspace.root.relativize(target).toString().replace('\\', '/')
        val updatedAt = runCatching { Files.getLastModifiedTime(target).toMillis() }.getOrDefault(0L)
        return JSONObject()
            .put("path", rel)
            .put("content", String(Files.readAllBytes(target), StandardCharsets.UTF_8))
            .put("size", size)
            .put("updatedAt", updatedAt)
    }

    fun writeWorkspaceFile(relativePath: String, content: String): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        val target = workspace.resolve(relativePath)
        val bytes = content.toByteArray(StandardCharsets.UTF_8)
        require(bytes.size <= 256 * 1024) { "file content exceeds 256 KB limit" }
        StorageMigrator.atomicWriteBytes(
            target = target,
            bytes = bytes,
            tempPrefix = ".agent-ws-",
        )
        val rel = workspace.root.relativize(target).toString().replace('\\', '/')
        val updatedAt = runCatching { Files.getLastModifiedTime(target).toMillis() }.getOrDefault(System.currentTimeMillis())
        return JSONObject()
            .put("path", rel)
            .put("size", bytes.size.toLong())
            .put("updatedAt", updatedAt)
    }

    fun deleteWorkspaceFile(relativePath: String): Boolean {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        val target = workspace.resolve(relativePath)
        if (!Files.isRegularFile(target)) return false
        return Files.deleteIfExists(target)
    }

    fun listSkills(): JSONArray = skills.list()

    fun saveSkill(
        id: String?,
        slug: String,
        title: String,
        description: String,
        prompt: String,
        category: String,
        toolHints: List<String>,
        enabled: Boolean,
    ): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return skills.save(id, slug, title, description, prompt, category, toolHints, enabled)
    }

    fun deleteSkill(id: String): Boolean {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return skills.delete(id)
    }

    fun listReminders(): JSONArray = reminders.list()

    fun scheduleReminder(title: String, body: String, delaySeconds: Long): JSONObject {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return reminders.schedule(title, body, delaySeconds)
    }

    fun cancelReminder(id: String): Boolean {
        if (isStorageDowngradeBlocked()) throw IllegalStateException("STORAGE_DOWNGRADE_BLOCKED")
        return reminders.cancel(id)
    }

    fun runLocalToolDirect(toolName: String, argsJson: String?): JSONObject {
        val args = mutableMapOf<String, Any?>()
        if (!argsJson.isNullOrBlank()) {
            val obj = JSONObject(argsJson)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val raw = obj.opt(key)
                args[key] = if (raw == JSONObject.NULL) null else raw
            }
        }
        return localUtilityTools.runDirect(toolName, args)
    }

    fun history(): JSONArray {
        val rows = try {
            runs.list().sortedByDescending { it.updatedAt }.take(30)
        } catch (_: Exception) {
            emptyList()
        }
        return JSONArray().apply {
            for (run in rows) {
                val eventsArray = JSONArray().apply {
                    for (evt in run.events) {
                        put(
                            JSONObject()
                                .put("seq", evt.seq)
                                .put("type", evt.type)
                                .put("toolName", evt.toolName ?: JSONObject.NULL)
                                .put("status", evt.status ?: JSONObject.NULL)
                                .put("detail", evt.detail)
                                .put("at", evt.at),
                        )
                    }
                }
                put(
                    JSONObject()
                        .put("runId", run.id)
                        .put("goal", run.goal ?: JSONObject.NULL)
                        .put("phase", run.phase.name.lowercase())
                        .put("step", run.step)
                        .put("reason", run.reason ?: JSONObject.NULL)
                        .put("resultText", run.resultText ?: JSONObject.NULL)
                        .put("requiresReconciliation", run.requiresReconciliation)
                        .put("reconciledAt", run.reconciledAt ?: JSONObject.NULL)
                        .put("lastToolName", run.lastToolName ?: JSONObject.NULL)
                        .put("lastToolStatus", run.lastToolStatus ?: JSONObject.NULL)
                        .put("createdAt", run.createdAt)
                        .put("updatedAt", run.updatedAt)
                        .put("events", eventsArray),
                )
            }
        }
    }

    fun dismissRecovery(): JSONObject {
        val current: RunSnapshot?
        lock.lock()
        try {
            current = recovery
            recovery = null
        } finally {
            lock.unlock()
        }
        if (current != null && current.requiresReconciliation && !isStorageDowngradeBlocked()) {
            runCatching { runs.acknowledgeReconciliation(current.id) }
        }
        if (!isStorageDowngradeBlocked()) {
            val nextPending = runCatching { RunRecovery.pendingReconciliation(runs) }.getOrNull()
                ?.takeIf { it.id != current?.id }
            if (nextPending != null) {
                lock.lock()
                try {
                    if (recovery == null) recovery = nextPending
                } finally {
                    lock.unlock()
                }
            }
        }
        return snapshot()
    }

    fun acknowledgeRun(runId: String): JSONObject {
        if (isStorageDowngradeBlocked()) return error("STORAGE_DOWNGRADE_BLOCKED")
        if (runId.isBlank()) return error("INVALID_RUN_ID")
        runCatching { runs.acknowledgeReconciliation(runId) }
        var dismissedId: String? = null
        lock.lock()
        try {
            if (recovery?.id == runId) {
                dismissedId = recovery?.id
                recovery = null
            }
        } finally {
            lock.unlock()
        }
        val nextPending = runCatching { RunRecovery.pendingReconciliation(runs) }.getOrNull()
            ?.takeIf { it.id != dismissedId && it.id != runId }
        if (nextPending != null) {
            lock.lock()
            try {
                if (recovery == null) recovery = nextPending
            } finally {
                lock.unlock()
            }
        }
        return snapshot()
    }

    fun pause(): JSONObject {
        lock.lock()
        try {
            if (!active) return error("NO_ACTIVE_RUN")
            paused = true
        } finally {
            lock.unlock()
        }
        return snapshot()
    }

    fun resume(): JSONObject {
        lock.lock()
        try {
            if (!active) return error("NO_ACTIVE_RUN")
            paused = false
            controlChanged.signalAll()
        } finally {
            lock.unlock()
        }
        return snapshot()
    }

    private fun stopInternalLocked(reason: String): StreamUpdate {
        stopReason = reason
        queue.clear()
        stopped = true
        // P6-next #25: timely cancellation using live network/tool flight state.
        val cancelAction = InterruptPolicy.decision(true, networkInFlight, toolLoopRunning)
        if (cancelAction == InterruptPolicy.Action.ABORT_IN_FLIGHT) {
            activeModel?.cancelInFlight()
            activeMcpClients.forEach { runCatching { it.cancelInFlight() } }
            OutpostAccessibilityService.instance?.cancelRequested = true
        } else if (cancelAction == InterruptPolicy.Action.ABORT_AT_NEXT_CHECK) {
            activeMcpClients.forEach { runCatching { it.cancelInFlight() } }
            OutpostAccessibilityService.instance?.cancelRequested = true
        }
        paused = false
        backgroundLost = false
        fallbackPhase = RunPhase.STOPPING.name.lowercase()
        approvalChanged.signalAll()
        controlChanged.signalAll()
        return buildStreamUpdateLocked(immediate = true)
    }

    @JvmOverloads
    fun stop(reason: String = "stopped-by-user"): JSONObject {
        val update: StreamUpdate?
        lock.lock()
        try {
            if (!active) return error("NO_ACTIVE_RUN")
            update = stopInternalLocked(reason)
        } finally {
            lock.unlock()
        }
        emitStream(update)
        return snapshot()
    }

    fun resumeHandoff(): JSONObject {
        lock.lock()
        try {
            if (pendingHandoff == null) return error("NO_PENDING_HANDOFF")
            handoffResume = true
            controlChanged.signalAll()
        } finally {
            lock.unlock()
        }
        return snapshot()
    }

    fun snapshot(): JSONObject {
        lock.lock()
        return try {
            snapshotLocked()
        } finally {
            lock.unlock()
        }
    }

    private fun snapshotLocked(): JSONObject {
        val id = runId
        val run = id?.let {
            try {
                runs.snapshot(it)
            } catch (_: Exception) {
                null
            }
        }
        val phase = when {
            pending != null || pendingHandoff != null -> "waiting_user"
            stopped -> fallbackPhase
            else -> run?.phase?.name?.lowercase() ?: fallbackPhase
        }
        val result = JSONObject()
            .put("supported", true)
            .put("ok", true)
            .put("runId", id ?: JSONObject.NULL)
            .put("goal", currentGoal ?: run?.goal ?: JSONObject.NULL)
            .put("phase", phase)
            .put("step", run?.step ?: 0)
            .put("paused", paused)
            .put("backgroundLost", backgroundLost)
            .put("text", finalText ?: JSONObject.NULL)
            .put("error", lastError ?: JSONObject.NULL)
            .put("output", outputText())
            .put("streamText", if (active && liveText.isNotEmpty()) liveText.toString() else JSONObject.NULL)
            .put(
                "backgroundDisplayId",
                if (PhoneBridge.runUsesBackground() && PhoneBridge.runDisplayId() > 0) {
                    PhoneBridge.runDisplayId()
                } else {
                    JSONObject.NULL
                },
            )
            .put("events", JSONArray(liveEvents))
        val request = pending
        result.put(
            "pendingApproval",
            if (request == null) JSONObject.NULL else JSONObject()
                .put("callId", request.call.id)
                .put("toolName", request.call.name)
                .put("digest", request.digest)
                .put("expiresAt", (approvalIssuedAt ?: 0L) + ApprovalTtl.DEFAULT_TTL_MS)
                .put("reason", request.reason)
                .put("arguments", JSONObject(request.call.arguments))
                .put("risk", request.risk.name.lowercase())
                .put(
                    "backgroundLost",
                    request.risk == ToolRisk.PHONE && PhoneBridge.runBackgroundLost(),
                ),
        )
        result.put(
            "pendingHandoff",
            pendingHandoff?.let { JSONObject().put("reason", it) } ?: JSONObject.NULL,
        )
        result.put(
            "queue",
            JSONArray().apply {
                for (task in queue) {
                    put(JSONObject().put("id", task.id).put("goal", task.goal))
                }
            },
        )
        result.put(
            "recovery",
            recovery?.let {
                JSONObject()
                    .put("runId", it.id)
                    .put("phase", it.phase.name.lowercase())
                    .put("reason", it.reason ?: JSONObject.NULL)
                    .put("requiresReconciliation", it.requiresReconciliation)
                    .put("goal", it.goal ?: JSONObject.NULL)
                .put("lastToolName", it.lastToolName ?: JSONObject.NULL)
                .put("lastToolStatus", it.lastToolStatus ?: JSONObject.NULL)
                .put("updatedAt", it.updatedAt)
            } ?: JSONObject.NULL,
        )
        result.put("remoteMcp", mcpStore.summaryJson())
        return result
    }

    private fun awaitApproval(request: ApprovalRequest): ApprovalDecision {
        var expired = false
        var update: StreamUpdate? = null
        val result: ApprovalDecision
        val activeId: String?
        lock.lock()
        try {
            activeId = runId
            pending = request
            decision = null
            // Bind the approval to the node the user sees NOW, not just to the
            // argument digest: after a display retry the same ordinal can mean
            // a different control. Missing identity => fail closed at execute.
            approvalIssuedAt = System.currentTimeMillis()
            val element = request.call.arguments["element"] as? String
            approvalBoundElement = !element.isNullOrBlank() && request.tool.name.startsWith("phone_")
            approvalNodeIdentity = if (approvalBoundElement) {
                OutpostAccessibilityService.instance?.nodeIdentity(element!!, PhoneBridge.currentDisplayId())
            } else {
                null
            }
            fallbackPhase = RunPhase.WAITING_USER.name.lowercase()
            approvalChanged.signalAll()
            var deadlineHit = false
            while (decision == null && !stopped) {
                val now = System.currentTimeMillis()
                if (RunDeadline.decision(runStartedAt, now) != RunDeadline.Deadline.WITHIN) {
                    deadlineHit = true
                    stopInternalLocked("run-deadline-exceeded")
                    break
                }
                val ttlRem = ApprovalTtl.remainingMs(approvalIssuedAt, now)
                if (ttlRem <= 0L) {
                    expired = true
                    break
                }
                val deadlineRem = RunDeadline.remainingMs(runStartedAt, now)
                val waitMs = minOf(ttlRem, deadlineRem).coerceAtLeast(1L)
                approvalChanged.await(waitMs, TimeUnit.MILLISECONDS)
            }
            result = if (stopped || expired || deadlineHit) {
                ApprovalDecision.REJECT
            } else {
                decision ?: ApprovalDecision.REJECT
            }
            pending = null
            decision = null
            approvalBoundElement = false
            approvalNodeIdentity = null
            approvalIssuedAt = null
            fallbackPhase = if (stopped) RunPhase.STOPPING.name.lowercase() else RunPhase.RUNNING.name.lowercase()
            update = buildStreamUpdateLocked(immediate = true)
        } finally {
            lock.unlock()
        }
        if (expired) {
            appendEvent(activeId, "approval_expired", request.call.name, "DENIED", "approval expired after TTL")
        }
        emitStream(update)
        return result
    }

    private fun beforeStep(): Boolean {
        var deadlineUpdate: StreamUpdate? = null
        lock.lock()
        try {
            while (!stopped) {
                val now = System.currentTimeMillis()
                // P6-next #23: app-layer deadline; graceful stop, fail closed.
                if (RunDeadline.decision(runStartedAt, now) != RunDeadline.Deadline.WITHIN) {
                    deadlineUpdate = stopInternalLocked("run-deadline-exceeded")
                    return false
                }
                if (paused) {
                    val rem = RunDeadline.remainingMs(runStartedAt, now).coerceAtLeast(1L)
                    controlChanged.await(rem, TimeUnit.MILLISECONDS)
                    continue
                }
                if (PhoneBridge.runBackgroundLost()) {
                    backgroundLost = true
                    val rem = minOf(250L, RunDeadline.remainingMs(runStartedAt, now)).coerceAtLeast(1L)
                    controlChanged.await(rem, TimeUnit.MILLISECONDS)
                    continue
                }
                backgroundLost = false
                return true
            }
            return false
        } finally {
            lock.unlock()
            emitStream(deadlineUpdate)
        }
    }

    private fun awaitHandoff(reason: String): Boolean {
        var update: StreamUpdate? = null
        lock.lock()
        try {
            pendingHandoff = reason
            handoffResume = null
            fallbackPhase = RunPhase.WAITING_USER.name.lowercase()
            approvalChanged.signalAll()
            while (handoffResume == null && !stopped) {
                val now = System.currentTimeMillis()
                if (RunDeadline.decision(runStartedAt, now) != RunDeadline.Deadline.WITHIN) {
                    update = stopInternalLocked("run-deadline-exceeded")
                    break
                }
                val rem = RunDeadline.remainingMs(runStartedAt, now).coerceAtLeast(1L)
                controlChanged.await(rem, TimeUnit.MILLISECONDS)
            }
            val resumed = !stopped && handoffResume == true
            pendingHandoff = null
            handoffResume = null
            fallbackPhase = if (stopped) RunPhase.STOPPING.name.lowercase() else RunPhase.RUNNING.name.lowercase()
            return resumed
        } finally {
            lock.unlock()
            emitStream(update)
        }
    }

    private fun finishWithFailure(id: String, message: String) {
        val update: StreamUpdate?
        lock.lock()
        try {
            active = false
            pending = null
            pendingHandoff = null
            handoffResume = null
            decision = null
            paused = false
            backgroundLost = false
            fallbackPhase = RunPhase.FAILED.name.lowercase()
            lastError = message
            update = buildStreamUpdateLocked(immediate = true)
        } finally {
            lock.unlock()
        }
        emitStream(update)
        try {
            runs.transition(id, RunPhase.FAILED, message)
        } catch (_: Exception) {
        }
    }

    private fun outputText(): Any {
        return try {
            val output = workspace.resolve("p6-demo-output.txt")
            if (Files.isRegularFile(output)) String(Files.readAllBytes(output), Charsets.UTF_8).take(4096) else JSONObject.NULL
        } catch (_: Exception) {
            JSONObject.NULL
        }
    }

    private fun error(code: String): JSONObject =
        JSONObject().put("supported", true).put("ok", false).put("code", code)
}

private class DemoModel : ModelClient {
    private var stage = 0

    override fun complete(request: ModelRequest): ModelReply {
        return when (stage++) {
            0 -> ModelReply.Calls(
                listOf(ToolCall("demo-read", "workspace_read", mapOf("path" to "input.txt"))),
            )

            1 -> ModelReply.Calls(
                listOf(
                    ToolCall(
                        "demo-write",
                        "workspace_write",
                        mapOf("path" to "p6-demo-output.txt", "content" to "P6_DEMO_OK\n"),
                    ),
                ),
            )

            else -> {
                val last = request.messages.filterIsInstance<AgentMessage.Tool>().lastOrNull()
                if (last?.content?.startsWith("DENIED") == true) {
                    ModelReply.Text("P6 内核演示：写入被拒绝，任务没有落盘。")
                } else {
                    ModelReply.Text("P6 内核演示完成：已读取 input.txt 并写入 p6-demo-output.txt。")
                }
            }
        }
    }
}
