package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhaseR8AttachmentsTest {
    @Rule
    @JvmField
    val temporary = TemporaryFolder()

    private class CapturingTransport(private val response: HttpResponse) : HttpTransport {
        lateinit var request: HttpRequest

        override fun post(request: HttpRequest): HttpResponse {
            this.request = request
            return response
        }
    }

    private fun bodyOf(transport: CapturingTransport): JsonObject =
        Json.parseToJsonElement(transport.request.body).jsonObject

    private val okOpenAiSse = HttpResponse(
        200,
        "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]",
    )

    private val sampleImg = ModelImagePart("image/jpeg", "AQIDBA==")
    private val samplePng = ModelImagePart("image/png", "iVBORw0KGgo=")

    @Test
    fun `openai compat keeps string content when no images attached`() {
        val transport = CapturingTransport(okOpenAiSse)
        val cfg = ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "deepseek-chat", "k-1")
        val reply = CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("hello")), emptyList()),
        )
        assertTrue(reply is ModelReply.Text)
        val userMsg = bodyOf(transport)["messages"]!!.jsonArray[0].jsonObject
        assertTrue(userMsg["content"] is JsonPrimitive)
        assertEquals("hello", userMsg["content"]!!.jsonPrimitive.content)
    }

    @Test
    fun `openai compat emits text and image_url blocks when images attached`() {
        val transport = CapturingTransport(okOpenAiSse)
        val cfg = ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "gpt-4o", "k-2")
        val reply = CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("describe", listOf(sampleImg))), emptyList()),
        )
        assertTrue(reply is ModelReply.Text)
        val content = bodyOf(transport)["messages"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals(2, content.size)
        assertEquals("text", content[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("describe", content[0].jsonObject["text"]!!.jsonPrimitive.content)
        assertEquals("image_url", content[1].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals(
            "data:image/jpeg;base64,AQIDBA==",
            content[1].jsonObject["image_url"]!!.jsonObject["url"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun `openai responses emits input_text and input_image items`() {
        val transport = CapturingTransport(
            HttpResponse(
                200,
                "{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}]}",
            ),
        )
        val cfg = ModelConfig(ModelProtocol.OPENAI_RESPONSES, "https://api.openai.com/v1", "gpt-4.1", "k-3")
        val reply = CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("inspect", listOf(sampleImg))), emptyList()),
        )
        assertTrue(reply is ModelReply.Text)
        val content = bodyOf(transport)["input"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals("input_text", content[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("input_image", content[1].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("data:image/jpeg;base64,AQIDBA==", content[1].jsonObject["image_url"]!!.jsonPrimitive.content)
    }

    @Test
    fun `anthropic emits base64 image block followed by text block`() {
        val transport = CapturingTransport(
            HttpResponse(
                200,
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}",
            ),
        )
        val cfg = ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude-3-7-sonnet", "k-4")
        val reply = CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("analyze", listOf(samplePng))), emptyList()),
        )
        assertTrue(reply is ModelReply.Text)
        val content = bodyOf(transport)["messages"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals("image", content[0].jsonObject["type"]!!.jsonPrimitive.content)
        val src = content[0].jsonObject["source"]!!.jsonObject
        assertEquals("base64", src["type"]!!.jsonPrimitive.content)
        assertEquals("image/png", src["media_type"]!!.jsonPrimitive.content)
        assertEquals("iVBORw0KGgo=", src["data"]!!.jsonPrimitive.content)
        assertEquals("text", content[1].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("analyze", content[1].jsonObject["text"]!!.jsonPrimitive.content)
    }

    @Test
    fun `gemini emits inlineData part followed by text part`() {
        val transport = CapturingTransport(
            HttpResponse(
                200,
                "{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]},\"finishReason\":\"STOP\"}]}",
            ),
        )
        val cfg = ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-2.5-flash", "k-5")
        val reply = CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("ocr this", listOf(sampleImg))), emptyList()),
        )
        assertTrue(reply is ModelReply.Text)
        val parts = bodyOf(transport)["contents"]!!.jsonArray[0].jsonObject["parts"]!!.jsonArray
        val inline = parts[0].jsonObject["inlineData"]!!.jsonObject
        assertEquals("image/jpeg", inline["mimeType"]!!.jsonPrimitive.content)
        assertEquals("AQIDBA==", inline["data"]!!.jsonPrimitive.content)
        assertEquals("ocr this", parts[1].jsonObject["text"]!!.jsonPrimitive.content)
    }

    @Test
    fun `multiple images preserve order across protocols`() {
        val transport = CapturingTransport(okOpenAiSse)
        val cfg = ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "gpt-4o", "k-6")
        CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("", listOf(sampleImg, samplePng))), emptyList()),
        )
        val content: JsonArray = bodyOf(transport)["messages"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals(2, content.size)
        assertEquals("data:image/jpeg;base64,AQIDBA==", content[0].jsonObject["image_url"]!!.jsonObject["url"]!!.jsonPrimitive.content)
        assertEquals("data:image/png;base64,iVBORw0KGgo=", content[1].jsonObject["image_url"]!!.jsonObject["url"]!!.jsonPrimitive.content)
    }

    @Test
    fun `agent loop forwards RunSpec goalImages onto initial user message`() {
        var capturedRequest: ModelRequest? = null
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                capturedRequest = request
                return ModelReply.Text("saw image")
            }
        }
        val workspace = Workspace(temporary.newFolder("ws").toPath())
        val executor = ActionExecutor(ToolRegistry(listOf(WorkspaceListTool(workspace))), ApprovalGate { ApprovalDecision.REJECT })
        val result = AgentLoop(model, executor, MemoryRunStore()).run(
            RunSpec(
                id = "r8-loop",
                goal = "what is in this photo",
                goalImages = listOf(sampleImg),
            ),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)
        val user = capturedRequest!!.messages.filterIsInstance<AgentMessage.User>().last()
        assertEquals("what is in this photo", user.text)
        assertEquals(listOf(sampleImg), user.images)
    }

    @Test
    fun `token estimator adds 765 tokens per attached image`() {
        val plain = TokenEstimator.estimateMessageTokens(AgentMessage.User("hi"))
        val withTwo = TokenEstimator.estimateMessageTokens(AgentMessage.User("hi", listOf(sampleImg, samplePng)))
        assertEquals(plain + 2 * 765, withTwo)
    }

    @Test
    fun `context compactor prunes older user images above soft limit while preserving latest user images`() {
        val msgs = listOf(
            AgentMessage.System("sys"),
            AgentMessage.User("turn 1", listOf(sampleImg, samplePng)),
            AgentMessage.Assistant("reply 1"),
            AgentMessage.User("turn 2", listOf(sampleImg)),
        )
        // Budget with contextWindowTokens=5200, reserveOutputTokens=4096 -> usable=2048, softLimit=1331.
        // Initial tokens ~= 6 + 1530 + 6 + 765 > 1331, so older turn 1 images must be pruned.
        val budget = ContextBudget(contextWindowTokens = 5_200, reserveOutputTokens = 4_096, pruneThresholdRatio = 0.65)
        val (compacted, report) = ContextCompactor.compactForRequest(msgs, budget)
        assertTrue(report.applied)
        assertEquals("image_prune", report.stage)
        val firstUser = compacted[1] as AgentMessage.User
        val latestUser = compacted[3] as AgentMessage.User
        assertTrue(firstUser.images.isEmpty())
        assertTrue(firstUser.text.contains("omitted"))
        assertEquals(listOf(sampleImg), latestUser.images)
    }

    @Test
    fun `provider vision HTTP 400 failure redacts api key`() {
        val secretKey = "sk-vision-secret-999"
        val transport = CapturingTransport(
            HttpResponse(400, "{\"error\":{\"message\":\"image_url is not supported with key $secretKey\"}}"),
        )
        val cfg = ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "deepseek-chat", secretKey)
        val reply = CloudModelClient(cfg, transport).complete(
            ModelRequest(listOf(AgentMessage.User("look", listOf(sampleImg))), emptyList()),
        )
        assertTrue(reply is ModelReply.Failure)
        val failure = reply as ModelReply.Failure
        assertEquals("http-400", failure.code)
        assertFalse(failure.message.contains(secretKey))
        assertTrue(failure.message.contains("image_url"))
    }

    @Test
    fun `openai compat keeps parallel tool results adjacent before synthetic image user message`() {
        val transport = CapturingTransport(okOpenAiSse)
        val cfg = ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "gpt-4o", "k-7")
        val msgs = listOf(
            AgentMessage.System("sys"),
            AgentMessage.User("check"),
            AgentMessage.Assistant(
                null,
                listOf(
                    ToolCall("c1", "workspace_read", mapOf("path" to "uploads/a.jpg")),
                    ToolCall("c2", "workspace_list", emptyMap()),
                ),
            ),
            AgentMessage.Tool("c1", "workspace_read", "loaded image", listOf(sampleImg)),
            AgentMessage.Tool("c2", "workspace_list", "uploads/a.jpg"),
        )
        val reply = CloudModelClient(cfg, transport).complete(ModelRequest(msgs, emptyList()))
        assertTrue(reply is ModelReply.Text)
        val wire = bodyOf(transport)["messages"]!!.jsonArray
        assertEquals(6, wire.size)
        val firstTool = wire[3].jsonObject
        val secondTool = wire[4].jsonObject
        val syntheticUser = wire[5].jsonObject
        assertEquals("tool", firstTool["role"]!!.jsonPrimitive.content)
        assertEquals("c1", firstTool["tool_call_id"]!!.jsonPrimitive.content)
        assertTrue(firstTool["content"] is JsonPrimitive)
        assertEquals("tool", secondTool["role"]!!.jsonPrimitive.content)
        assertEquals("c2", secondTool["tool_call_id"]!!.jsonPrimitive.content)
        assertEquals("user", syntheticUser["role"]!!.jsonPrimitive.content)
        val userContent = syntheticUser["content"]!!.jsonArray
        assertEquals("text", userContent[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertTrue(userContent[0].jsonObject["text"]!!.jsonPrimitive.content.contains("workspace_read"))
        assertEquals("image_url", userContent[1].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals(
            "data:image/jpeg;base64,AQIDBA==",
            userContent[1].jsonObject["image_url"]!!.jsonObject["url"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun `openai responses emits function_call_output before synthetic input_image user message`() {
        val transport = CapturingTransport(
            HttpResponse(
                200,
                "{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}]}",
            ),
        )
        val cfg = ModelConfig(ModelProtocol.OPENAI_RESPONSES, "https://api.openai.com/v1", "gpt-4.1", "k-8")
        val msgs = listOf(
            AgentMessage.User("check screen"),
            AgentMessage.Assistant(null, listOf(ToolCall("c1", "phone_screenshot", emptyMap()))),
            AgentMessage.Tool("c1", "phone_screenshot", "captured screen", listOf(sampleImg)),
        )
        val reply = CloudModelClient(cfg, transport).complete(ModelRequest(msgs, emptyList()))
        assertTrue(reply is ModelReply.Text)
        val input = bodyOf(transport)["input"]!!.jsonArray
        assertEquals(4, input.size)
        assertEquals("function_call_output", input[2].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("captured screen", input[2].jsonObject["output"]!!.jsonPrimitive.content)
        val syntheticUser = input[3].jsonObject
        assertEquals("user", syntheticUser["role"]!!.jsonPrimitive.content)
        val content = syntheticUser["content"]!!.jsonArray
        assertEquals("input_text", content[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("input_image", content[1].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("data:image/jpeg;base64,AQIDBA==", content[1].jsonObject["image_url"]!!.jsonPrimitive.content)
    }

    @Test
    fun `anthropic encodes tool images inside tool_result content array`() {
        val transport = CapturingTransport(
            HttpResponse(
                200,
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}",
            ),
        )
        val cfg = ModelConfig(ModelProtocol.ANTHROPIC, "https://api.anthropic.com", "claude-3-7-sonnet", "k-9")
        val msgs = listOf(
            AgentMessage.User("inspect"),
            AgentMessage.Assistant(
                null,
                listOf(
                    ToolCall("c1", "workspace_read", mapOf("path" to "uploads/diagram.png")),
                    ToolCall("c2", "workspace_list", emptyMap()),
                ),
            ),
            AgentMessage.Tool("c1", "workspace_read", "loaded png", listOf(samplePng)),
            AgentMessage.Tool("c2", "workspace_list", "uploads/diagram.png"),
        )
        val reply = CloudModelClient(cfg, transport).complete(ModelRequest(msgs, emptyList()))
        assertTrue(reply is ModelReply.Text)
        val toolTurnContent = bodyOf(transport)["messages"]!!.jsonArray[2].jsonObject["content"]!!.jsonArray
        val firstResult = toolTurnContent[0].jsonObject
        val secondResult = toolTurnContent[1].jsonObject
        val firstBlocks = firstResult["content"]!!.jsonArray
        assertEquals("text", firstBlocks[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("loaded png", firstBlocks[0].jsonObject["text"]!!.jsonPrimitive.content)
        assertEquals("image", firstBlocks[1].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("iVBORw0KGgo=", firstBlocks[1].jsonObject["source"]!!.jsonObject["data"]!!.jsonPrimitive.content)
        assertTrue(secondResult["content"] is JsonPrimitive)
        assertEquals("uploads/diagram.png", secondResult["content"]!!.jsonPrimitive.content)
    }

    @Test
    fun `gemini appends inlineData alongside functionResponse in user parts`() {
        val transport = CapturingTransport(
            HttpResponse(
                200,
                "{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]},\"finishReason\":\"STOP\"}]}",
            ),
        )
        val cfg = ModelConfig(ModelProtocol.GEMINI, "https://generativelanguage.googleapis.com", "gemini-2.5-flash", "k-10")
        val msgs = listOf(
            AgentMessage.User("check"),
            AgentMessage.Assistant(null, listOf(ToolCall("c1", "phone_screenshot", emptyMap()))),
            AgentMessage.Tool("c1", "phone_screenshot", "captured", listOf(sampleImg)),
        )
        val reply = CloudModelClient(cfg, transport).complete(ModelRequest(msgs, emptyList()))
        assertTrue(reply is ModelReply.Text)
        val parts = bodyOf(transport)["contents"]!!.jsonArray[2].jsonObject["parts"]!!.jsonArray
        assertEquals("phone_screenshot", parts[0].jsonObject["functionResponse"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        val inline = parts[1].jsonObject["inlineData"]!!.jsonObject
        assertEquals("image/jpeg", inline["mimeType"]!!.jsonPrimitive.content)
        assertEquals("AQIDBA==", inline["data"]!!.jsonPrimitive.content)
    }

    @Test
    fun `agent loop forwards tool output images into next model request`() {
        val workspace = Workspace(temporary.newFolder("ws-img").toPath())
        val imageTool = object : AgentTool {
            override val risk = ToolRisk.READ
            override val spec = ToolSpec("phone_screenshot", "capture", emptyMap())
            override fun execute(call: ToolCall): ToolOutput =
                ToolOutput(ToolStatus.OK, "captured", listOf(sampleImg, samplePng))
        }
        var step = 0
        var seenToolImages: List<ModelImagePart> = emptyList()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                return if (step++ == 0) {
                    ModelReply.Calls(listOf(ToolCall("t1", "phone_screenshot", emptyMap())))
                } else {
                    seenToolImages = request.messages.filterIsInstance<AgentMessage.Tool>().single().images
                    ModelReply.Text("i see two images")
                }
            }
        }
        val executor = ActionExecutor(
            ToolRegistry(listOf(WorkspaceListTool(workspace), imageTool)),
            ApprovalGate { ApprovalDecision.REJECT },
        )
        val result = AgentLoop(model, executor, MemoryRunStore()).run(
            RunSpec(id = "r8-tool-img", goal = "inspect screen"),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(listOf(sampleImg, samplePng), seenToolImages)
        assertEquals(listOf(sampleImg, samplePng), result.toolResults.single().images)
    }

    @Test
    fun `agent loop degrades gracefully on text-only model vision rejection`() {
        val workspace = Workspace(temporary.newFolder("ws-fallback").toPath())
        val richRead = WorkspaceReadTool(workspace) { _, rel, _ ->
            ToolOutput(ToolStatus.OK, "Loaded image $rel", listOf(sampleImg))
        }
        workspace.resolve("uploads").toFile().mkdirs()
        workspace.resolve("uploads/pic.jpg").toFile().writeBytes(byteArrayOf(1, 2, 3))

        var callIndex = 0
        var strippedNoticeSeen = false
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                return when (callIndex++) {
                    0 -> ModelReply.Calls(listOf(ToolCall("r1", "workspace_read", mapOf("path" to "uploads/pic.jpg"))))
                    1 -> {
                        val hasImg = request.messages.filterIsInstance<AgentMessage.Tool>().any { it.images.isNotEmpty() }
                        assertTrue(hasImg)
                        ModelReply.Failure("http-400", "invalid_request_error: image_url is not supported by this model")
                    }
                    else -> {
                        val toolMsg = request.messages.filterIsInstance<AgentMessage.Tool>().last()
                        assertTrue(request.messages.filterIsInstance<AgentMessage.User>().all { it.images.isEmpty() })
                        assertTrue(toolMsg.images.isEmpty())
                        strippedNoticeSeen = toolMsg.content.contains("Harness Notice")
                        ModelReply.Text("当前模型不支持视觉识别，请切换视觉模型。")
                    }
                }
            }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(richRead)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        val result = AgentLoop(model, executor, MemoryRunStore()).run(
            RunSpec(id = "r8-vision-fallback", goal = "read uploads/pic.jpg", modelName = "deepseek-chat"),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertTrue(strippedNoticeSeen)
        assertEquals("当前模型不支持视觉识别，请切换视觉模型。", result.finalText)
    }

    @Test
    fun `context compactor accounts for tool image tokens and keeps every image until a batch is due`() {
        val toolOne = AgentMessage.Tool("c1", "workspace_read", "one", listOf(sampleImg))
        val plainTool = AgentMessage.Tool("c1", "workspace_read", "one", emptyList())
        assertEquals(
            TokenEstimator.estimateMessageTokens(plainTool) + 765,
            TokenEstimator.estimateMessageTokens(toolOne),
        )

        val msgs = listOf(
            AgentMessage.System("sys"),
            AgentMessage.User("inspect 3 items"),
            AgentMessage.Assistant(null, listOf(ToolCall("c1", "workspace_read"))),
            toolOne,
            AgentMessage.Assistant(null, listOf(ToolCall("c2", "workspace_read"))),
            AgentMessage.Tool("c2", "workspace_read", "two", listOf(samplePng)),
            AgentMessage.Assistant(null, listOf(ToolCall("c3", "phone_screenshot"))),
            AgentMessage.Tool("c3", "phone_screenshot", "three", listOf(sampleImg)),
        )
        // R27.12：3 张图远未到批上限，且远低于软预算 —— 严禁回改任何已发出的 Tool 消息。
        val (compacted, report) = ContextCompactor.compactForRequest(msgs, ContextBudget(contextWindowTokens = 128_000))
        assertFalse(report.applied)
        assertEquals(msgs, compacted)

        // 旧图累计达到批上限（IMAGE_PRUNE_BATCH_TRIGGER）时一次性整批清理：
        // 旧图换成占位符，最近 2 张与本步未见图保持原样；预算充裕故 Stage 0.5 不会接手。
        val batch = buildList {
            add(AgentMessage.System("sys"))
            add(AgentMessage.User("inspect many items"))
            for (id in 1..10) {
                add(AgentMessage.Assistant(null, listOf(ToolCall("c$id", "phone_screenshot"))))
                add(AgentMessage.Tool("c$id", "phone_screenshot", "shot $id", listOf(sampleImg)))
            }
        }
        val (pruned, prunedReport) = ContextCompactor.compactForRequest(batch, ContextBudget(contextWindowTokens = 128_000))
        assertTrue(prunedReport.applied)
        assertEquals("tool_image_age", prunedReport.stage)
        val prunedTools = pruned.filterIsInstance<AgentMessage.Tool>()
        assertEquals(10, prunedTools.size)
        // 清理只动最旧的 8 条；最近 2 张原样保留，调用 id 与工具名成对不变。
        assertEquals((1..8).map { "c$it" }, prunedTools.take(8).map { it.callId })
        assertTrue(prunedTools.take(8).all { it.images.isEmpty() && it.content.contains("omitted after inspection") })
        assertEquals(listOf(sampleImg), prunedTools[8].images)
        assertEquals(listOf(sampleImg), prunedTools[9].images)
        assertEquals("shot 9", prunedTools[8].content)
        assertEquals("shot 10", prunedTools[9].content)
    }

    @Test
    fun `workspace read delegates pages to richReader and rejects unhandled binary files`() {
        val workspace = Workspace(temporary.newFolder("ws-read").toPath())
        val pdfFile = workspace.resolve("uploads/doc.pdf").toFile().apply { parentFile.mkdirs() }
        pdfFile.writeBytes("%PDF-1.7\n...".toByteArray())
        val binFile = workspace.resolve("uploads/raw.bin").toFile()
        binFile.writeBytes(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x00, 0x01))

        var capturedPages: String? = null
        val tool = WorkspaceReadTool(workspace) { _, rel, pagesSpec ->
            if (rel.endsWith(".pdf")) {
                capturedPages = pagesSpec
                ToolOutput(ToolStatus.OK, "pdf pages=$pagesSpec", listOf(sampleImg))
            } else {
                null
            }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        val pdfRes = executor.execute("r1", ToolCall("c1", "workspace_read", mapOf("path" to "uploads/doc.pdf", "pages" to "2-4")))
        assertEquals(ToolStatus.OK, pdfRes.status)
        assertEquals("2-4", capturedPages)
        assertEquals(listOf(sampleImg), pdfRes.images)

        val binRes = executor.execute("r1", ToolCall("c2", "workspace_read", mapOf("path" to "uploads/raw.bin")))
        assertEquals(ToolStatus.ERROR, binRes.status)
        assertTrue(binRes.content.contains("BINARY_FILE_UNSUPPORTED"))
    }

    @Test
    fun `openai compat scales max_tokens for thinking effort and reports truncated empty reply`() {
        val tHigh = CapturingTransport(okOpenAiSse)
        CloudModelClient(
            ModelConfig(
                protocol = ModelProtocol.OPENAI_COMPAT,
                baseUrl = "https://api.example/v1",
                model = "deepseek-v4.1-flash",
                apiKey = "k-11",
                maxOutputTokens = 4096,
                thinkingEffort = ThinkingEffort.HIGH,
            ),
            tHigh,
        ).complete(ModelRequest(listOf(AgentMessage.User("think hard")), emptyList()))
        assertEquals(8192, bodyOf(tHigh)["max_tokens"]!!.jsonPrimitive.content.toInt())

        val tProbe = CapturingTransport(okOpenAiSse)
        CloudModelClient(
            ModelConfig(
                protocol = ModelProtocol.OPENAI_COMPAT,
                baseUrl = "https://api.example/v1",
                model = "deepseek-v4.1-flash",
                apiKey = "k-11",
                maxOutputTokens = 32,
                thinkingEffort = ThinkingEffort.HIGH,
            ),
            tProbe,
        ).complete(ModelRequest(listOf(AgentMessage.User("ping")), emptyList()))
        assertEquals(32, bodyOf(tProbe)["max_tokens"]!!.jsonPrimitive.content.toInt())

        val truncatedReply = CloudModelClient(
            ModelConfig(ModelProtocol.OPENAI_COMPAT, "https://api.example/v1", "deepseek-chat", "k-11"),
            CapturingTransport(
                HttpResponse(
                    200,
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hmm\"},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]",
                ),
            ),
        ).complete(ModelRequest(listOf(AgentMessage.User("summarize")), emptyList()))
        assertTrue(truncatedReply is ModelReply.Failure)
        val failure = truncatedReply as ModelReply.Failure
        assertEquals("empty-reply", failure.code)
        assertTrue(failure.message.contains("max_tokens"))
    }

    @Test
    fun `agent loop retries empty-reply and recovers via one-shot steering nudge`() {
        assertTrue(ToolRecoveryPolicy.isRetryableModelFailure("empty-reply", "model returned no text or tool calls"))
        val workspace = Workspace(temporary.newFolder("ws-nudge").toPath())
        val replies = ArrayDeque(
            listOf(
                ModelReply.Failure("empty-reply", "model emitted reasoning only without visible text or tool calls"),
                ModelReply.Failure("empty-reply", "model emitted reasoning only without visible text or tool calls"),
                ModelReply.Text("整理完毕：以下是直接结论。"),
            ),
        )
        val requests = mutableListOf<ModelRequest>()
        val retryCodes = mutableListOf<String>()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                requests += request
                return replies.removeFirst()
            }
        }
        val result = AgentLoop(
            model = model,
            executor = ActionExecutor(ToolRegistry(listOf(WorkspaceListTool(workspace))), ApprovalGate { ApprovalDecision.REJECT }),
            store = MemoryRunStore(),
            observer = object : RunObserver {
                override fun onModelRetry(attempt: Int, code: String) {
                    retryCodes += code
                }
            },
            retryConfig = RetryConfig(maxReadToolRetries = 1, maxModelRetries = 1, baseDelayMs = 1L),
        ).run(RunSpec(id = "r8-empty-nudge", goal = "总结结果"))

        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals("整理完毕：以下是直接结论。", result.finalText)
        assertEquals(listOf("empty-reply", "empty-reply-nudge"), retryCodes)
        assertEquals(3, requests.size)
        val lastUser = requests.last().messages.filterIsInstance<AgentMessage.User>().last()
        assertTrue(lastUser.text.contains("Harness Notice"))
    }

    @Test
    fun `agent loop synthesizes final answer without tools when step limit reached and synthesizeOnStepLimit enabled`() {
        val workspace = Workspace(temporary.newFolder("ws-synth").toPath())
        workspace.resolve("a.txt").toFile().writeText("alpha")
        workspace.resolve("b.txt").toFile().writeText("beta")

        var callIdx = 0
        val requests = mutableListOf<ModelRequest>()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                requests += request
                return when (callIdx++) {
                    0 -> ModelReply.Calls(listOf(ToolCall("c1", "workspace_read", mapOf("path" to "a.txt"))))
                    1 -> ModelReply.Calls(listOf(ToolCall("c2", "workspace_read", mapOf("path" to "b.txt"))))
                    else -> {
                        assertTrue(request.tools.isEmpty())
                        ModelReply.Text("已读取 a.txt（alpha）与 b.txt（beta），如需继续可扩展分析。")
                    }
                }
            }
        }
        val executor = ActionExecutor(
            ToolRegistry(listOf(WorkspaceReadTool(workspace))),
            ApprovalGate { ApprovalDecision.ALLOW_ONCE },
        )
        val result = AgentLoop(model, executor, MemoryRunStore()).run(
            RunSpec(
                id = "r8-step-synth",
                goal = "读取文件并汇报",
                maxSteps = 2,
                synthesizeOnStepLimit = true,
            ),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals("已读取 a.txt（alpha）与 b.txt（beta），如需继续可扩展分析。", result.finalText)
        assertEquals(3, requests.size)
        assertTrue(requests.last().tools.isEmpty())
        assertTrue(requests.last().messages.filterIsInstance<AgentMessage.User>().last().text.contains("step budget"))
    }

    @Test
    fun `agent loop warns on second identical workspace_read and blocks third redundant repeat`() {
        val workspace = Workspace(temporary.newFolder("ws-read-guard").toPath())
        workspace.resolve("uploads").toFile().mkdirs()
        workspace.resolve("uploads/pic.jpg").toFile().writeBytes(byteArrayOf(1, 2, 3))

        var readExecutions = 0
        val richRead = WorkspaceReadTool(workspace) { _, rel, _ ->
            readExecutions += 1
            ToolOutput(ToolStatus.OK, "Loaded image $rel", listOf(sampleImg))
        }
        val replies = ArrayDeque(
            listOf(
                ModelReply.Calls(listOf(ToolCall("c1", "workspace_read", mapOf("path" to "uploads/pic.jpg")))),
                ModelReply.Calls(listOf(ToolCall("c2", "workspace_read", mapOf("path" to "uploads/pic.jpg")))),
                ModelReply.Calls(listOf(ToolCall("c3", "workspace_read", mapOf("path" to "uploads/pic.jpg")))),
                ModelReply.Calls(listOf(ToolCall("c4", "workspace_write", mapOf("path" to "note.txt", "content" to "ok")))),
                ModelReply.Calls(listOf(ToolCall("c5", "workspace_read", mapOf("path" to "uploads/pic.jpg")))),
                ModelReply.Text("当前模型未看到图像内容，已记录提示。"),
            ),
        )
        val capturedRequests = mutableListOf<ModelRequest>()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                capturedRequests += request
                return replies.removeFirst()
            }
        }
        val executor = ActionExecutor(
            ToolRegistry(listOf(richRead, WorkspaceWriteTool(workspace))),
            ApprovalGate { ApprovalDecision.ALLOW_ONCE },
        )
        val result = AgentLoop(model, executor, MemoryRunStore()).run(
            RunSpec(id = "r8-read-guard", goal = "inspect pic", maxSteps = 8),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)
        assertEquals(3, readExecutions) // c1, c2, and post-write c5; c3 was blocked without invoking tool
        val secondReadMsg = capturedRequests[2].messages.filterIsInstance<AgentMessage.Tool>().last()
        assertTrue(secondReadMsg.content.contains("already active in your context window"))
        assertEquals(listOf(sampleImg), secondReadMsg.images)
        val thirdBlockedMsg = result.toolResults[2]
        assertEquals(ToolStatus.ERROR, thirdBlockedMsg.status)
        assertTrue(thirdBlockedMsg.content.contains("LOOP_GUARD"))
    }

    @Test
    fun `parallel multi-file and image batch in single step preserves all unseen tool results and images`() {
        val workspace = Workspace(temporary.newFolder("ws-parallel-batch").toPath())
        workspace.resolve("uploads").toFile().mkdirs()
        workspace.resolve("agent-bridge").toFile().mkdirs()
        workspace.resolve("uploads/1000053387.jpg").toFile().writeBytes(byteArrayOf(1, 2, 3))
        workspace.resolve("agent-bridge/phone-eye.sh").toFile().writeText("#!/bin/sh\necho phone-eye-ok")
        workspace.resolve("agent-bridge/README.md").toFile().writeText("# Agent Bridge")
        workspace.resolve("agent-bridge/bridge.sh").toFile().writeText("#!/bin/sh\necho bridge-ok")
        workspace.resolve("notes1.md").toFile().writeText("note one")
        workspace.resolve("notes2.md").toFile().writeText("note two")

        val richRead = WorkspaceReadTool(workspace) { _, rel, _ ->
            if (rel.endsWith(".jpg")) {
                ToolOutput(ToolStatus.OK, "Loaded workspace image '$rel'", listOf(sampleImg))
            } else {
                null
            }
        }
        val batchCalls = listOf(
            ToolCall("c1", "workspace_read", mapOf("path" to "uploads/1000053387.jpg")),
            ToolCall("c2", "workspace_read", mapOf("path" to "agent-bridge/phone-eye.sh")),
            ToolCall("c3", "workspace_read", mapOf("path" to "agent-bridge/README.md")),
            ToolCall("c4", "workspace_read", mapOf("path" to "agent-bridge/bridge.sh")),
            ToolCall("c5", "workspace_read", mapOf("path" to "notes1.md")),
            ToolCall("c6", "workspace_read", mapOf("path" to "notes2.md")),
        )
        val capturedRequests = mutableListOf<ModelRequest>()
        var step = 0
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                capturedRequests += request
                return if (step++ == 0) {
                    ModelReply.Calls(batchCalls)
                } else {
                    ModelReply.Text("全部 6 个文件与图片都已完整读取。")
                }
            }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(richRead)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        val result = AgentLoop(
            model = model,
            executor = executor,
            store = MemoryRunStore(),
            contextBudget = ContextBudget(keepRecentToolResults = 4),
        ).run(RunSpec(id = "r8-parallel-batch", goal = "read all 6 workspace items", maxSteps = 4))

        assertEquals(RunPhase.COMPLETED, result.phase)
        val deliveredTools = capturedRequests[1].messages.filterIsInstance<AgentMessage.Tool>()
        assertEquals(6, deliveredTools.size)
        assertTrue(deliveredTools.none { it.content.contains("omitted to fit the context window") })
        assertTrue(deliveredTools[0].content.contains("1000053387.jpg"))
        assertEquals(listOf(sampleImg), deliveredTools[0].images)
        assertTrue(deliveredTools[1].content.contains("phone-eye-ok"))
        assertTrue(deliveredTools[5].content.contains("note two"))
    }

    @Test
    fun `re-reading workspace image after earlier tool image aged out re-attaches image without loop warning`() {
        val workspace = Workspace(temporary.newFolder("ws-reread-aged").toPath())
        workspace.resolve("uploads").toFile().mkdirs()
        workspace.resolve("uploads/a.jpg").toFile().writeBytes(byteArrayOf(1))
        workspace.resolve("uploads/b.jpg").toFile().writeBytes(byteArrayOf(2))
        workspace.resolve("uploads/c.jpg").toFile().writeBytes(byteArrayOf(3))

        val richRead = WorkspaceReadTool(workspace) { _, rel, _ ->
            val img = if (rel.endsWith("b.jpg")) samplePng else sampleImg
            ToolOutput(ToolStatus.OK, "Loaded workspace image '$rel'", listOf(img))
        }
        val replies = ArrayDeque(
            listOf(
                ModelReply.Calls(listOf(ToolCall("c1", "workspace_read", mapOf("path" to "uploads/a.jpg")))),
                ModelReply.Calls(listOf(ToolCall("c2", "workspace_read", mapOf("path" to "uploads/b.jpg")))),
                ModelReply.Calls(listOf(ToolCall("c3", "workspace_read", mapOf("path" to "uploads/c.jpg")))),
                ModelReply.Calls(listOf(ToolCall("c4", "workspace_read", mapOf("path" to "uploads/a.jpg")))),
                ModelReply.Text("重新读取 a.jpg 后已看到图片。"),
            ),
        )
        val capturedRequests = mutableListOf<ModelRequest>()
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                capturedRequests += request
                return replies.removeFirst()
            }
        }
        val executor = ActionExecutor(ToolRegistry(listOf(richRead)), ApprovalGate { ApprovalDecision.ALLOW_ONCE })
        // R27.12：批定锚后，3 张图在充裕预算下不再触发回改；这里用软预算压力触发整批清理，
        // 继续覆盖「旧图已清理 → 重读同一路径」这条循环守卫分支。
        val pressured = ContextBudget(
            contextWindowTokens = 9_000,
            reserveOutputTokens = 1_000,
            pruneThresholdRatio = 0.25,
        )
        val result = AgentLoop(model, executor, MemoryRunStore(), contextBudget = pressured).run(
            RunSpec(id = "r8-reread-aged", goal = "inspect images across steps", maxSteps = 6),
        )
        assertEquals(RunPhase.COMPLETED, result.phase)
        // Before step 4 call (capturedRequests[3]), c1(a.jpg) image was dropped by the budget-triggered batch cleanup.
        val agedAInReq4 = capturedRequests[3].messages.filterIsInstance<AgentMessage.Tool>().first { it.callId == "c1" }
        assertTrue(agedAInReq4.images.isEmpty())
        assertTrue(agedAInReq4.content.contains("omitted after inspection"))
        // After re-reading a.jpg in step 4, c4 in capturedRequests[4] has fresh sampleImg and no Harness Notice / LOOP_GUARD.
        val refreshedA = capturedRequests[4].messages.filterIsInstance<AgentMessage.Tool>().first { it.callId == "c4" }
        assertEquals(listOf(sampleImg), refreshedA.images)
        assertFalse(refreshedA.content.contains("Harness Notice"))
        assertFalse(refreshedA.content.contains("LOOP_GUARD"))
    }

    @Test
    fun `phone coordinate policy scales screenshot coordinates and rejects out of bounds`() {
        val scaled = PhoneCoordinatePolicy.resolveDisplayPoint(
            rawX = 360L,
            rawY = 640L,
            screenshotWidth = 720,
            screenshotHeight = 1280,
            displayWidth = 1440,
            displayHeight = 2560,
        ).getOrThrow()
        assertEquals(720f, scaled.displayX, 0.5f)
        assertEquals(1280f, scaled.displayY, 0.5f)
        assertEquals(720, scaled.refWidth)
        assertEquals(1280, scaled.refHeight)

        val explicit = PhoneCoordinatePolicy.resolveDisplayPoint(
            rawX = 500,
            rawY = 1000,
            explicitWidth = 1000,
            explicitHeight = 2000,
            screenshotWidth = 720,
            screenshotHeight = 1280,
            displayWidth = 1440,
            displayHeight = 2880,
        ).getOrThrow()
        assertEquals(720f, explicit.displayX, 0.5f)
        assertEquals(1440f, explicit.displayY, 0.5f)

        val outOfBounds = PhoneCoordinatePolicy.resolveDisplayPoint(
            rawX = 1600,
            rawY = 500,
            screenshotWidth = 720,
            screenshotHeight = 1280,
            displayWidth = 1440,
            displayHeight = 2560,
        )
        assertTrue(outOfBounds.isFailure)
        assertTrue(outOfBounds.exceptionOrNull()?.message?.contains("OUT_OF_BOUNDS") == true)

        val invalid = PhoneCoordinatePolicy.resolveDisplayPoint(
            rawX = Double.NaN,
            rawY = 100,
            displayWidth = 1440,
            displayHeight = 2560,
        )
        assertTrue(invalid.isFailure)
        assertTrue(invalid.exceptionOrNull()?.message?.contains("INVALID_COORDINATES") == true)
    }

    @Test
    fun `action safety policy requires approval for phone_tap_xy and hard-denies payment reason`() {
        val normalVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_tap_xy",
                risk = ToolRisk.PHONE,
                arguments = mapOf("x" to 288, "y" to 640, "reason" to "点击画布开始按钮"),
                targetText = "点击画布开始按钮",
                screenPackage = "com.example.canvasgame",
                approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, normalVerdict.tier)
        assertEquals("TAP_XY_APPROVAL", normalVerdict.code)

        val outwardVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_tap_xy",
                risk = ToolRisk.PHONE,
                arguments = mapOf("x" to 900, "y" to 200, "reason" to "点击发布按钮"),
                targetText = "点击发布按钮",
                screenPackage = "com.xingin.xhs",
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, outwardVerdict.tier)
        assertEquals("OUTWARD_ACTION_APPROVAL", outwardVerdict.code)

        val paymentVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_tap_xy",
                risk = ToolRisk.PHONE,
                arguments = mapOf("x" to 540, "y" to 1900, "reason" to "点击确认支付"),
                targetText = "点击确认支付",
                screenPackage = "com.example.shop",
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, paymentVerdict.tier)
        assertEquals("PAYMENT_HARD_DENIED", paymentVerdict.code)
    }
}
