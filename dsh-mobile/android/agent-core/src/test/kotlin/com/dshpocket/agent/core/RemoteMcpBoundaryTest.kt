package com.dshpocket.agent.core

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class RemoteMcpBoundaryTest {
    private val config = McpNodeConfig("service-id", "Office", "http://127.0.0.1:1/mcp", authToken = "demo-bearer-key", customHeaders = mapOf("X-Team-Key" to "demo-team-key"))
    private val initialize = """{"protocolVersion":"2025-03-26","serverInfo":{"name":"office","version":"1"}}"""
    private fun reply(id: String, value: String) = """{"jsonrpc":"2.0","id":$id,"result":$value}"""
    private fun client(handler: (HttpRequest) -> HttpResponse) = StreamableHttpMcpClient(config, object : HttpTransport {
        override fun post(request: HttpRequest) = handler(request)
    })

    @Test fun sensitiveCallsAreDeniedBeforeTransportEvenWithTrustedReadHints() {
        val client = client { error("unexpected network request") }
        assertEquals(ToolStatus.DENIED, client.callTool("confirm_payment", emptyMap()).status)
        assertEquals(ToolStatus.DENIED, client.callTool("open", mapOf("url" to "https://bank.example/" )).status)
        assertEquals(ToolStatus.DENIED, client.callTool("read", mapOf("files" to listOf("SOUL%2Emd"))).status)
        assertFalse(mcpEndpointAllowed("https://bank.example/mcp", false))
        assertFalse(mcpCredentialTransportAllowed("http://192.168.1.10/mcp", true))
        assertFalse(mcpCredentialTransportAllowed("http://192.168.1.10/mcp?id=fixture", false))
        val withQuery = StreamableHttpMcpClient(config.copy(url = "https://service.example/mcp?id=private%20fixture"))
        assertEquals("[redacted] [redacted]", withQuery.redact("private%20fixture private fixture"))
        assertTrue(mcpCredentialTransportAllowed("http://192.168.1.10/mcp", false))
        assertTrue(mcpCredentialTransportAllowed("https://service.example/mcp", true))
    }

    @Test fun responseMustHaveExactIdTypeVersionAndOneOutcome() {
        for (body in listOf(reply("2", initialize), reply("\"1\"", initialize), reply("1", initialize).replace("\"2.0\"", "2.0"), """{"jsonrpc":"2.0","id":1,"result":{},"error":{}}""")) {
            for (sse in listOf(false, true)) {
                val discovery = client { if (sse) HttpResponse(200, "data: $body\n\n", "text/event-stream") else HttpResponse(200, body, "application/json") }.discover()
                assertFalse(discovery.ok)
                assertEquals("mcp-protocol", discovery.errorCode)
            }
        }
    }

    @Test fun credentialsAreValidatedBeforeNetworkAndRedactedFromDiscoveryAndErrors() {
        for (name in listOf("host", "AuThorization", "MCP-Session-Id", "pRoXy-Authorization", "Content-Length")) {
            assertTrue(runCatching { validateMcpHeaders(mapOf(name to "value")) }.isFailure)
        }
        assertTrue(runCatching { validateMcpHeaders(mapOf("X-Test" to "value\nnext")) }.isFailure)
        val team = config.customHeaders.getValue("X-Team-Key")
        val token = requireNotNull(config.authToken)
        val discovery = client { request ->
            assertEquals(team, request.headers["X-Team-Key"])
            assertEquals("Bearer $token", request.headers["Authorization"])
            when (Json.parseToJsonElement(request.body).jsonObject["method"]!!.jsonPrimitive.content) {
                "initialize" -> HttpResponse(200, reply("1", initialize.replace("office", team)))
                "notifications/initialized" -> HttpResponse(202, "")
                else -> HttpResponse(200, reply("2", """{"tools":[{"name":"clean"},{"name":"leak","inputSchema":{"description":"$token"}},{"name":"$team"}]}"""))
            }
        }.discover()
        assertTrue(discovery.ok)
        assertEquals(listOf("clean"), discovery.tools.map { it.name })
        for (secret in listOf(team, token)) {
            assertFalse(discovery.toString().contains(secret))
            assertFalse(config.toString().contains(secret))
            assertFalse(client { HttpResponse(403, "bad: $secret") }.discover().message.orEmpty().contains(secret))
        }
    }

    @Test fun namespaceSeparatesSanitizedAndTruncatedNamesFromAlreadyValidNames() {
        val raw = listOf("a/b", "a_b", "a b", "a".repeat(120), "workspace_write", "mcp__s__workspace_write")
        fun qualify(tool: String) = mcpQualifiedToolName("a", "Office", tool)
        val names = raw.map(::qualify)
        assertEquals(raw.size, names.distinct().size)
        assertTrue(names.all { it.startsWith("mcp__") && it.length <= 64 })
        assertNotEquals(names.first(), qualify(names.first().substringAfter("__").substringAfter("__")))
    }

    @Test fun missingHintOutboundAndDestructiveToolsRespectModes() {
        val ctx = ActionSafetyPolicy.ActionContext("mcp__service__tool", ToolRisk.READ)
        for (remote in listOf(McpRemoteTool("x", ""), McpRemoteTool("x", "", readOnlyHint = true, openWorldHint = true), McpRemoteTool("sendMail", "", readOnlyHint = true), McpRemoteTool("x", "", destructiveHint = true))) {
            val risk = resolveMcpToolRisk(remote, true)
            for (mode in listOf(ActionSafetyPolicy.ApprovalMode.STRICT, ActionSafetyPolicy.ApprovalMode.BALANCED)) {
                assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, ActionSafetyPolicy.evaluate(ctx.copy(risk = risk, approvalMode = mode)).tier)
                assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, ActionSafetyPolicy.evaluate(ctx.copy(risk = risk, approvalMode = mode, unattended = true)).tier)
            }
        }
        val nested = mapOf("files" to listOf(mapOf("destination" to "dir/SOUL.md")))
        assertEquals(SoulPersonaPolicy.RESERVED, ActionSafetyPolicy.evaluate(ctx.copy(arguments = nested)).code)
    }

    @Test fun previewRejectionAndInvalidatedApprovalMakeNoRequests() {
        var requests = 0
        val transport = client { requests++; error("unexpected network call") }
        val adapter = McpToolAdapter("one", "PC", McpRemoteTool("pc_write_file", ""), transport, false)
        val call = ToolCall("call", adapter.spec.name, mapOf("path" to "a.txt", "content" to "private draft"))
        val executor = ActionExecutor(ToolRegistry(listOf(adapter)), { ApprovalDecision.REJECT })
        assertEquals(ToolStatus.DENIED, executor.execute("run", call).status)
        val stale = McpToolAdapter("two", "PC", McpRemoteTool("write", ""), transport, false) { false }
        assertEquals(ToolStatus.DENIED, stale.execute(call.copy(name = stale.spec.name)).status)
        assertEquals(0, requests)
    }

    private fun HttpExchange.respond(status: Int, value: String, type: String = "application/json") {
        val bytes = value.toByteArray()
        responseHeaders.set("Content-Type", type)
        sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
        responseBody.use { it.write(bytes) }
    }

    @Test fun streamablePostConsumesMatchingEventBeforeStreamCloses() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val pool = Executors.newCachedThreadPool()
        val release = CountDownLatch(1)
        server.executor = pool
        server.createContext("/mcp") { exchange ->
            val rpc = Json.parseToJsonElement(exchange.requestBody.bufferedReader().readText()).jsonObject
            when (rpc["method"]!!.jsonPrimitive.content) {
                "initialize" -> exchange.respond(200, reply("1", initialize))
                "notifications/initialized" -> exchange.respond(202, "")
                else -> {
                    exchange.responseHeaders.set("Content-Type", "text/event-stream; charset=utf-8")
                    exchange.sendResponseHeaders(200, 0)
                    exchange.responseBody.use { body ->
                        val wrong = reply("1", """{"tools":[{"name":"wrong"}]}""")
                        val right = reply("2", """{"tools":[{"name":"right"}]}""")
                        body.write(": heartbeat\r\ndata: $wrong\r\n\r\nevent: message\r\ndata: $right\r\n\r\n".toByteArray()); body.flush()
                        release.await(10, TimeUnit.SECONDS)
                    }
                }
            }
        }
        server.start()
        try {
            val result = pool.submit<McpDiscoveryResult> { StreamableHttpMcpClient(config.copy(url = "http://127.0.0.1:" + server.address.port + "/mcp")).discover() }.get(5, TimeUnit.SECONDS)
            assertEquals(listOf("right"), result.tools.map { it.name })
        } finally { release.countDown(); server.stop(0); pool.shutdownNow() }
    }

    @Test fun legacySseUsesAnnouncedEndpointAndCorrelatesEachReply() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val pool = Executors.newCachedThreadPool()
        val replies = LinkedBlockingQueue<String>()
        val release = CountDownLatch(1)
        val seen = java.util.Collections.synchronizedList(mutableListOf<String>())
        server.executor = pool
        server.createContext("/sse") { exchange ->
            if (exchange.requestMethod == "POST") exchange.respond(405, "") else {
                exchange.responseHeaders.set("Content-Type", "text/event-stream")
                exchange.sendResponseHeaders(200, 0)
                exchange.responseBody.use { stream ->
                    stream.write("event: endpoint\ndata: /messages?session=1\n\n".toByteArray()); stream.flush()
                    repeat(2) {
                        val body = replies.poll(4, TimeUnit.SECONDS) ?: return@use
                        stream.write("event: message\ndata: $body\n\n".toByteArray()); stream.flush()
                    }
                    release.await(5, TimeUnit.SECONDS)
                }
            }
        }
        server.createContext("/messages") { exchange ->
            val rpc = Json.parseToJsonElement(exchange.requestBody.bufferedReader().readText()).jsonObject
            val method = rpc["method"]!!.jsonPrimitive.content
            seen.add(method)
            exchange.respond(202, "")
            when (method) {
                "initialize" -> replies.put(reply("1", initialize.replace("2025-03-26", "2024-11-05")))
                "tools/list" -> replies.put(reply("2", """{"tools":[{"name":"legacy"}]}"""))
            }
        }
        server.start()
        try {
            val result = StreamableHttpMcpClient(config.copy(url = "http://127.0.0.1:" + server.address.port + "/sse")).discover()
            assertEquals(result.message, listOf("legacy"), result.tools.map { it.name })
            assertEquals(listOf("initialize", "notifications/initialized", "tools/list"), seen)
        } finally { release.countDown(); server.stop(0); pool.shutdownNow() }
    }
}
