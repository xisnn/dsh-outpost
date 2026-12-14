package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class PhaseR4ModelAndPolicyTest {
    private class CaptureTransport(private val response: HttpResponse) : HttpTransport {
        lateinit var lastRequest: HttpRequest
        override fun post(request: HttpRequest): HttpResponse {
            lastRequest = request
            return response
        }
    }

    private fun req() = ModelRequest(
        messages = listOf(AgentMessage.User("summarize")),
        tools = emptyList(),
    )

    private fun sse(vararg events: String) = events.joinToString("\n\n")

    @Test
    fun `openai compat encodes reasoning_effort only when not auto`() {
        val tAuto = CaptureTransport(HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "m", "k", thinkingEffort = ThinkingEffort.AUTO), tAuto).complete(req())
        val bodyAuto = Json.parseToJsonElement(tAuto.lastRequest.body).jsonObject
        assertFalse(bodyAuto.containsKey("reasoning_effort"))

        val tHigh = CaptureTransport(HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "m", "k", thinkingEffort = ThinkingEffort.HIGH), tHigh).complete(req())
        val bodyHigh = Json.parseToJsonElement(tHigh.lastRequest.body).jsonObject
        assertEquals("high", bodyHigh["reasoning_effort"]!!.jsonPrimitive.content)
    }

    @Test
    fun `openai responses encodes reasoning effort when configured`() {
        val t = CaptureTransport(HttpResponse(200, """{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_RESPONSES, "https://api.openai.com/v1", "o4-mini", "k", thinkingEffort = ThinkingEffort.MEDIUM), t).complete(req())
        val body = Json.parseToJsonElement(t.lastRequest.body).jsonObject
        assertEquals("medium", body["reasoning"]!!.jsonObject["effort"]!!.jsonPrimitive.content)
    }

    @Test
    fun `anthropic encodes thinking budget for low medium high and disabled for off`() {
        val tHigh = CaptureTransport(
            HttpResponse(200, sse("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}")),
        )
        CloudModelClient(ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude", "k", maxOutputTokens = 2048, thinkingEffort = ThinkingEffort.HIGH), tHigh).complete(req())
        val bodyHigh = Json.parseToJsonElement(tHigh.lastRequest.body).jsonObject
        assertEquals("enabled", bodyHigh["thinking"]!!.jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals(4096, bodyHigh["thinking"]!!.jsonObject["budget_tokens"]!!.jsonPrimitive.int)
        assertTrue(bodyHigh["max_tokens"]!!.jsonPrimitive.int >= 5120)

        val tOff = CaptureTransport(
            HttpResponse(200, sse("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}")),
        )
        CloudModelClient(ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude", "k", thinkingEffort = ThinkingEffort.OFF), tOff).complete(req())
        val bodyOff = Json.parseToJsonElement(tOff.lastRequest.body).jsonObject
        assertEquals("disabled", bodyOff["thinking"]!!.jsonObject["type"]!!.jsonPrimitive.content)
    }

    @Test
    fun `gemini encodes thinkingBudget in generationConfig for non-auto levels`() {
        val tLow = CaptureTransport(
            HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}"""),
        )
        CloudModelClient(ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-2.5-flash", "k", thinkingEffort = ThinkingEffort.LOW), tLow).complete(req())
        val genLow = Json.parseToJsonElement(tLow.lastRequest.body).jsonObject["generationConfig"]!!.jsonObject
        assertEquals(1024, genLow["thinkingConfig"]!!.jsonObject["thinkingBudget"]!!.jsonPrimitive.int)

        val tOff = CaptureTransport(
            HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}"""),
        )
        CloudModelClient(ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-2.5-flash", "k", thinkingEffort = ThinkingEffort.OFF), tOff).complete(req())
        val genOff = Json.parseToJsonElement(tOff.lastRequest.body).jsonObject["generationConfig"]!!.jsonObject
        assertEquals(0, genOff["thinkingConfig"]!!.jsonObject["thinkingBudget"]!!.jsonPrimitive.int)
    }

    @Test
    fun `openai compat streams reasoning_content and captures token usage`() {
        val t = CaptureTransport(
            HttpResponse(
                200,
                sse(
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Step 1\"}}]}",
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\" Step 2\"}}]}",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"Done\"}}],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":35}}",
                    "data: [DONE]",
                ),
            ),
        )
        val texts = mutableListOf<String>()
        val thoughts = mutableListOf<String>()
        val reply = CloudModelClient(ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "deepseek-reasoner", "k"), t)
            .complete(req(), { texts += it }, { thoughts += it })

        assertTrue(reply is ModelReply.Text)
        val ok = reply as ModelReply.Text
        assertEquals("Done", ok.text)
        assertEquals("Step 1 Step 2", ok.thinking)
        assertEquals(listOf("Done"), texts)
        assertEquals(listOf("Step 1", " Step 2"), thoughts)
        assertEquals(TokenUsage(120, 35), ok.usage)
    }

    @Test
    fun `openai responses streams reasoning summary and captures token usage`() {
        val t = CaptureTransport(
            HttpResponse(
                200,
                sse(
                    "event: response.reasoning_summary_text.delta\ndata: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"Think A\"}",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"Ans\"}",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"usage\":{\"input_tokens\":80,\"output_tokens\":19},\"output\":[{\"type\":\"reasoning\",\"summary\":[{\"text\":\"Think A\"}]},{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"Ans\"}]}]}}",
                ),
            ),
        )
        val thoughts = mutableListOf<String>()
        val reply = CloudModelClient(ModelConfig(ModelProtocol.OPENAI_RESPONSES, "https://api.openai.com/v1", "o4", "k"), t)
            .complete(req(), {}, { thoughts += it }) as ModelReply.Text

        assertEquals("Ans", reply.text)
        assertEquals("Think A", reply.thinking)
        assertEquals(listOf("Think A"), thoughts)
        assertEquals(TokenUsage(80, 19), reply.usage)
    }

    @Test
    fun `anthropic streams thinking_delta and captures message start plus delta usage`() {
        val t = CaptureTransport(
            HttpResponse(
                200,
                sse(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":200}}}",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Plan A\"}}",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"Final\"}}",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":44}}",
                ),
            ),
        )
        val thoughts = mutableListOf<String>()
        val reply = CloudModelClient(ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude", "k"), t)
            .complete(req(), {}, { thoughts += it }) as ModelReply.Text

        assertEquals("Final", reply.text)
        assertEquals("Plan A", reply.thinking)
        assertEquals(listOf("Plan A"), thoughts)
        assertEquals(TokenUsage(200, 44), reply.usage)
    }

    @Test
    fun `gemini separates thought parts into onThinking and parses usageMetadata`() {
        val t = CaptureTransport(
            HttpResponse(
                200,
                sse(
                    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"Reason X\"}]}}]}",
                    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Answer Y\"}]}}],\"usageMetadata\":{\"promptTokenCount\":90,\"candidatesTokenCount\":12,\"thoughtsTokenCount\":15}}",
                ),
            ),
        )
        val texts = mutableListOf<String>()
        val thoughts = mutableListOf<String>()
        val reply = CloudModelClient(ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-2.5-pro", "k"), t)
            .complete(req(), { texts += it }, { thoughts += it }) as ModelReply.Text

        assertEquals("Answer Y", reply.text)
        assertEquals("Reason X", reply.thinking)
        assertEquals(listOf("Answer Y"), texts)
        assertEquals(listOf("Reason X"), thoughts)
        assertEquals(TokenUsage(90, 27), reply.usage)
    }

    @Test
    fun `balanced approval mode allows only reversible local tools`() {
        for (tool in listOf("workspace_write", "phone_clipboard_write", "phone_remind", "memory_save")) {
            val strictVerdict = ActionSafetyPolicy.evaluate(
                ActionSafetyPolicy.ActionContext(
                    toolName = tool,
                    risk = ToolRisk.WRITE,
                    approvalMode = ActionSafetyPolicy.ApprovalMode.STRICT,
                ),
            )
            assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, strictVerdict.tier)

            val balancedVerdict = ActionSafetyPolicy.evaluate(
                ActionSafetyPolicy.ActionContext(
                    toolName = tool,
                    risk = ToolRisk.WRITE,
                    approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
                ),
            )
            assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, balancedVerdict.tier)
            assertEquals("BALANCED_LOCAL_AUTONOMOUS", balancedVerdict.code)
        }
    }

    @Test
    fun `balanced approval mode still hard-denies payments`() {
        val payUrlVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_open_url",
                risk = ToolRisk.WRITE,
                arguments = mapOf("url" to "alipays://platformapi/startapp"),
                approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, payUrlVerdict.tier)

        val payTapVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_tap",
                risk = ToolRisk.PHONE,
                targetText = "立即支付",
                approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, payTapVerdict.tier)
    }

    @Test
    fun `balanced approval mode still requires approval for outward and screen tools`() {
        for (pair in listOf(
            "phone_share" to ToolRisk.WRITE,
            "phone_open_url" to ToolRisk.WRITE,
            "phone_tap" to ToolRisk.PHONE,
            "phone_type" to ToolRisk.PHONE,
            "mcp__pc__pc_run_command" to ToolRisk.DANGEROUS,
        )) {
            val verdict = ActionSafetyPolicy.evaluate(
                ActionSafetyPolicy.ActionContext(
                    toolName = pair.first,
                    risk = pair.second,
                    arguments = mapOf("url" to "https://example.com", "text" to "hi"),
                    approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
                ),
            )
            assertEquals(
                "expected REQUIRE_APPROVAL in balanced mode for ${pair.first}",
                ActionSafetyPolicy.Tier.REQUIRE_APPROVAL,
                verdict.tier,
            )
        }
    }

    @Test
    fun `approvalMode and thinkingEffort fromWire fail closed to strict and auto`() {
        assertEquals(ActionSafetyPolicy.ApprovalMode.STRICT, ActionSafetyPolicy.ApprovalMode.fromWire(null))
        assertEquals(ActionSafetyPolicy.ApprovalMode.STRICT, ActionSafetyPolicy.ApprovalMode.fromWire("unknown"))
        assertEquals(ActionSafetyPolicy.ApprovalMode.BALANCED, ActionSafetyPolicy.ApprovalMode.fromWire("BALANCED"))
        assertEquals(ThinkingEffort.AUTO, ThinkingEffort.fromWire(null))
        assertEquals(ThinkingEffort.AUTO, ThinkingEffort.fromWire("weird"))
        assertEquals(ThinkingEffort.HIGH, ThinkingEffort.fromWire(" high "))
    }

    @Test
    fun `daily routine policy schedules same day future or next day rollover`() {
        val tz = TimeZone.getTimeZone("UTC")
        val morning = Calendar.getInstance(tz).apply {
            set(2026, Calendar.NOVEMBER, 23, 8, 0, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis

        val sameDay = SkillRoutineSchedulePolicy.computeNextDailyTriggerMs(8, 30, morning, tz)
        assertEquals(morning + 30 * 60_000L, sameDay)

        val nextDay = SkillRoutineSchedulePolicy.computeNextDailyTriggerMs(7, 30, morning, tz)
        val expectedNext = Calendar.getInstance(tz).apply {
            set(2026, Calendar.NOVEMBER, 24, 7, 30, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
        assertEquals(expectedNext, nextDay)
    }

    @Test
    fun `daily routine policy rejects invalid hour or minute`() {
        for ((h, m) in listOf(-1 to 0, 24 to 0, 12 to -1, 12 to 60)) {
            val thrown = try {
                SkillRoutineSchedulePolicy.computeNextDailyTriggerMs(h, m, 1000L, TimeZone.getTimeZone("UTC"))
                false
            } catch (_: IllegalArgumentException) {
                true
            }
            assertTrue("expected IllegalArgumentException for $h:$m", thrown)
        }
    }
}
