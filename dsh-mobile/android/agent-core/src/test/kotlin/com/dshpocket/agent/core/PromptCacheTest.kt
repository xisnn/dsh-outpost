package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PromptCacheTest {
    private val tools = listOf(ToolSpec("read", "Read a note", mapOf("type" to "object")))
    private val turns = listOf(AgentMessage.System("rules"), AgentMessage.User("first"),
        AgentMessage.Assistant("answer"), AgentMessage.User("next"), AgentMessage.User("finish", reminder = true))
    private val request = ModelRequest(turns, tools, "session-a")
    private fun config(protocol: ModelProtocol) = ModelConfig(protocol, "https://example.invalid/v1", "chat", "fixture")
    private class Capture(val respond: (JsonObject) -> HttpResponse) : HttpTransport {
        val bodies = mutableListOf<JsonObject>()
        override fun post(request: HttpRequest): HttpResponse {
            val body = Json.parseToJsonElement(request.body).jsonObject
            bodies += body
            return respond(body)
        }
    }
    private val success = HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}""")

    @Test fun summaryWithholdsWholeSensitiveTurnsAndTheirReplies() {
        val turns = listOf("user" to "请保留这句话。\n密码信息", "assistant" to "仅供本次查看",
            "user" to "请保留散步计划。", "assistant" to "明天出发")
        val summary = ContextCompactor.summarizeConversationTurns(turns)
        val request = ContextCompactor.buildManualCompactionRequest(null, turns).messages.last() as AgentMessage.User
        for (result in listOf(summary, request.text)) {
            assertFalse(result.contains("请保留这句话"))
            assertFalse(result.contains("仅供本次查看"))
            assertTrue(result.contains("请保留散步计划"))
        }
    }

    @Test fun priorTurnGetsOneBreakpointAndRemindersDoNotMoveIt() {
        val transport = Capture { success }
        val model = CloudModelClient(config(ModelProtocol.ANTHROPIC), transport)
        model.complete(request)
        val body = transport.bodies.single()
        val mark = Json.parseToJsonElement("""{"type":"ephemeral"}""")
        assertEquals(mark, body.getValue("tools").jsonArray.last().jsonObject["cache_control"])
        assertEquals(mark, body.getValue("system").jsonArray.single().jsonObject["cache_control"])
        val history = body.getValue("messages").jsonArray
        val marked = history.filter { msg -> msg.jsonObject.getValue("content").jsonArray.any { it.jsonObject["cache_control"] == mark } }
        assertEquals(1, marked.size)
        assertEquals("answer", marked.single().jsonObject.getValue("content").jsonArray.last().jsonObject.getValue("text").jsonPrimitive.content)
        model.complete(request.copy(messages = turns.take(2)))
        assertFalse(transport.bodies.last().getValue("messages").toString().contains("cache_control"))
    }

    @Test fun foldingTheLastUserTurnKeepsItsHistoryBreakpointBetweenToolSteps() {
        val prior = buildList {
            add(AgentMessage.System("rules"))
            repeat(6) {
                add(AgentMessage.User("必须保留步行约定。"))
                add(AgentMessage.Assistant("背景材料。".repeat(300)))
            }
            add(AgentMessage.Assistant(null, listOf(ToolCall("last", "read"))))
            add(AgentMessage.Tool("last", "read", "a small note"))
        }
        val (folded, report) = ContextCompactor.compactForRequest(prior, ContextBudget(
            contextWindowTokens = 5000, reserveOutputTokens = 1000, keepRecentConversationMessages = 2))
        assertEquals("turn_summary", report.stage)
        val end = folded.filterIsInstance<AgentMessage.Assistant>().single { it.closesCompactedHistory }
        val transport = Capture { success }
        val model = CloudModelClient(config(ModelProtocol.ANTHROPIC), transport)
        model.complete(request.copy(messages = folded))
        model.complete(request.copy(messages = folded + AgentMessage.User("finish", reminder = true)))
        for (body in transport.bodies) {
            val marked = body.getValue("messages").jsonArray.flatMap { it.jsonObject.getValue("content").jsonArray }
                .map { it.jsonObject }.filter { "cache_control" in it }
            // R27.12：历史断点仍钉在压缩边界上；本轮已产生工具交互时再多一个尾部移动断点。
            assertEquals(end.text, marked.first().getValue("text").jsonPrimitive.content)
            assertEquals(2, marked.size)
            assertTrue(countCacheBreakpoints(body) <= MAX_CACHE_BREAKPOINTS)
        }
    }

    @Test fun toolLoopStepsCarryAMovingTailBreakpointWithinTheFourBreakpointCap() {
        val transport = Capture { success }
        val model = CloudModelClient(config(ModelProtocol.ANTHROPIC), transport)
        var history = listOf<AgentMessage>(
            AgentMessage.System("rules"),
            AgentMessage.User("turn one"),
            AgentMessage.Assistant("earlier answer"),
            AgentMessage.User("goal"),
        )
        model.complete(request.copy(messages = history))
        // 多轮首步：system + tools + prior 尾 = 3 个断点；本轮尚无工具流量，故不加尾部断点。
        assertEquals(1, markedMessageCount(transport.bodies.last()))
        assertEquals(3, countCacheBreakpoints(transport.bodies.last()))

        for (step in 1..6) {
            history = history +
                AgentMessage.Assistant(null, listOf(ToolCall("id$step", "read"))) +
                AgentMessage.Tool("id$step", "read", "result $step")
            model.complete(request.copy(messages = history))
            val body = transport.bodies.last()
            // 工具循环第 2..K 步：历史断点 + 尾部移动断点，总数恰好等于上限，绝不超标。
            assertEquals(2, markedMessageCount(body))
            assertEquals(4, countCacheBreakpoints(body))
            assertTrue(countCacheBreakpoints(body) <= MAX_CACHE_BREAKPOINTS)
            val tail = body.getValue("messages").jsonArray.last().jsonObject
            val lastBlock = tail.getValue("content").jsonArray.last().jsonObject
            assertEquals(Json.parseToJsonElement("""{"type":"ephemeral"}"""), lastBlock["cache_control"])
        }

        // 下一轮（新的用户轮次）：回到 system + tools + prior 尾 三个断点，没有工具流量故不加尾断点。
        model.complete(request.copy(messages = history + AgentMessage.User("next question")))
        assertEquals(1, markedMessageCount(transport.bodies.last()))
        assertEquals(3, countCacheBreakpoints(transport.bodies.last()))
    }

    private fun markedMessageCount(body: JsonObject): Int = body.getValue("messages").jsonArray.count { msg ->
        msg.jsonObject.getValue("content").jsonArray.any { it.jsonObject.containsKey("cache_control") }
    }

    @Test fun cacheKeyFollowsSessionAcrossBothOpenAiFormats() {
        val keys = listOf(ModelProtocol.OPENAI_COMPAT, ModelProtocol.OPENAI_RESPONSES).map { protocol ->
            val transport = Capture { success }
            val model = CloudModelClient(config(protocol), transport, "session-a")
            for (id in listOf(null, "session-a", "session-b")) model.complete(request.copy(sessionId = id))
            val keys = transport.bodies.map { it.getValue("prompt_cache_key").jsonPrimitive.content }
            assertEquals(keys[0], keys[1]); assertNotEquals(keys[0], keys[2]); assertFalse(keys[0].contains("session-a"))
            keys[0]
        }
        assertEquals(keys[0], keys[1])
    }

    @Test fun onlyTheOfficialDeepSeekHostSkipsTheSessionCacheKey() {
        // 直连官方 host（已知拒收 prompt_cache_key）不发该字段。
        val direct = Capture { success }
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.deepseek.com/v1", "deepseek-chat", "k"), direct, "s-1")
            .complete(request.copy(sessionId = "s-1"))
        assertFalse(direct.bodies.single().containsKey("prompt_cache_key"))

        // 聚合/中转网关即使路由 deepseek* 模型也必须带上稳定的会话级 key。
        for (gateway in listOf(
            "https://gateway.example.invalid/v1" to "deepseek-chat",
            "https://gateway.example.invalid/v1" to "workbuddy/deepseek-v4.1-flash",
            "https://openrouter.example.invalid/api/v1" to "deepseek/deepseek-r1",
        )) {
            val routed = Capture { success }
            CloudModelClient(ModelConfig(ModelProtocol.OPENAI_COMPAT, gateway.first, gateway.second, "k"), routed, "s-1")
                .complete(request.copy(sessionId = "s-1"))
            val key = routed.bodies.single()["prompt_cache_key"]?.jsonPrimitive?.content
            assertNotNull("gateway ${gateway.second} must receive prompt_cache_key", key)
            assertFalse(key!!.contains("s-1"))
        }
    }

    @Test fun unsupportedOptionsAreRemovedOnlyAfterExplicitRejection() {
        val transport = Capture { body ->
            val field = listOf("prompt_cache_key", "stream_options").firstOrNull(body::containsKey)
            if (field == null) success else HttpResponse(400, """{"error":{"code":"unsupported_parameter","param":"$field"}}""")
        }
        val model = CloudModelClient(config(ModelProtocol.OPENAI_COMPAT), transport)
        repeat(2) { assertTrue(model.complete(request) is ModelReply.Text) }
        assertEquals(4, transport.bodies.size)
        assertEquals(transport.bodies[2], transport.bodies[3])
        assertEquals(transport.bodies[0].getValue("messages"), transport.bodies[3].getValue("messages"))
        for (error in listOf(HttpResponse(401, "unknown prompt_cache_key"), HttpResponse(422, "invalid model"),
            HttpResponse(400, "data: {\"message\":\"unknown stream_options\"}\n\n"))) {
            val denied = Capture { error }
            assertTrue(CloudModelClient(config(ModelProtocol.OPENAI_COMPAT), denied).complete(request) is ModelReply.Failure)
            assertEquals(1, denied.bodies.size)
        }
    }

    @Test fun claudeUsesCumulativeTotalsAndCountsThinkingOnlyReplies() {
        val recorded = mutableListOf<TokenUsage>()
        val events = listOf("""{"type":"message_start","message":{"usage":{"input_tokens":100,"cache_read_input_tokens":40,"cache_creation_input_tokens":8}}}""",
            """{"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"input_tokens":95,"cache_read_input_tokens":60,"output_tokens":20}}""")
        val transport = Capture { HttpResponse(200, events.joinToString("\n\n") { "data: $it" }) }
        val reply = CloudModelClient(config(ModelProtocol.ANTHROPIC), transport, onUsage = recorded::add).complete(request)
        assertTrue(reply is ModelReply.Failure)
        assertEquals(TokenUsage(163, 20, 60, 8), recorded.single())
    }

    @Test fun incompleteResponsesKeepTheirMeasuredInput() {
        val data = """{"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":90,"output_tokens":10,"input_tokens_details":{"cached_tokens":25}}}}"""
        val transport = Capture { HttpResponse(200, "data: $data\n\n") }
        val recorded = mutableListOf<TokenUsage>()
        val reply = CloudModelClient(config(ModelProtocol.OPENAI_RESPONSES), transport, onUsage = recorded::add).complete(request)
        assertTrue(reply is ModelReply.Failure)
        assertEquals(TokenUsage(90, 10, 25), recorded.single())
    }

    @Test fun onlyInputsWithKnownReadCountsContributeToTheDenominator() {
        val sum = TokenUsage(120, 10, 64, 8) + TokenUsage(40, 3) + TokenUsage(80, 2, 0)
        assertEquals(240, sum.inputTokens); assertEquals(200, sum.measuredInputTokens)
        assertEquals(64, sum.cachedInputTokens); assertEquals(8, sum.cacheCreationInputTokens)
        assertNull((TokenUsage() + TokenUsage(10, 1)).cachedInputTokens)
    }

    @Test fun agingKeepsTheProjectedPrefixBetweenBatchesAtSoftPressure() {
        val budget = ContextBudget(contextWindowTokens = 9000, reserveOutputTokens = 1000, pruneThresholdRatio = 0.12,
            compactThresholdRatio = 0.95, keepRecentToolResults = 2)
        var history = listOf<AgentMessage>(AgentMessage.System("rules ".repeat(950)), AgentMessage.User("goal"))
        val changed = mutableListOf<Int>()
        for (step in 1..14) {
            val raw = history + AgentMessage.Assistant(null, listOf(ToolCall("id$step", "read"))) +
                AgentMessage.Tool("id$step", "read", "note $step")
            val (next, report) = ContextCompactor.compactForRequest(raw, budget)
            if (report.applied) changed += step else assertEquals(history, next.take(history.size))
            history = next
        }
        // R27.12：未超 hardLimit 时固定攒够 TOOL_AGE_BATCH_TRIGGER 步才整批清理一次，
        // 而不是旧实现的「首锚点 batch=2 → 之后每 8 步」双节奏。
        assertEquals(listOf(10), changed)
    }

    @Test fun moderateOutputsArePrunedOnlyInGroupsUnderSoftPressure() {
        val budget = ContextBudget(contextWindowTokens = 20000, reserveOutputTokens = 2000,
            pruneThresholdRatio = 0.1, compactThresholdRatio = 0.9, keepRecentToolResults = 32)
        var history = listOf<AgentMessage>(AgentMessage.System("rules ".repeat(1200)), AgentMessage.User("read"))
        val changed = mutableListOf<Int>()
        for (step in 1..9) {
            val raw = history + AgentMessage.Assistant(null, listOf(ToolCall("id$step", "read"))) +
                AgentMessage.Tool("id$step", "read", "x".repeat(2250))
            val (next, report) = ContextCompactor.compactForRequest(raw, budget)
            if (report.applied) changed += step else assertEquals(history, next.take(history.size))
            history = next
        }
        assertEquals(listOf(4, 8), changed)
    }

    @Test fun endOfTurnReminderPreservesCurrentUserImageAtSoftPressure() {
        val image = ModelImagePart("image/png", "AA==")
        val messages = listOf(AgentMessage.System("rules ".repeat(900)), AgentMessage.User("look", listOf(image)),
            AgentMessage.User("finish", reminder = true))
        val (result, _) = ContextCompactor.compactForRequest(messages, ContextBudget(contextWindowTokens = 8000,
            reserveOutputTokens = 1000, pruneThresholdRatio = 0.1, compactThresholdRatio = 0.95))
        assertEquals(listOf(image), result.filterIsInstance<AgentMessage.User>().first().images)
    }

    @Test fun nextGenerationModelsInferTheirRealMillionTokenWindows() {
        // 新一代 1M 窗口：不再掉进 32K 兜底，也不再被旧的 128K / 200K 家族规则卡死。
        for (model in listOf(
            "workbuddy/minimax-m4", "minimax-m3", "mmodel_latest",
            "workbuddy/deepseek-v4.1-flash", "deepseek-v4", "deepseek-flash", "dfmodel",
            "workbuddy/kimi-k3.1-pro", "kimi-k3-1",
            "auto/qwen4-max", "qwen-4-turbo", "qmodel_latest",
            "claude-opus-5-5", "claude-sonnet-5-2",
        )) {
            assertEquals(model, 1_000_000, ModelWindowCatalog.inferContextWindow(model))
        }
        assertEquals(500_000, ModelWindowCatalog.inferContextWindow("glm-5.4"))
        assertEquals(272_000, ModelWindowCatalog.inferContextWindow("gpt-6.2-sol"))

        // 旧家族与显式覆盖一律保持既有契约。
        assertEquals(128_000, ModelWindowCatalog.inferContextWindow("deepseek-chat"))
        assertEquals(128_000, ModelWindowCatalog.inferContextWindow("deepseek-r1"))
        assertEquals(128_000, ModelWindowCatalog.inferContextWindow("kimi-k2"))
        assertEquals(128_000, ModelWindowCatalog.inferContextWindow("qwen3-max"))
        assertEquals(200_000, ModelWindowCatalog.inferContextWindow("claude-3-7-sonnet-20250219"))
        assertEquals(400_000, ModelWindowCatalog.inferContextWindow("gpt-5-mini"))
        assertEquals(32_000, ModelWindowCatalog.inferContextWindow("local-custom-7b"))
        assertEquals(64_000, ModelWindowCatalog.inferContextWindow("workbuddy/minimax-m4", explicitWindow = 64_000))
    }
}
