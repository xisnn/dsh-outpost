package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class R278MinimalConfigAndCardsTest {
    private class CaptureTransport(
        private val postReply: HttpResponse = HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}"""),
        private val getReply: HttpResponse = HttpResponse(200, """{"data":[]}"""),
    ) : HttpTransport {
        lateinit var lastPost: HttpRequest
        lateinit var lastGet: HttpGetRequest
        override fun post(request: HttpRequest): HttpResponse {
            lastPost = request
            return postReply
        }
        override fun get(request: HttpGetRequest): HttpResponse {
            lastGet = request
            return getReply
        }
    }

    private fun simpleRequest() = ModelRequest(
        messages = listOf(AgentMessage.System("Stable system prefix"), AgentMessage.User("hello")),
        tools = listOf(ToolSpec("ping", "Ping tool", mapOf("type" to "object"))),
        sessionId = "sess-cache-1",
    )

    @Test
    fun `thinking policy hides tiers and omits wire params for non-reasoning models`() {
        val cases = listOf(
            Triple(ModelProtocol.OPENAI_RESPONSES, "gpt-4o", HttpResponse(200, """{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}""")),
            Triple(ModelProtocol.OPENAI_COMPAT, "deepseek-chat", HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}""")),
            Triple(ModelProtocol.ANTHROPIC, "claude-3-5-haiku-latest", HttpResponse(200, """{"content":[{"type":"text","text":"ok"}]}""")),
            Triple(ModelProtocol.GEMINI, "gemini-2.0-flash", HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}""")),
        )
        for ((protocol, model, response) in cases) {
            val spec = ThinkingEffortPolicy.inspect(protocol, model)
            assertEquals("expected NONE for $model", ThinkingEffortPolicy.SupportMode.NONE, spec.mode)
            assertTrue("expected empty tiers for $model", spec.tiers.isEmpty())
            val transport = CaptureTransport(postReply = response)
            CloudModelClient(
                ModelConfig(protocol, ModelConfig.defaultBaseUrl(protocol), model, "sk-test", thinkingEffort = ThinkingEffort.HIGH),
                transport,
            ).complete(simpleRequest())
            val body = Json.parseToJsonElement(transport.lastPost.body).jsonObject
            assertFalse("unexpected reasoning_effort on $model", body.containsKey("reasoning_effort"))
            assertFalse("unexpected reasoning on $model", body.containsKey("reasoning"))
            assertFalse("unexpected thinking on $model", body.containsKey("thinking"))
            val gen = body["generationConfig"]?.jsonObject
            assertFalse("unexpected thinkingConfig on $model", gen?.containsKey("thinkingConfig") == true)
        }
    }

    @Test
    fun `thinking policy maps accurate wire params per protocol for reasoning models`() {
        // 1. OpenAI Responses gpt-5 supports OFF -> minimal and HIGH -> high
        val tGpt5 = CaptureTransport(HttpResponse(200, """{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_RESPONSES, "https://api.openai.com/v1", "gpt-5", "k", thinkingEffort = ThinkingEffort.OFF), tGpt5).complete(simpleRequest())
        assertEquals("minimal", Json.parseToJsonElement(tGpt5.lastPost.body).jsonObject["reasoning"]!!.jsonObject["effort"]!!.jsonPrimitive.content)

        // 2. OpenAI o4-mini disallows OFF (omits reasoning when OFF requested)
        val tO4 = CaptureTransport(HttpResponse(200, """{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_RESPONSES, "https://api.openai.com/v1", "o4-mini", "k", thinkingEffort = ThinkingEffort.OFF), tO4).complete(simpleRequest())
        assertFalse(Json.parseToJsonElement(tO4.lastPost.body).jsonObject.containsKey("reasoning"))

        // 3. Gemini 3 uses thinkingLevel; Gemini 2.5 Pro disallows OFF=0
        val tGem3 = CaptureTransport(HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-3-flash", "k", thinkingEffort = ThinkingEffort.HIGH), tGem3).complete(simpleRequest())
        val tc3 = Json.parseToJsonElement(tGem3.lastPost.body).jsonObject["generationConfig"]!!.jsonObject["thinkingConfig"]!!.jsonObject
        assertEquals("HIGH", tc3["thinkingLevel"]!!.jsonPrimitive.content)

        val tGemPro = CaptureTransport(HttpResponse(200, """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-2.5-pro", "k", thinkingEffort = ThinkingEffort.OFF), tGemPro).complete(simpleRequest())
        assertFalse(Json.parseToJsonElement(tGemPro.lastPost.body).jsonObject["generationConfig"]!!.jsonObject.containsKey("thinkingConfig"))

        // 4. DeepSeek reasoner is FIXED_ON and does not emit invalid reasoning_effort
        val tDs = CaptureTransport(HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.deepseek.com/v1", "deepseek-reasoner", "k", thinkingEffort = ThinkingEffort.HIGH), tDs).complete(simpleRequest())
        assertEquals(ThinkingEffortPolicy.SupportMode.FIXED_ON, ThinkingEffortPolicy.inspect(ModelProtocol.OPENAI_COMPAT, "deepseek-reasoner").mode)
        assertFalse(Json.parseToJsonElement(tDs.lastPost.body).jsonObject.containsKey("reasoning_effort"))
    }

    @Test
    fun `changing thinking effort preserves prompt cache system tools and history prefix bytes`() {
        val tLow = CaptureTransport(HttpResponse(200, """{"content":[{"type":"text","text":"ok"}]}"""))
        val tHigh = CaptureTransport(HttpResponse(200, """{"content":[{"type":"text","text":"ok"}]}"""))
        CloudModelClient(ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude-sonnet-4-20250514", "k", thinkingEffort = ThinkingEffort.LOW), tLow).complete(simpleRequest())
        CloudModelClient(ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude-sonnet-4-20250514", "k", thinkingEffort = ThinkingEffort.HIGH), tHigh).complete(simpleRequest())

        val bodyLow = Json.parseToJsonElement(tLow.lastPost.body).jsonObject
        val bodyHigh = Json.parseToJsonElement(tHigh.lastPost.body).jsonObject
        assertEquals(bodyLow["system"].toString(), bodyHigh["system"].toString())
        assertEquals(bodyLow["tools"].toString(), bodyHigh["tools"].toString())
        assertEquals(bodyLow["messages"].toString(), bodyHigh["messages"].toString())
        assertEquals(1024, bodyLow["thinking"]!!.jsonObject["budget_tokens"]!!.jsonPrimitive.int)
        assertEquals(4096, bodyHigh["thinking"]!!.jsonObject["budget_tokens"]!!.jsonPrimitive.int)
    }

    @Test
    fun `model catalog fetcher parses openai anthropic and gemini catalogs and filters non-chat models`() {
        val openAiTransport = CaptureTransport(
            getReply = HttpResponse(
                200,
                """{"data":[{"id":"gpt-5"},{"id":"gpt-4o"},{"id":"text-embedding-3-small"},{"id":"whisper-1"},{"id":"gpt-5"}]}""",
            ),
        )
        val openAi = ModelCatalogFetcher.fetch(ModelProtocol.OPENAI_COMPAT, "https://api.openai.com/v1", "sk-123", transport = openAiTransport)
        assertTrue(openAi.ok)
        assertEquals(listOf("gpt-5", "gpt-4o"), openAi.models.map { it.id })
        assertEquals("https://api.openai.com/v1/models", openAiTransport.lastGet.url)
        assertEquals("Bearer sk-123", openAiTransport.lastGet.headers["Authorization"])

        val anthropicTransport = CaptureTransport(
            getReply = HttpResponse(200, """{"data":[{"id":"claude-sonnet-4-20250514","display_name":"Claude Sonnet 4"}]}"""),
        )
        val anthropic = ModelCatalogFetcher.fetch(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "sk-ant", transport = anthropicTransport)
        assertTrue(anthropic.ok)
        assertEquals("https://api.anthropic.com/v1/models", anthropicTransport.lastGet.url)
        assertEquals("sk-ant", anthropicTransport.lastGet.headers["x-api-key"])
        assertEquals("Claude Sonnet 4", anthropic.models.single().displayName)

        val geminiTransport = CaptureTransport(
            getReply = HttpResponse(
                200,
                """{"models":[{"name":"models/gemini-2.5-flash","displayName":"Gemini 2.5 Flash","supportedGenerationMethods":["generateContent"]},{"name":"models/embedding-001","supportedGenerationMethods":["embedContent"]}]}""",
            ),
        )
        val gemini = ModelCatalogFetcher.fetch(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "AIza-secret", transport = geminiTransport)
        assertTrue(gemini.ok)
        assertEquals(listOf("gemini-2.5-flash"), gemini.models.map { it.id })
        assertFalse(geminiTransport.lastGet.url.contains("AIza-secret"))
        assertEquals("AIza-secret", geminiTransport.lastGet.headers["x-goog-api-key"])
    }

    @Test
    fun `model catalog fetcher rejects forbidden custom auth headers and redacts keys on error`() {
        val rejected = runCatching { ModelCatalogFetcher.parseCustomHeaders("""{"Authorization":"Bearer evil"}""") }
        assertTrue(rejected.isFailure)
        val okHeaders = ModelCatalogFetcher.parseCustomHeaders("""{"X-Title":"Rurea"}""")
        assertEquals(mapOf("X-Title" to "Rurea"), okHeaders)

        val errTransport = CaptureTransport(getReply = HttpResponse(401, "invalid api key sk-top-secret-999"))
        val res = ModelCatalogFetcher.fetch(ModelProtocol.OPENAI_COMPAT, "https://api.openai.com/v1", "sk-top-secret-999", transport = errTransport)
        assertFalse(res.ok)
        assertFalse(res.message.orEmpty().contains("sk-top-secret-999"))
        assertTrue(res.message.orEmpty().contains("[redacted]"))
    }

    @Test
    fun `empty session card builder generates distinct buddy personality greetings from SOUL tones`() {
        val direct = EmptySessionCardBuilder.build(
            isBuddy = true,
            name = "青岚",
            personaEnabled = true,
            personaText = "干脆利落，结论先行，称呼我为阿岚",
            topics = emptyList(),
            memories = emptyList(),
        )
        val lively = EmptySessionCardBuilder.build(
            isBuddy = true,
            name = "晚星",
            personaEnabled = true,
            personaText = "元气搭子，活泼轻松，每天互相加油",
            topics = emptyList(),
            memories = emptyList(),
        )
        assertEquals(EmptySessionCardBuilder.PersonaTone.DIRECT, direct.personaTone)
        assertEquals(EmptySessionCardBuilder.PersonaTone.LIVELY, lively.personaTone)
        assertNotEquals(direct.greetings["morning"], lively.greetings["morning"])
        assertTrue(direct.greetings["morning"]!!.contains("阿岚"))
        assertTrue(direct.greetings["morning"]!!.contains("青岚"))
        assertTrue(lively.greetings["morning"]!!.contains("晚星"))
    }

    @Test
    fun `empty session card builder grounds 2 to 3 cards in scoped memory and filters secrets`() {
        val secretToken = "sk-live-secret-token-42"
        val payload = EmptySessionCardBuilder.build(
            isBuddy = true,
            name = "青岚",
            personaEnabled = true,
            personaText = "温润随行",
            topics = listOf(
                EmptySessionCardBuilder.TopicInput(
                    title = "项目与决定",
                    body = "- 集合地点：南门咖啡馆周六上午九点\n- 密码记录：不要泄露 $secretToken",
                ),
                EmptySessionCardBuilder.TopicInput(
                    title = "习惯与偏好",
                    body = "- 饮品：少冰燕麦拿铁",
                ),
            ),
            memories = listOf(
                EmptySessionCardBuilder.MemoryInput(key = "发布计划", value = "下周三完成双真机验收", kind = "project", pinned = true),
            ),
            safe = { secretToken !in it },
        )
        assertTrue(payload.hasMemory)
        assertTrue("expected 2..3 cards, got ${payload.cards.size}", payload.cards.size in 2..3)
        assertTrue(payload.collapsedTitle.isNotBlank())
        assertTrue(payload.collapsedPreview.isNotBlank())
        val serialized = payload.toJsonObject().toString()
        assertFalse("secret leaked into welcome cards", secretToken in serialized)
        assertTrue("expected grounded project memory", "双真机验收" in serialized || "南门咖啡馆" in serialized)
    }

    @Test
    fun `empty session card builder returns hasMemory false when no safe memories exist`() {
        val payload = EmptySessionCardBuilder.build(
            isBuddy = false,
            name = "Rurea",
            personaEnabled = false,
            personaText = "",
            topics = emptyList(),
            memories = emptyList(),
        )
        assertFalse(payload.hasMemory)
        assertTrue(payload.cards.isEmpty())
        assertTrue(payload.greetings["morning"]!!.contains("Rurea"))
    }
}
