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
                .map { it.jsonObject }.single { "cache_control" in it }
            assertEquals(end.text, marked.getValue("text").jsonPrimitive.content)
        }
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
        assertEquals(listOf(4, 12), changed)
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
}
