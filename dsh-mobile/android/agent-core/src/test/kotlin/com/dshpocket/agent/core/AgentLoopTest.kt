package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class AgentLoopTest {
    @Rule
    @JvmField
    val temporary = TemporaryFolder()

    private class FakeModel(vararg replies: ModelReply) : ModelClient {
        private val queue = ArrayDeque(replies.toList())
        val requests = mutableListOf<ModelRequest>()

        override fun complete(request: ModelRequest): ModelReply {
            requests += request
            return queue.removeFirstOrNull() ?: ModelReply.Failure("no-reply", "fake model exhausted")
        }
    }

    private class RecordingGate(private val decision: ApprovalDecision) : ApprovalGate {
        val requests = mutableListOf<ApprovalRequest>()
        override fun decide(request: ApprovalRequest): ApprovalDecision {
            requests += request
            return decision
        }
    }

    private fun workspace(): Pair<Workspace, ToolRegistry> {
        val root = temporary.newFolder("workspace").toPath()
        val workspace = Workspace(root)
        return workspace to ToolRegistry(
            listOf(
                WorkspaceReadTool(workspace),
                WorkspaceWriteTool(workspace),
                WorkspaceListTool(workspace),
            ),
        )
    }

    @Test
    fun collectionWrapUpBlocksBeforeApprovalAndStillProducesTheDocument() {
        val (workspace, _) = workspace()
        var physicalScrolls = 0
        val scroll = object : AgentTool {
            override val spec = ToolSpec("phone_scroll", "scroll")
            override val risk = ToolRisk.PHONE
            override fun execute(call: ToolCall): ToolOutput {
                physicalScrolls++
                return ToolOutput(ToolStatus.OK, "scroll $physicalScrolls")
            }
        }
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("first", "phone_scroll"))),
            ModelReply.Calls(listOf(ToolCall("note", "workspace_append", mapOf("path" to "notes.md", "content" to "saved source")))),
            ModelReply.Calls(listOf(ToolCall("read", "workspace_read", mapOf("path" to "notes.md")))),
            ModelReply.Calls(listOf(ToolCall("blocked", "phone_scroll"))),
            ModelReply.Calls(listOf(ToolCall("draft", "workspace_write", mapOf("path" to "report.md", "content" to "# Report\n\nsaved source")))),
            ModelReply.Text("Document ready"),
        )
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        val store = FileRunStore(temporary.newFolder("runs").toPath())
        val executor = ActionExecutor(
            ToolRegistry(listOf(scroll, WorkspaceAppendTool(workspace), WorkspaceReadTool(workspace), WorkspaceWriteTool(workspace))),
            gate,
        )
        val result = AgentLoop(model, executor, store, collectionScreen = {
            CollectionBudgetGuard.Screen("dev.sample.catalog", "page-$physicalScrolls")
        }).run(RunSpec("r11", "Find the best option and write a report", maxSteps = 8))
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(1, physicalScrolls)
        assertEquals(listOf("first", "note", "draft"), gate.requests.map { it.call.id })
        assertTrue(result.toolResults.single { it.callId == "blocked" }.content.contains("COLLECTION_WRAP_UP_RESERVED"))
        assertTrue(model.requests.all { it.messages.first() == model.requests.first().messages.first() })
        val wrapUp = model.requests[3].messages.last() as AgentMessage.User
        assertTrue(wrapUp.reminder && wrapUp.text.contains("wrap-up budget is active"))
        assertEquals(1, model.requests.last().messages.count { it == wrapUp })
        assertEquals("# Report\n\nsaved source", Files.readString(workspace.resolve("report.md")))
    }

    @Test
    fun `read then approved write then final text completes`() {
        val (workspace, registry) = workspace()
        Files.writeString(workspace.root.resolve("input.txt"), "hello")
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "workspace_read", mapOf("path" to "input.txt")))),
            ModelReply.Calls(
                listOf(
                    ToolCall(
                        "c2",
                        "workspace_write",
                        mapOf("path" to "output.txt", "content" to "written by agent"),
                    ),
                ),
            ),
            ModelReply.Text("done"),
        )
        val store = MemoryRunStore()
        val result = AgentLoop(model, ActionExecutor(registry, gate), store)
            .run(RunSpec("run-1", "read then write", maxSteps = 4))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals("done", result.finalText)
        assertEquals("written by agent", Files.readString(workspace.root.resolve("output.txt")))
        assertEquals(3, model.requests.size)
        assertEquals(ToolStatus.OK, result.toolResults[0].status)
        assertEquals(ToolStatus.OK, result.toolResults[1].status)
        assertEquals(1, gate.requests.size)
        assertEquals("c2", gate.requests[0].call.id)
        assertEquals(digestArguments(mapOf("call" to gate.requests[0].call.arguments, "base" to "missing")), gate.requests[0].digest)
        assertTrue(result.messages.any { it is AgentMessage.Tool && it.content == "hello" })
        assertEquals(RunPhase.COMPLETED, store.snapshot("run-1")?.phase)
        assertEquals("workspace_write", store.snapshot("run-1")?.lastToolName)
        assertEquals("OK", store.snapshot("run-1")?.lastToolStatus)
        assertEquals("done", store.snapshot("run-1")?.resultText)
    }

    @Test
    fun `rejected write is reported and never touches the file`() {
        val (workspace, registry) = workspace()
        val gate = RecordingGate(ApprovalDecision.REJECT)
        val model = FakeModel(
            ModelReply.Calls(
                listOf(
                    ToolCall("c1", "workspace_write", mapOf("path" to "blocked.txt", "content" to "no")),
                ),
            ),
            ModelReply.Text("blocked by approval"),
        )
        val result = AgentLoop(model, ActionExecutor(registry, gate), MemoryRunStore())
            .run(RunSpec("run-2", "write", maxSteps = 3))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(ToolStatus.DENIED, result.toolResults.single().status)
        assertFalse(Files.exists(workspace.root.resolve("blocked.txt")))
        assertTrue(result.messages.any { it is AgentMessage.Tool && it.content.startsWith("DENIED:") })
    }

    private class PhoneVetoTool : AgentTool {
        var executed = false
        override val risk = ToolRisk.PHONE
        override val spec = ToolSpec(
            name = "phone_test",
            description = "phone test tool",
            parameters = mapOf("type" to "object"),
        )

        override fun execute(call: ToolCall): ToolOutput {
            executed = true
            return ToolOutput(ToolStatus.OK, "executed")
        }
    }

    @Test
    fun `pre-execute veto blocks a phone tool after approval`() {
        val tool = PhoneVetoTool()
        val registry = ToolRegistry(listOf(tool))
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "phone_test"))),
            ModelReply.Text("done"),
        )
        val result = AgentLoop(
            model,
            ActionExecutor(registry, gate, preExecute = { _, _ ->
                ToolOutput(ToolStatus.ERROR, "BACKGROUND_DISPLAY_LOST")
            }),
            MemoryRunStore(),
        ).run(RunSpec("run-veto", "veto", maxSteps = 3))

        assertEquals(1, gate.requests.size)
        assertFalse(tool.executed)
        assertEquals(ToolStatus.ERROR, result.toolResults.single().status)
        assertEquals("BACKGROUND_DISPLAY_LOST", result.toolResults.single().content)
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertTrue(result.messages.any { it is AgentMessage.Tool && it.content == "ERROR: BACKGROUND_DISPLAY_LOST" })
    }

    @Test
    fun `pre-approval veto blocks before asking for approval`() {
        val tool = PhoneVetoTool()
        val registry = ToolRegistry(listOf(tool))
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "phone_test"))),
            ModelReply.Text("done"),
        )
        val result = AgentLoop(
            model,
            ActionExecutor(registry, gate, preApproval = { _, _ ->
                ToolOutput(ToolStatus.ERROR, "BACKGROUND_KEY_UNSUPPORTED")
            }),
            MemoryRunStore(),
        ).run(RunSpec("run-preapproval", "veto", maxSteps = 3))

        assertTrue(gate.requests.isEmpty())
        assertFalse(tool.executed)
        assertEquals(ToolStatus.ERROR, result.toolResults.single().status)
        assertEquals("BACKGROUND_KEY_UNSUPPORTED", result.toolResults.single().content)
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertTrue(result.messages.any { it is AgentMessage.Tool && it.content == "ERROR: BACKGROUND_KEY_UNSUPPORTED" })
    }

    @Test
    fun `pre-approval veto short-circuits approval and pre-execute`() {
        val tool = PhoneVetoTool()
        val registry = ToolRegistry(listOf(tool))
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        var preExecuteCalls = 0
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "phone_test"))),
            ModelReply.Text("done"),
        )
        val result = AgentLoop(
            model,
            ActionExecutor(
                registry,
                gate,
                preApproval = { _, _ -> ToolOutput(ToolStatus.ERROR, "BACKGROUND_KEY_UNSUPPORTED") },
                preExecute = { _, _ ->
                    preExecuteCalls += 1
                    null
                },
            ),
            MemoryRunStore(),
        ).run(RunSpec("run-veto-order", "veto order", maxSteps = 3))

        assertTrue(gate.requests.isEmpty())
        assertEquals(0, preExecuteCalls)
        assertFalse(tool.executed)
        assertEquals("BACKGROUND_KEY_UNSUPPORTED", result.toolResults.single().content)
    }

    @Test
    fun `step budget stops the loop and marks failure`() {
        val (workspace, registry) = workspace()
        Files.writeString(workspace.root.resolve("input.txt"), "x")
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "workspace_read", mapOf("path" to "input.txt")))),
            ModelReply.Text("should not be reached"),
        )
        val result = AgentLoop(model, ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)), MemoryRunStore())
            .run(RunSpec("run-3", "loop", maxSteps = 1))

        assertEquals(RunPhase.FAILED, result.phase)
        assertEquals("step-limit", result.error)
        assertEquals(1, model.requests.size)
    }

    @Test
    fun `path traversal is rejected by the execution layer`() {
        val (workspace, registry) = workspace()
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "workspace_write", mapOf("path" to "../escape.txt", "content" to "no")))),
            ModelReply.Text("could not write"),
        )
        val result = AgentLoop(model, ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)), MemoryRunStore())
            .run(RunSpec("run-4", "escape", maxSteps = 3))

        assertEquals(ToolStatus.ERROR, result.toolResults.single().status)
        assertFalse(Files.exists(workspace.root.parent.resolve("escape.txt")))
    }

    @Test
    fun `model failure marks the run failed`() {
        val (_, registry) = workspace()
        val result = AgentLoop(
            FakeModel(ModelReply.Failure("network", "offline")),
            ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)),
            MemoryRunStore(),
        ).run(RunSpec("run-5", "fail", maxSteps = 2))

        assertEquals(RunPhase.FAILED, result.phase)
        assertEquals("network: offline", result.error)
    }

    @Test
    fun `run control stops before the next tool side effect`() {
        val (workspace, registry) = workspace()
        Files.writeString(workspace.root.resolve("input.txt"), "x")
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "workspace_read", mapOf("path" to "input.txt")))),
            ModelReply.Text("should not be reached"),
        )
        var checks = 0
        val result = AgentLoop(
            model,
            ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)),
            MemoryRunStore(),
            control = RunControl {
                checks += 1
                checks == 1
            },
        ).run(RunSpec("run-stop", "stop", maxSteps = 4))

        assertEquals(RunPhase.INTERRUPTED, result.phase)
        assertEquals("stopped-by-user", result.error)
        assertTrue(result.toolResults.isEmpty())
        assertEquals(1, model.requests.size)
    }

    @Test
    fun `file run store survives a new instance`() {
        val root = temporary.newFolder("runs").toPath()
        val store = FileRunStore(root)
        store.begin(RunSpec("run-6", "persist"))
        store.transition("run-6", RunPhase.RUNNING)
        store.step("run-6", 2)

        val snapshot = FileRunStore(root).snapshot("run-6")
        assertNotNull(snapshot)
        assertEquals(RunPhase.RUNNING, snapshot?.phase)
        assertEquals(2, snapshot?.step)
    }

    private class EchoTool(private val payloadFor: (ToolCall) -> String) : AgentTool {
        override val risk = ToolRisk.READ
        override val spec = ToolSpec(
            name = "echo",
            description = "returns a fixed payload",
            parameters = mapOf("type" to "object"),
        )

        override fun execute(call: ToolCall): ToolOutput = ToolOutput(ToolStatus.OK, payloadFor(call))
    }

    private fun echoRun(payloadFor: (ToolCall) -> String, vararg replies: ModelReply): Pair<FakeModel, RunResult> {
        val model = FakeModel(*replies)
        val result = AgentLoop(
            model,
            ActionExecutor(ToolRegistry(listOf(EchoTool(payloadFor))), RecordingGate(ApprovalDecision.ALLOW_ONCE)),
            MemoryRunStore(),
        ).run(RunSpec("run-context", "context", maxSteps = replies.size + 1))
        return model to result
    }

    @Test
    fun `oversized tool result is clipped for the model but kept whole in the run result`() {
        val payload = "x".repeat(AgentLoop.MAX_TOOL_RESULT_CHARS + 5_000)
        val (model, result) = echoRun(
            { payload },
            ModelReply.Calls(listOf(ToolCall("c1", "echo"))),
            ModelReply.Text("done"),
        )

        // The UI and the run store must still see exactly what the tool returned.
        assertEquals(payload, result.toolResults.single().content)

        val sent = model.requests[1].messages.filterIsInstance<AgentMessage.Tool>().single().content
        assertTrue(sent.length < payload.length)
        assertTrue(sent.startsWith(payload.take(AgentLoop.MAX_TOOL_RESULT_CHARS)))
        assertTrue(sent.contains("truncated 5000 chars"))
    }

    @Test
    fun `a tool result exactly at the budget is sent verbatim`() {
        val payload = "y".repeat(AgentLoop.MAX_TOOL_RESULT_CHARS)
        val (model, result) = echoRun(
            { payload },
            ModelReply.Calls(listOf(ToolCall("c1", "echo"))),
            ModelReply.Text("done"),
        )

        assertEquals(payload, model.requests[1].messages.filterIsInstance<AgentMessage.Tool>().single().content)
        assertEquals(payload, result.toolResults.single().content)
    }

    @Test
    fun `older tool results age out of the model request but stay in the run transcript`() {
        // R27.12：批量定锚后，6 步远未攒够一整批，预算也充裕 —— 已发出的工具结果必须原样保留，
        // 这正是前缀缓存能逐字节命中的前提。
        val (model, result) = echoRun(
            { call -> "payload-${call.id}" },
            ModelReply.Calls(listOf(ToolCall("c1", "echo"))),
            ModelReply.Calls(listOf(ToolCall("c2", "echo"))),
            ModelReply.Calls(listOf(ToolCall("c3", "echo"))),
            ModelReply.Calls(listOf(ToolCall("c4", "echo"))),
            ModelReply.Calls(listOf(ToolCall("c5", "echo"))),
            ModelReply.Calls(listOf(ToolCall("c6", "echo"))),
            ModelReply.Text("done"),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)

        val sent = model.requests.last().messages.filterIsInstance<AgentMessage.Tool>()
        assertEquals(6, sent.size)
        // Providers pair a tool result with its call by id, so ids and names must
        // survive aging or the transcript becomes malformed and the request fails.
        assertEquals((1..6).map { "c$it" }, sent.map { it.callId })
        assertEquals(List(6) { "echo" }, sent.map { it.name })
        assertEquals(
            (1..6).map { "payload-c$it" },
            sent.map { it.content },
        )

        // 攒够一整批后一次性清理：最旧的若干条换成占位符，最近 N 条保持原文，
        // 调用 id 与工具名仍然成对保留。
        val aged = mutableListOf<AgentMessage>(
            AgentMessage.System("rules"),
            AgentMessage.User("goal"),
        )
        for (id in 1..12) {
            aged += AgentMessage.Assistant(null, listOf(ToolCall("c$id", "echo")))
            aged += AgentMessage.Tool("c$id", "echo", "payload-c$id")
        }
        val (projected, report) = ContextCompactor.compactForRequest(aged, ContextBudget(keepRecentToolResults = 4))
        assertTrue(report.applied)
        assertEquals("tool_age", report.stage)
        val agedTools = projected.filterIsInstance<AgentMessage.Tool>()
        assertEquals((1..12).map { "c$it" }, agedTools.map { it.callId })
        assertEquals(List(12) { "echo" }, agedTools.map { it.name })
        assertEquals(
            (9..12).map { "payload-c$it" },
            agedTools.takeLast(4).map { it.content },
        )
        assertTrue(
            agedTools.dropLast(4).all { it.content.contains("omitted to fit the context window") },
        )

        val assistants = model.requests.last().messages.filterIsInstance<AgentMessage.Assistant>()
        assertEquals((1..6).map { "c$it" }, assistants.flatMap { it.calls }.map { it.id })

        // Aging is a property of the request only; the run keeps its own history.
        assertEquals(
            (1..6).map { "payload-c$it" },
            result.messages.filterIsInstance<AgentMessage.Tool>().map { it.content },
        )
    }

    @Test
    fun `a run within the recent-result budget sends every tool result verbatim`() {
        val (model, _) = echoRun(
            { call -> "payload-${call.id}" },
            ModelReply.Calls(listOf(ToolCall("c1", "echo"))),
            ModelReply.Calls(listOf(ToolCall("c2", "echo"))),
            ModelReply.Text("done"),
        )

        val sent = model.requests.last().messages.filterIsInstance<AgentMessage.Tool>()
        assertEquals(listOf("payload-c1", "payload-c2"), sent.map { it.content })
    }

    private class FakeStreamingModel(
        private val steps: List<Pair<List<String>, ModelReply>>,
    ) : StreamingModelClient {
        private var index = 0

        override fun complete(request: ModelRequest): ModelReply = complete(request) { }

        override fun complete(request: ModelRequest, onText: (String) -> Unit): ModelReply {
            val (deltas, reply) = steps.getOrNull(index++)
                ?: return ModelReply.Failure("no-reply", "fake streaming model exhausted")
            for (delta in deltas) onText(delta)
            return reply
        }
    }

    @Test
    fun `streaming model emits step start and incremental text deltas across steps`() {
        val (workspace, registry) = workspace()
        Files.writeString(workspace.root.resolve("input.txt"), "hello")
        val model = FakeStreamingModel(
            listOf(
                listOf("Reading ", "file...") to ModelReply.Calls(
                    listOf(ToolCall("c1", "workspace_read", mapOf("path" to "input.txt"))),
                    "Reading file...",
                ),
                listOf("File ", "says ", "hello.") to ModelReply.Text("File says hello."),
            ),
        )
        val trace = mutableListOf<String>()
        val observer = object : RunObserver {
            override fun onStepStarted(step: Int) {
                trace += "step:$step"
            }

            override fun onText(delta: String) {
                trace += "delta:$delta"
            }
        }
        val result = AgentLoop(
            model,
            ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)),
            MemoryRunStore(),
            observer = observer,
        ).run(RunSpec("run-stream", "read and explain", maxSteps = 4))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals("File says hello.", result.finalText)
        assertEquals(
            listOf(
                "step:1",
                "delta:Reading ",
                "delta:file...",
                "step:2",
                "delta:File ",
                "delta:says ",
                "delta:hello.",
            ),
            trace,
        )
    }

    @Test
    fun `streaming observer receives tool lifecycle alongside text deltas`() {
        val (workspace, registry) = workspace()
        Files.writeString(workspace.root.resolve("input.txt"), "ok")
        val model = FakeStreamingModel(
            listOf(
                listOf("Checking") to ModelReply.Calls(
                    listOf(ToolCall("c1", "workspace_read", mapOf("path" to "input.txt"))),
                    "Checking",
                ),
                listOf("All done") to ModelReply.Text("All done"),
            ),
        )
        val trace = mutableListOf<String>()
        val observer = object : RunObserver {
            override fun onStepStarted(step: Int) {
                trace += "step:$step"
            }

            override fun onText(delta: String) {
                trace += "text:$delta"
            }

            override fun onToolStarted(call: ToolCall) {
                trace += "tool_start:${call.name}"
            }

            override fun onToolFinished(call: ToolCall, result: ToolResult) {
                trace += "tool_end:${call.name}:${result.status}"
            }
        }
        val result = AgentLoop(
            model,
            ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)),
            MemoryRunStore(),
            observer = observer,
        ).run(RunSpec("run-stream-tools", "check", maxSteps = 4))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(
            listOf(
                "step:1",
                "text:Checking",
                "tool_start:workspace_read",
                "tool_end:workspace_read:OK",
                "step:2",
                "text:All done",
            ),
            trace,
        )
    }

    @Test
    fun `in-flight model failure when control is stopped persists interrupted with stop reason`() {
        val (_, registry) = workspace()
        val store = MemoryRunStore()
        var stopped = false
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                stopped = true
                return ModelReply.Failure("model-transport", "Socket closed")
            }
        }
        val result = AgentLoop(
            model,
            ActionExecutor(registry, RecordingGate(ApprovalDecision.ALLOW_ONCE)),
            store,
            control = object : RunControl {
                override fun beforeStep(): Boolean = !stopped
                override fun isStopped(): Boolean = stopped
                override fun stopReason(): String = "fgs-system-timeout"
            },
        ).run(RunSpec("run-abort", "abort in flight", maxSteps = 3))

        assertEquals(RunPhase.INTERRUPTED, result.phase)
        assertEquals("fgs-system-timeout", result.error)
        assertEquals(RunPhase.INTERRUPTED, store.snapshot("run-abort")?.phase)
        assertEquals("fgs-system-timeout", store.snapshot("run-abort")?.reason)
    }

    @Test
    fun `tool boundary can report a lost display before blocking the next model step`() {
        val tool = PhoneVetoTool()
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        val expectedCall = ToolCall("c1", "phone_test")
        val model = FakeModel(ModelReply.Calls(listOf(expectedCall)))
        var modelSteps = 0
        val result = AgentLoop(
            model,
            ActionExecutor(
                ToolRegistry(listOf(tool)),
                gate,
                preApproval = { _, _ -> ToolOutput(ToolStatus.ERROR, "BACKGROUND_DISPLAY_LOST") },
            ),
            MemoryRunStore(),
            control = object : RunControl {
                override fun beforeStep(): Boolean = ++modelSteps == 1
                override fun beforeTool(call: ToolCall): Boolean = call == expectedCall
            },
        ).run(RunSpec("run-display-lost", "read the display", maxSteps = 3))

        assertEquals(RunPhase.INTERRUPTED, result.phase)
        assertEquals(1, model.requests.size)
        assertEquals(ToolStatus.ERROR, result.toolResults.single().status)
        assertEquals("BACKGROUND_DISPLAY_LOST", result.toolResults.single().content)
        assertTrue(gate.requests.isEmpty())
        assertFalse(tool.executed)
    }

    @Test
    fun `safety policy hard deny in agent loop refuses without approval or execution`() {
        val tool = PhoneVetoTool()
        val registry = ToolRegistry(listOf(tool))
        val gate = RecordingGate(ApprovalDecision.ALLOW_ONCE)
        val store = MemoryRunStore()
        val model = FakeModel(
            ModelReply.Calls(listOf(ToolCall("c1", "phone_test"))),
            ModelReply.Text("stopped payment"),
        )
        val executor = ActionExecutor(
            registry,
            gate,
            safetyPolicy = { _, _ ->
                ActionSafetyPolicy.Verdict(
                    ActionSafetyPolicy.Tier.HARD_DENY,
                    "PAYMENT_HARD_DENIED",
                    "payment action is hard-denied",
                )
            },
        )
        val result = AgentLoop(model, executor, store)
            .run(RunSpec("run-hard-deny", "pay", maxSteps = 3))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertTrue(gate.requests.isEmpty())
        assertFalse(tool.executed)
        assertEquals(ToolStatus.DENIED, result.toolResults.single().status)
        assertTrue(result.messages.any { it is AgentMessage.Tool && it.content.contains("PAYMENT_HARD_DENIED") })
        assertFalse(store.snapshot("run-hard-deny")!!.lastToolStatus == "STARTED")
    }
}
