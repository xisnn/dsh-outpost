package com.dshpocket.agent

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.core.*
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.Calendar

@RunWith(AndroidJUnit4::class)
class CachePerformanceAcceptance {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private val origin = "http://127.0.0.1:29376"
    private val protocols = listOf("chat" to ModelProtocol.OPENAI_COMPAT, "responses" to ModelProtocol.OPENAI_RESPONSES,
        "claude" to ModelProtocol.ANTHROPIC, "deepseek" to ModelProtocol.OPENAI_COMPAT, "gemini" to ModelProtocol.GEMINI)
    private val records get() = File(app.cacheDir, "r276").apply { mkdirs() }

    private fun requireFixture() {
        require(app.packageName == "com.dshoutpost.p1.r276" && android.os.Build.SUPPORTED_ABIS.first() == "x86_64")
    }

    private fun configure(label: String, protocol: ModelProtocol) {
        AgentSettingsStore(app).save(protocol.name, "$origin/$label/v1", "$label-fixture", "local-fixture")
    }

    private fun turn(owner: AgentRuntime, goal: String): JSONObject {
        val run = owner.startCloud(goal)
        check(run.optBoolean("ok")) { run.toString() }
        val id = run.getString("runId")
        val deadline = SystemClock.elapsedRealtime() + 240000
        while (SystemClock.elapsedRealtime() < deadline) {
            val state = owner.snapshot()
            when (state.optString("phase")) {
                "completed" -> if (!state.getBoolean("active") && state.getString("runId") == id) return state
                "interrupted", "failed", "waiting_user" -> error("$goal: "+state.optString("error")+" "+state.optString("reason"))
            }
            SystemClock.sleep(80)
        }
        error("Turn timed out: $run")
    }

    @Test fun paired() {
        requireFixture()
        val sessions = protocols.associate { (label, protocol) ->
            configure(label, protocol)
            val id = AgentRuntime.get(app).createSession("缓存验证 $label").getString("activeSessionId")
            val owner = AgentRuntime.get(app, id)
            turn(owner, "必须保留清晨步行这句原话。")
            turn(owner, "请复述上一轮的步行约定。")
            label to owner
        }
        val chat = sessions.getValue("chat")
        configure("chat", ModelProtocol.OPENAI_COMPAT)
        AgentRuntime.get(app).switchSession(chat.threadId)
        repeat(16) { i -> turn(chat, "第 " + (i+1) + " 段的步道怎么走？") }
        File(records, "paired.json").writeText(JSONObject().put("chat", chat.threadId).toString())
    }

    @Test fun journey() = runJourney(protocols, "journey", "R276-JOURNEY 必须保留清晨步行这句原话。")

    @Test fun quotes() = runJourney(listOf(protocols.first()), "quotes", "必须保留清晨步行这句原话。")

    private fun runJourney(routes: List<Pair<String, ModelProtocol>>, scenario: String, firstGoal: String) {
        requireFixture()
        val settings = AgentSettingsStore(app)
        fun configureJourney(label: String, protocol: ModelProtocol) {
            settings.save(protocol.name, "$origin/$label/$scenario/v1", "$label-fixture", "local-fixture")
            settings.setProfileContextWindow(settings.listProfiles().getString("activeProfileId"), 16000)
        }
        val owners = routes.associate { (label, protocol) ->
            configureJourney(label, protocol)
            val root = AgentRuntime.get(app)
            val owner = AgentRuntime.get(app, root.createSession("长任务 $label").getString("activeSessionId"))
            for (n in 1..32) owner.writeWorkspaceFile("note$n.txt", "第 $n 段\n" + "沿岸的木桥连接东门与河岸。".repeat(170))
            turn(owner, firstGoal)
            label to owner
        }
        val minute = Calendar.getInstance().get(Calendar.MINUTE)
        while (Calendar.getInstance().get(Calendar.MINUTE) == minute) SystemClock.sleep(250)
        val result = JSONObject()
        for ((label, protocol) in routes) {
            configureJourney(label, protocol)
            val owner = owners.getValue(label)
            AgentRuntime.get(app).switchSession(owner.threadId)
            val state = turn(owner, "接着上轮的步行约定，逐个读取工作区的 note1.txt 至 note32.txt 并总结。")
            result.put(label, JSONObject().put("session", owner.threadId).put("usage", state.opt("usage")))
        }
        File(records, "$scenario.json").writeText(result.toString(2))
    }

    @Test fun capture() {
        requireFixture()
        val sessions = protocols.associate { (label, protocol) ->
            configure(label, protocol)
            val id = AgentRuntime.get(app).createSession("缓存验证 $label").getString("activeSessionId")
            val owner = AgentRuntime.get(app, id)
            turn(owner, "R276-FIRST 必须保留清晨步行这句原话。")
            label to owner
        }
        val minute = Calendar.getInstance().get(Calendar.MINUTE)
        while (Calendar.getInstance().get(Calendar.MINUTE) == minute) SystemClock.sleep(250)
        val result = JSONObject()
        for ((label, protocol) in protocols) {
            configure(label, protocol)
            val owner = sessions.getValue(label)
            AgentRuntime.get(app).switchSession(owner.threadId)
            val state = turn(owner, "R276-SECOND 请复述上一轮的步行约定。")
            result.put(label, JSONObject().put("session", owner.threadId).put("usage", state.opt("usage")))
            val workspace = Workspace(File(records, "notes").apply { mkdirs() }.toPath())
            for (n in 1..16) File(workspace.root.toFile(), "note$n.txt").writeText("第$n 段\n" + "沿岸的木桥连接东门与河岸。".repeat(170))
            val tools = ToolRegistry(listOf(WorkspaceReadTool(workspace), WorkspaceListTool(workspace)))
            val model = CloudModelClient(ModelConfig(protocol, "$origin/$label/corpus/v1", "$label-fixture", "local-fixture"))
            // Begin in the collection phase without performing any screen operation.
            val guard = CollectionBudgetGuard(15)
            guard.before(ToolCall("seed", "phone_scroll"), 1, CollectionBudgetGuard.Screen("org.example.fixture", "notes"))
            val loop = AgentLoop(model, ActionExecutor(tools, ApprovalGate { error("Unexpected approval") }), MemoryRunStore(),
                contextBudget = ContextBudget(contextWindowTokens = 16000, reserveOutputTokens = 2048))
            val prior = listOf(AgentMessage.User("必须保留清晨步行这句原话。"), AgentMessage.Assistant("已记下。"))
            val done = loop.run(RunSpec("corpus-$label", "R276-CORPUS 逐段读取笔记并收尾。", 15, priorMessages = prior, sessionId = owner.threadId), guard)
            assertEquals(done.error, RunPhase.COMPLETED, done.phase)
            assertEquals(14, done.toolResults.size)
        }
        val chat = sessions.getValue("chat")
        configure("chat", ModelProtocol.OPENAI_COMPAT)
        AgentRuntime.get(app).switchSession(chat.threadId)
        val history = AgentThreadStore(app)
        repeat(16) { i ->
            history.appendToSession(chat.threadId, "user", "第 "+(i+1)+" 段的步道怎么走？")
            history.appendToSession(chat.threadId, "assistant", "从木桥向东走，到第二个路口左转。河岸沿途有三个休息点。".repeat(5))
        }
        File(records, "sessions.json").writeText(result.toString(2))
    }
}
