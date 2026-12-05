package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class PhaseR5HarnessHardeningTest {
    @Rule
    @JvmField
    val temporary = TemporaryFolder()

    @Test
    fun `model window catalog infers families and respects explicit overrides`() {
        assertEquals(1_000_000, ModelWindowCatalog.inferContextWindow("gemini-2.5-pro"))
        assertEquals(200_000, ModelWindowCatalog.inferContextWindow("claude-3-7-sonnet-20250219"))
        assertEquals(400_000, ModelWindowCatalog.inferContextWindow("gpt-5-mini"))
        assertEquals(128_000, ModelWindowCatalog.inferContextWindow("deepseek-chat"))
        assertEquals(32_000, ModelWindowCatalog.inferContextWindow("local-custom-7b"))
        assertEquals(64_000, ModelWindowCatalog.inferContextWindow("gemini-2.5-pro", explicitWindow = 64_000))
        assertEquals(1_000_000, ModelWindowCatalog.inferContextWindow("gemini-2.5-pro", explicitWindow = 100))
    }

    @Test
    fun `token estimator distinguishes CJK density and includes tool call structures`() {
        val enTokens = TokenEstimator.estimateTextTokens("hello world from mobile harness")
        val zhTokens = TokenEstimator.estimateTextTokens("请帮我压缩超长对话上下文并保留关键路径")
        assertTrue(zhTokens > 10)
        assertTrue(enTokens in 8..16)
        val total = TokenEstimator.estimateMessagesTokens(
            listOf(
                AgentMessage.System("system prompt"),
                AgentMessage.Assistant(null, listOf(ToolCall("c1", "workspace_read", mapOf("path" to "a.txt")))),
                AgentMessage.Tool("c1", "workspace_read", "file contents"),
            ),
        )
        assertTrue(total > 25)
    }

    @Test
    fun `context compactor stage 1 prunes bulky tool payloads above soft threshold`() {
        val messages = listOf(
            AgentMessage.System("sys"),
            AgentMessage.User("read large log"),
            AgentMessage.Assistant(null, listOf(ToolCall("c1", "workspace_read"))),
            AgentMessage.Tool("c1", "workspace_read", "A".repeat(12_000)),
        )
        val budget = ContextBudget(contextWindowTokens = 6_000, reserveOutputTokens = 1_000, pruneThresholdRatio = 0.5)
        val (compacted, report) = ContextCompactor.compactForRequest(messages, budget)
        assertTrue(report.applied)
        assertEquals("tool_prune", report.stage)
        val pruned = compacted.last() as AgentMessage.Tool
        assertTrue(pruned.content.contains("pruned"))
        assertTrue(pruned.content.length < 2_000)
        assertTrue(report.tokensAfter < report.tokensBefore)
    }

    @Test
    fun `context compactor stage 2 folds older middle turns and keeps tool pairs intact`() {
        val messages = mutableListOf<AgentMessage>(AgentMessage.System("You are a butler."))
        for (i in 1..6) {
            messages += AgentMessage.User("第 $i 轮目标：" + "数据详情".repeat(120))
            messages += AgentMessage.Assistant("收到第 $i 轮指令：" + "分析结论".repeat(120))
        }
        // Recent tool call + tool result group right inside the tail boundary
        messages += AgentMessage.User("now read summary file")
        messages += AgentMessage.Assistant(null, listOf(ToolCall("c99", "workspace_read")))
        messages += AgentMessage.Tool("c99", "workspace_read", "recent small output")
        messages += AgentMessage.Assistant("Reading done.")

        val budget = ContextBudget(
            contextWindowTokens = 6_000,
            reserveOutputTokens = 1_000,
            compactThresholdRatio = 0.65,
            keepRecentConversationMessages = 3,
        )
        val (compacted, report) = ContextCompactor.compactForRequest(messages, budget)
        assertTrue(report.applied)
        assertEquals("turn_summary", report.stage)
        assertTrue(report.tokensAfter < report.tokensBefore)
        assertTrue(compacted.first() is AgentMessage.System)
        assertTrue(compacted.any { it is AgentMessage.User && it.text.contains("Compacted Context Summary") })
        // Tool c99 must stay paired with its preceding Assistant(calls) message
        val toolIdx = compacted.indexOfFirst { it is AgentMessage.Tool && it.callId == "c99" }
        assertTrue(toolIdx >= 1)
        val prev = compacted[toolIdx - 1]
        assertTrue(prev is AgentMessage.Assistant && prev.calls.any { it.id == "c99" })
    }

    @Test
    fun `switching to a smaller context window compacts oversized session cleanly`() {
        val messages = mutableListOf<AgentMessage>(AgentMessage.System("sys"))
        for (i in 1..10) {
            messages += AgentMessage.User("user turn $i " + "x".repeat(900))
            messages += AgentMessage.Assistant("assistant turn $i " + "y".repeat(900))
        }
        val bigBudget = ContextBudget(contextWindowTokens = 200_000)
        val (_, bigReport) = ContextCompactor.compactForRequest(messages, bigBudget)
        assertFalse(bigReport.applied)

        val smallBudget = ContextBudget(contextWindowTokens = 4_096, reserveOutputTokens = 1_024)
        val (_, smallReport) = ContextCompactor.compactForRequest(messages, smallBudget)
        assertTrue(smallReport.applied)
        assertEquals("turn_summary", smallReport.stage)
        assertTrue(smallReport.tokensAfter < smallReport.tokensBefore)
    }

    @Test
    fun `rolling turn summary redacts secrets and builds manual compaction request`() {
        val summary = ContextCompactor.summarizeConversationTurns(
            turns = listOf(
                "user" to "使用 key sk-secret1234567890 检查 workspace",
                "assistant" to "私密回复",
                "user" to "查看笔记目录",
                "assistant" to "已确认目录 E:/notes.md",
            ),
            existingSummary = "- [用户] 先前已创建待办",
        )
        assertFalse(summary.contains("sk-secret1234567890"))
        assertTrue(summary.contains("[REDACTED]"))
        assertFalse(summary.contains("私密回复"))
        assertTrue(summary.contains("notes.md"))

        val req = ContextCompactor.buildManualCompactionRequest(summary, listOf("user" to "继续写周报"))
        assertEquals(2, req.messages.size)
        assertTrue((req.messages[1] as AgentMessage.User).text.contains("继续写周报"))
    }

    @Test
    fun `tool recovery suggests similar names and schema keys on unknown or invalid calls`() {
        val available = listOf("workspace_read", "workspace_write", "workspace_list", "phone_screen")
        val unknownResult = ToolResult("c1", "workspace_red", ToolStatus.ERROR, "unknown tool: workspace_red", "d1")
        val hint1 = ToolRecoveryPolicy.formatToolFeedback(
            ToolCall("c1", "workspace_red"),
            null,
            unknownResult,
            available,
            repeatFailureCount = 1,
        )
        assertTrue(hint1.startsWith("ERROR:"))
        assertTrue(hint1.contains("workspace_read"))

        val specTool = object : AgentTool {
            override val risk = ToolRisk.READ
            override val spec = ToolSpec(
                name = "workspace_read",
                description = "read",
                parameters = mapOf("required" to listOf("path")),
            )
            override fun execute(call: ToolCall) = ToolOutput(ToolStatus.OK, "")
        }
        val badArgsResult = ToolResult("c2", "workspace_read", ToolStatus.ERROR, "missing argument path", "d2")
        val hint2 = ToolRecoveryPolicy.formatToolFeedback(
            ToolCall("c2", "workspace_read"),
            specTool,
            badArgsResult,
            available,
            repeatFailureCount = 2,
        )
        assertTrue(hint2.contains("required parameters: path"))
        assertTrue(hint2.contains("failed twice"))
    }

    @Test
    fun `action executor automatically retries transient error once on read tools`() {
        var calls = 0
        val flakyRead = object : AgentTool {
            override val risk = ToolRisk.READ
            override val spec = ToolSpec("read_flaky", "flaky read")
            override fun execute(call: ToolCall): ToolOutput {
                calls += 1
                return if (calls == 1) {
                    ToolOutput(ToolStatus.ERROR, "temporary connection reset timeout")
                } else {
                    ToolOutput(ToolStatus.OK, "recovered payload")
                }
            }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(flakyRead)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        val res = executor.execute("run-r1", ToolCall("c1", "read_flaky"))
        assertEquals(2, calls)
        assertEquals(ToolStatus.OK, res.status)
        assertEquals("recovered payload", res.content)
    }

    @Test
    fun `action executor never retries transient error on mutating write tool`() {
        var calls = 0
        val flakyWrite = object : AgentTool {
            override val risk = ToolRisk.WRITE
            override val spec = ToolSpec("write_flaky", "flaky write")
            override fun execute(call: ToolCall): ToolOutput {
                calls += 1
                return ToolOutput(ToolStatus.ERROR, "temporary timeout after write")
            }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(flakyWrite)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        val res = executor.execute("run-w1", ToolCall("c1", "write_flaky"))
        assertEquals(1, calls)
        assertEquals(ToolStatus.ERROR, res.status)
    }

    @Test
    fun `doom loop circuit breaker blocks 4th identical failing tool call without invoking tool`() {
        var execCount = 0
        val brokenRead = object : AgentTool {
            override val risk = ToolRisk.READ
            override val spec = ToolSpec("broken_tool", "always missing")
            override fun execute(call: ToolCall): ToolOutput {
                execCount += 1
                return ToolOutput(ToolStatus.ERROR, "file not found: /missing.txt")
            }
        }
        val sameCall = ToolCall("call-same", "broken_tool", mapOf("path" to "missing.txt"))
        val queue = ArrayDeque<ModelReply>(
            listOf(
                ModelReply.Calls(listOf(sameCall.copy(id = "c1"))),
                ModelReply.Calls(listOf(sameCall.copy(id = "c2"))),
                ModelReply.Calls(listOf(sameCall.copy(id = "c3"))),
                ModelReply.Calls(listOf(sameCall.copy(id = "c4"))),
                ModelReply.Text("Stopped repeating failing call."),
            ),
        )
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply = queue.removeFirst()
        }
        val result = AgentLoop(
            model,
            ActionExecutor(ToolRegistry(listOf(brokenRead)), ApprovalGate { ApprovalDecision.ALLOW_ONCE }),
            MemoryRunStore(),
        ).run(RunSpec("run-loop", "find file", maxSteps = 6))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(3, execCount)
        assertEquals(4, result.toolResults.size)
        assertTrue(result.toolResults.last().content.contains("LOOP_GUARD"))
    }

    @Test
    fun `agent loop retries transient model http-503 failure when configured and preserves 401 fail-closed`() {
        val (_, registry) = workspacePair()
        val retryReplies = ArrayDeque(
            listOf(
                ModelReply.Failure("http-503", "upstream overloaded"),
                ModelReply.Text("recovered on retry"),
            ),
        )
        val retryEvents = mutableListOf<String>()
        val retryingModel = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply = retryReplies.removeFirst()
        }
        val okRes = AgentLoop(
            retryingModel,
            ActionExecutor(registry, ApprovalGate { ApprovalDecision.ALLOW_ONCE }),
            MemoryRunStore(),
            observer = object : RunObserver {
                override fun onModelRetry(attempt: Int, code: String) {
                    retryEvents += "$attempt:$code"
                }
            },
            retryConfig = RetryConfig(maxReadToolRetries = 1, maxModelRetries = 2, baseDelayMs = 1L),
        ).run(RunSpec("run-retry-ok", "ping", maxSteps = 2))

        assertEquals(RunPhase.COMPLETED, okRes.phase)
        assertEquals("recovered on retry", okRes.finalText)
        assertEquals(listOf("1:http-503"), retryEvents)

        var authCalls = 0
        val authFailModel = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                authCalls += 1
                return ModelReply.Failure("http-401", "invalid api key")
            }
        }
        val authRes = AgentLoop(
            authFailModel,
            ActionExecutor(registry, ApprovalGate { ApprovalDecision.ALLOW_ONCE }),
            MemoryRunStore(),
            retryConfig = RetryConfig(maxReadToolRetries = 1, maxModelRetries = 2, baseDelayMs = 1L),
        ).run(RunSpec("run-auth-fail", "ping", maxSteps = 2))

        assertEquals(RunPhase.FAILED, authRes.phase)
        assertEquals(1, authCalls)
    }

    @Test
    fun `tool recovery policy distinguishes transient transport errors from client auth errors`() {
        assertTrue(ToolRecoveryPolicy.isRetryableModelFailure("http-429", "rate limited"))
        assertTrue(ToolRecoveryPolicy.isRetryableModelFailure("http-502", "bad gateway"))
        assertTrue(ToolRecoveryPolicy.isRetryableModelFailure("model-transport", "Socket timeout"))
        assertFalse(ToolRecoveryPolicy.isRetryableModelFailure("http-401", "unauthorized"))
        assertFalse(ToolRecoveryPolicy.isRetryableModelFailure("http-400", "bad request"))
        assertFalse(ToolRecoveryPolicy.isRetryableModelFailure("cancelled", "user stopped"))
    }

    @Test
    fun `file run store persists and redacts run checkpoints while loading legacy files cleanly`() {
        val dir = temporary.newFolder("cp").toPath()
        val store = FileRunStore(dir)
        store.begin(RunSpec("run-cp1", "audit workspace"))
        store.transition("run-cp1", RunPhase.RUNNING)
        store.saveCheckpoint(
            "run-cp1",
            RunCheckpoint(
                step = 3,
                modelName = "deepseek-chat",
                profileId = "default",
                summaryLines = listOf("step 1: workspace_list OK", "Bearer tok_secret9988776655"),
                inputTokens = 1200,
                outputTokens = 300,
                compactionCount = 1,
            ),
        )
        val loaded = FileRunStore(dir).snapshot("run-cp1")
        assertNotNull(loaded?.checkpoint)
        assertEquals(3, loaded?.checkpoint?.step)
        assertEquals("deepseek-chat", loaded?.checkpoint?.modelName)
        assertEquals(1200, loaded?.checkpoint?.inputTokens)
        assertEquals(1, loaded?.checkpoint?.compactionCount)
        assertTrue(loaded?.checkpoint?.summaryLines?.any { it.contains("[REDACTED]") } == true)
        assertFalse(loaded?.checkpoint?.summaryLines?.any { it.contains("tok_secret9988776655") } == true)
    }

    @Test
    fun `legacy run properties file without checkpointJson decodes cleanly with null checkpoint`() {
        val dir = temporary.newFolder("legacy-cp").toPath()
        Files.writeString(
            dir.resolve("legacy-1.properties"),
            "schemaVersion=2\nid=legacy-1\nphase=COMPLETED\nstep=2\nupdatedAt=12345\n",
        )
        val snap = FileRunStore(dir).snapshot("legacy-1")
        assertEquals(RunPhase.COMPLETED, snap?.phase)
        assertEquals(2, snap?.step)
        assertEquals(null, snap?.checkpoint)
    }

    @Test
    fun `run recovery allows resume only for clean interrupted or failed runs with progress`() {
        val interruptedClean = RunSnapshot(
            id = "r1",
            phase = RunPhase.INTERRUPTED,
            step = 2,
            goal = "organize docs",
            requiresReconciliation = false,
            checkpoint = RunCheckpoint(step = 2, modelName = "gpt-5", summaryLines = listOf("step 1: workspace_list OK")),
        )
        assertTrue(RunRecovery.isResumable(interruptedClean))
        val resumePrompt = RunRecovery.buildResumeContext(interruptedClean)
        assertTrue(resumePrompt.contains("organize docs"))
        assertTrue(resumePrompt.contains("第 2 步"))
        assertTrue(resumePrompt.contains("workspace_list OK"))

        val dirtyCrash = interruptedClean.copy(requiresReconciliation = true)
        assertFalse(RunRecovery.isResumable(dirtyCrash))

        val noProgress = interruptedClean.copy(step = 0, checkpoint = null, events = emptyList())
        assertFalse(RunRecovery.isResumable(noProgress))
    }

    @Test
    fun `agent loop writes incremental checkpoints and usage metadata per step`() {
        val (workspace, registry) = workspacePair()
        Files.writeString(workspace.root.resolve("todo.md"), "buy milk")
        val replies = ArrayDeque<ModelReply>(
            listOf(
                ModelReply.Calls(
                    listOf(ToolCall("c1", "workspace_read", mapOf("path" to "todo.md"))),
                    usage = TokenUsage(inputTokens = 50, outputTokens = 15),
                ),
                ModelReply.Text("You need to buy milk.", usage = TokenUsage(inputTokens = 80, outputTokens = 20)),
            ),
        )
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply = replies.removeFirst()
        }
        val store = MemoryRunStore()
        val result = AgentLoop(
            model,
            ActionExecutor(registry, ApprovalGate { ApprovalDecision.ALLOW_ONCE }),
            store,
        ).run(RunSpec("run-cp-loop", "check todo", maxSteps = 4, profileId = "p1", modelName = "deepseek-chat"))

        assertEquals(RunPhase.COMPLETED, result.phase)
        val cp = store.snapshot("run-cp-loop")?.checkpoint
        assertNotNull(cp)
        assertEquals(2, cp?.step)
        assertEquals("deepseek-chat", cp?.modelName)
        assertEquals(130, cp?.inputTokens)
        assertEquals(35, cp?.outputTokens)
        assertTrue(cp!!.summaryLines.any { it.contains("workspace_read") })
    }

    @Test
    fun `checkpoint summary bounds stored lines to at most 16 entries`() {
        val dir = temporary.newFolder("cp-cap").toPath()
        val store = FileRunStore(dir)
        store.begin(RunSpec("run-cap", "many steps"))
        store.saveCheckpoint(
            "run-cap",
            RunCheckpoint(
                step = 20,
                summaryLines = (1..25).map { "line-$it" },
            ),
        )
        val loaded = store.snapshot("run-cap")?.checkpoint
        assertEquals(16, loaded?.summaryLines?.size)
        assertEquals("line-10", loaded?.summaryLines?.first())
        assertEquals("line-25", loaded?.summaryLines?.last())
    }

    @Test
    fun `step interruption persists checkpoint from already completed steps`() {
        val (workspace, registry) = workspacePair()
        Files.writeString(workspace.root.resolve("a.txt"), "alpha")
        var stepCounter = 0
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                stepCounter += 1
                return ModelReply.Calls(listOf(ToolCall("c$stepCounter", "workspace_read", mapOf("path" to "a.txt"))))
            }
        }
        val store = MemoryRunStore()
        val result = AgentLoop(
            model,
            ActionExecutor(registry, ApprovalGate { ApprovalDecision.ALLOW_ONCE }),
            store,
            control = object : RunControl {
                override fun beforeStep(): Boolean = store.snapshot("run-int")?.checkpoint == null
                override fun stopReason(): String = "user-paused"
            },
        ).run(RunSpec("run-int", "read forever", maxSteps = 5, modelName = "claude-3-7"))

        assertEquals(RunPhase.INTERRUPTED, result.phase)
        val snap = store.snapshot("run-int")
        assertNotNull(snap?.checkpoint)
        assertEquals(1, snap?.checkpoint?.step)
        assertTrue(RunRecovery.isResumable(snap!!))
    }

    private fun workspacePair(): Pair<Workspace, ToolRegistry> {
        val root = temporary.newFolder("ws-" + System.nanoTime()).toPath()
        val ws = Workspace(root)
        return ws to ToolRegistry(
            listOf(
                WorkspaceReadTool(ws),
                WorkspaceWriteTool(ws),
                WorkspaceListTool(ws),
            ),
        )
    }
}
