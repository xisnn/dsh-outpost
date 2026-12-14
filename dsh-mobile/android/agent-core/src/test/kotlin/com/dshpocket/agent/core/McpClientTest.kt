package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class McpClientTest {
    private class ScriptedTransport(
        private val handler: (HttpRequest) -> HttpResponse,
    ) : HttpTransport {
        val requests = mutableListOf<HttpRequest>()
        var cancelled = false

        override fun post(request: HttpRequest): HttpResponse {
            requests += request
            return handler(request)
        }

        override fun cancelInFlight() {
            cancelled = true
        }
    }

    @Test
    fun mcpEndpointAllowedEnforcesHttpsAndPrivateLanPolicy() {
        assertTrue(mcpEndpointAllowed("https://mcp.example.com/mcp", allowLanHttp = false))
        assertTrue(mcpEndpointAllowed("http://127.0.0.1:8787/mcp", allowLanHttp = false))
        assertTrue(mcpEndpointAllowed("http://localhost:3095/mcp", allowLanHttp = false))
        assertTrue(mcpEndpointAllowed("http://[::1]:8080/mcp", allowLanHttp = false))

        // LAN HTTP requires explicit opt-in
        assertFalse(mcpEndpointAllowed("http://192.168.1.24:3095/mcp", allowLanHttp = false))
        assertFalse(mcpEndpointAllowed("http://100.64.12.8:3095/mcp", allowLanHttp = false))
        assertFalse(mcpEndpointAllowed("http://macbook.local:8080/mcp", allowLanHttp = false))

        assertTrue(mcpEndpointAllowed("http://192.168.1.24:3095/mcp", allowLanHttp = true))
        assertTrue(mcpEndpointAllowed("http://10.0.0.5:8080/mcp", allowLanHttp = true))
        assertTrue(mcpEndpointAllowed("http://172.16.4.2:8080/mcp", allowLanHttp = true))
        assertTrue(mcpEndpointAllowed("http://100.64.12.8:3095/mcp", allowLanHttp = true))
        assertTrue(mcpEndpointAllowed("http://169.254.1.10:8080/mcp", allowLanHttp = true))
        assertTrue(mcpEndpointAllowed("http://macbook.local:8080/mcp", allowLanHttp = true))

        // Public HTTP and unsafe schemes fail closed even when allowLanHttp = true
        assertFalse(mcpEndpointAllowed("http://8.8.8.8:8080/mcp", allowLanHttp = true))
        assertFalse(mcpEndpointAllowed("http://evil.com/mcp", allowLanHttp = true))
        assertFalse(mcpEndpointAllowed("file:///etc/passwd", allowLanHttp = true))
        assertFalse(mcpEndpointAllowed("ws://192.168.1.24:8080/mcp", allowLanHttp = true))
        assertFalse(mcpEndpointAllowed("https://user:pass@mcp.example.com/mcp", allowLanHttp = false))
        assertFalse(mcpEndpointAllowed("", allowLanHttp = true))
    }

    @Test
    fun mcpQualifiedToolNameSanitizesDisambiguatesAndCapsLength() {
        val a = mcpQualifiedToolName("node-1", "我的电脑", "git.status/v2")
        val b = mcpQualifiedToolName("node-2", "我的电脑", "git.status/v2")
        assertNotEquals(a, b)
        assertTrue(a.matches(Regex("^[A-Za-z0-9_-]{1,64}$")))
        assertTrue(b.matches(Regex("^[A-Za-z0-9_-]{1,64}$")))
        assertTrue(a.startsWith("mcp__"))

        val longName = mcpQualifiedToolName(
            "node-very-long-id-123456",
            "Workstation-Primary-Build-Host",
            "run_very_long_repository_diagnostics_and_verification_pipeline_tool",
        )
        assertTrue(longName.length <= 64)
        assertTrue(longName.matches(Regex("^[A-Za-z0-9_-]{1,64}$")))
    }

    @Test
    fun discoverHandlesJsonRpcSessionAndToolAnnotations() {
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> HttpResponse(
                    status = 200,
                    contentType = "application/json",
                    headers = mapOf("Mcp-Session-Id" to "sess-xyz"),
                    body = """{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"DS-Bot-MCP","version":"1.2.0"}}}""",
                )
                req.body.contains("\"notifications/initialized\"") -> {
                    assertEquals("sess-xyz", req.headers["Mcp-Session-Id"])
                    HttpResponse(status = 202, body = "")
                }
                req.body.contains("\"tools/list\"") -> {
                    assertEquals("sess-xyz", req.headers["Mcp-Session-Id"])
                    assertEquals("Bearer secret-token", req.headers["Authorization"])
                    HttpResponse(
                        status = 200,
                        contentType = "application/json",
                        body = """{
                          "jsonrpc":"2.0",
                          "id":2,
                          "result":{
                            "tools":[
                              {
                                "name":"git_status",
                                "description":"Inspect repo status",
                                "inputSchema":{"${'$'}schema":"http://json-schema.org/draft-07/schema#","type":"object","additionalProperties":false,"properties":{"repo":{"type":"string"}}},
                                "annotations":{"readOnlyHint":true,"destructiveHint":false}
                              },
                              {
                                "name":"workspace_exec",
                                "description":"Run shell command",
                                "annotations":{"readOnlyHint":false,"destructiveHint":true}
                              }
                            ]
                          }
                        }""",
                    )
                }
                else -> HttpResponse(404, "unexpected")
            }
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n1", "PC", "https://pc.example.com/mcp", authToken = "secret-token"),
            transport,
        )
        val result = client.discover()
        assertTrue(result.ok)
        assertEquals("DS-Bot-MCP", result.serverName)
        assertEquals("1.2.0", result.serverVersion)
        assertEquals(2, result.tools.size)
        assertTrue(result.tools[0].readOnlyHint)
        assertFalse(result.tools[0].destructiveHint)
        assertFalse(result.tools[0].inputSchema.containsKey("\$schema"))
        assertFalse(result.tools[0].inputSchema.containsKey("additionalProperties"))
        assertTrue(result.tools[1].destructiveHint)
    }

    @Test
    fun discoverHandlesSseResponsesAndPagination() {
        var page = 0
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> HttpResponse(
                    status = 200,
                    contentType = "text/event-stream",
                    body = """
                        event: message
                        data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}

                        event: message
                        data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"SSE-Node","version":"0.9"}}}
                    """.trimIndent(),
                )
                req.body.contains("\"notifications/initialized\"") -> HttpResponse(status = 204, body = "")
                req.body.contains("\"tools/list\"") -> {
                    page += 1
                    if (page == 1) {
                        HttpResponse(
                            status = 200,
                            contentType = "text/event-stream",
                            body = """
                                event: message
                                data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"t1","description":"first"}],"nextCursor":"c2"}}
                            """.trimIndent(),
                        )
                    } else {
                        assertTrue(req.body.contains("\"cursor\":\"c2\""))
                        HttpResponse(
                            status = 200,
                            contentType = "text/event-stream",
                            body = """
                                event: message
                                data: {"jsonrpc":"2.0","id":3,"result":{"tools":[{"name":"t2","description":"second"}]}}
                            """.trimIndent(),
                        )
                    }
                }
                else -> HttpResponse(404, "unexpected")
            }
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n2", "SSE", "http://192.168.1.10:3095/mcp", allowLanHttp = true),
            transport,
        )
        val result = client.discover()
        assertTrue(result.ok)
        assertEquals(listOf("t1", "t2"), result.tools.map { it.name })
    }

    @Test
    fun discoverBlocksInsecureUrlWithoutNetworkCall() {
        val transport = ScriptedTransport {
            throw AssertionError("network transport must not be invoked")
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n3", "PublicHttp", "http://192.168.1.99:3095/mcp", allowLanHttp = false),
            transport,
        )
        val result = client.discover()
        assertFalse(result.ok)
        assertEquals("insecure-mcp-url", result.errorCode)
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun discoverRedactsAuthTokenOnErrors() {
        val secret = "mcp_live_secret_token_987654"
        val transport = ScriptedTransport {
            HttpResponse(status = 401, body = "unauthorized for token $secret on gateway")
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n4", "Node", "https://mcp.example.com/mcp", authToken = secret),
            transport,
        )
        val result = client.discover()
        assertFalse(result.ok)
        assertEquals("http-401", result.errorCode)
        assertFalse(result.message.orEmpty().contains(secret))
        assertTrue(result.message.orEmpty().contains("[redacted]"))
    }

    @Test
    fun callToolExtractsTextResourceImageAndClipsOutput() {
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"N","version":"1"}}}""",
                )
                req.body.contains("\"notifications/initialized\"") -> HttpResponse(202, "")
                req.body.contains("\"tools/call\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"line-1"},{"type":"image","mimeType":"image/png","data":"AAAA"},{"type":"resource","resource":{"uri":"file:///a.txt","text":"line-2"}}]}}""",
                )
                else -> HttpResponse(404, "")
            }
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n5", "PC", "http://127.0.0.1:8787/mcp"),
            transport,
        )
        val output = client.callTool("read_mix", mapOf("path" to "a.txt"))
        assertEquals(ToolStatus.OK, output.status)
        assertTrue(output.content.contains("line-1"))
        assertTrue(output.content.contains("[image: image/png]"))
        assertTrue(output.content.contains("line-2"))
    }

    @Test
    fun callToolMapsIsErrorTrueToToolStatusError() {
        val secret = "tok_abcdef"
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"N","version":"1"}}}""",
                )
                req.body.contains("\"notifications/initialized\"") -> HttpResponse(202, "")
                req.body.contains("\"tools/call\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":2,"result":{"isError":true,"content":[{"type":"text","text":"permission denied with $secret"}]}}""",
                )
                else -> HttpResponse(404, "")
            }
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n6", "PC", "https://pc.example.com/mcp", authToken = secret),
            transport,
        )
        val output = client.callTool("run_cmd", emptyMap())
        assertEquals(ToolStatus.ERROR, output.status)
        assertFalse(output.content.contains(secret))
        assertTrue(output.content.contains("[redacted]"))
    }

    @Test
    fun callToolReinitializesOnceOnExpiredSession404() {
        var initCount = 0
        var callCount = 0
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> {
                    initCount += 1
                    HttpResponse(
                        200,
                        contentType = "application/json",
                        headers = mapOf("Mcp-Session-Id" to "sess-$initCount"),
                        body = """{"jsonrpc":"2.0","id":${if (initCount == 1) 1 else 3},"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"N","version":"1"}}}""",
                    )
                }
                req.body.contains("\"notifications/initialized\"") -> HttpResponse(202, "")
                req.body.contains("\"tools/call\"") -> {
                    callCount += 1
                    if (callCount == 1) {
                        HttpResponse(404, "session expired")
                    } else {
                        assertEquals("sess-2", req.headers["Mcp-Session-Id"])
                        HttpResponse(
                            200,
                            contentType = "application/json",
                            body = """{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"RECOVERED_OK"}]}}""",
                        )
                    }
                }
                else -> HttpResponse(500, "")
            }
        }
        val client = StreamableHttpMcpClient(
            McpNodeConfig("n7", "PC", "https://pc.example.com/mcp"),
            transport,
        )
        val output = client.callTool("ping", emptyMap())
        assertEquals(ToolStatus.OK, output.status)
        assertEquals("RECOVERED_OK", output.content)
        assertEquals(2, initCount)
        assertEquals(2, callCount)
    }

    @Test
    fun resolveMcpToolRiskFollowsConservativeFailClosedRules() {
        val undeclared = McpRemoteTool("echo", "echo")
        val readOnly = McpRemoteTool("git_status", "status", readOnlyHint = true)
        val destructiveRead = McpRemoteTool("drop_db", "drop", readOnlyHint = true, destructiveHint = true)

        assertEquals(ToolRisk.WRITE, resolveMcpToolRisk(undeclared, allowAutonomousRead = true))
        assertEquals(ToolRisk.WRITE, resolveMcpToolRisk(readOnly, allowAutonomousRead = false))
        assertEquals(ToolRisk.READ, resolveMcpToolRisk(readOnly, allowAutonomousRead = true))
        assertEquals(ToolRisk.DANGEROUS, resolveMcpToolRisk(destructiveRead, allowAutonomousRead = true))
    }

    @Test
    fun actionExecutorRequiresApprovalForRemoteWriteAndDangerousTools() {
        var executed = 0
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"N","version":"1"}}}""",
                )
                req.body.contains("\"notifications/initialized\"") -> HttpResponse(202, "")
                req.body.contains("\"tools/call\"") -> {
                    executed += 1
                    HttpResponse(
                        200,
                        contentType = "application/json",
                        body = """{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"EXECUTED"}]}}""",
                    )
                }
                else -> HttpResponse(500, "")
            }
        }
        val client = StreamableHttpMcpClient(McpNodeConfig("n8", "MyPC", "http://127.0.0.1:9999/mcp"), transport)
        val readDefaultTool = McpToolAdapter(
            "n8",
            "MyPC",
            McpRemoteTool("git_status", "status", readOnlyHint = true),
            client,
            allowAutonomousRead = false,
        )
        val dangerousTool = McpToolAdapter(
            "n8",
            "MyPC",
            McpRemoteTool("rm_rf", "delete files", destructiveHint = true),
            client,
            allowAutonomousRead = true,
        )

        val askedNames = mutableListOf<String>()
        val rejectingExecutor = ActionExecutor(
            registry = ToolRegistry(listOf(readDefaultTool, dangerousTool)),
            approvals = { req ->
                askedNames += req.call.name
                ApprovalDecision.REJECT
            },
            safetyPolicy = { tool, call ->
                ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(call.name, tool.risk, call.arguments))
            },
        )
        val res1 = rejectingExecutor.execute("run-1", ToolCall("c1", readDefaultTool.spec.name))
        val res2 = rejectingExecutor.execute("run-1", ToolCall("c2", dangerousTool.spec.name))
        assertEquals(ToolStatus.DENIED, res1.status)
        assertEquals(ToolStatus.DENIED, res2.status)
        assertEquals(2, askedNames.size)
        assertEquals(0, executed)
    }

    @Test
    fun actionExecutorAllowsAutonomousReadOnlyWhenOptedIn() {
        var asked = 0
        val transport = ScriptedTransport { req ->
            when {
                req.body.contains("\"initialize\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"N","version":"1"}}}""",
                )
                req.body.contains("\"notifications/initialized\"") -> HttpResponse(202, "")
                req.body.contains("\"tools/call\"") -> HttpResponse(
                    200,
                    contentType = "application/json",
                    body = """{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"CLEAN_TREE"}]}}""",
                )
                else -> HttpResponse(500, "")
            }
        }
        val client = StreamableHttpMcpClient(McpNodeConfig("n9", "MyPC", "https://pc.example.com/mcp"), transport)
        val adapter = McpToolAdapter(
            "n9",
            "MyPC",
            McpRemoteTool("git_status", "status", readOnlyHint = true),
            client,
            allowAutonomousRead = true,
        )
        val executor = ActionExecutor(
            registry = ToolRegistry(listOf(adapter)),
            approvals = {
                asked += 1
                ApprovalDecision.REJECT
            },
            safetyPolicy = { tool, call ->
                ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(call.name, tool.risk, call.arguments))
            },
        )
        val res = executor.execute("run-2", ToolCall("c1", adapter.spec.name))
        assertEquals(0, asked)
        assertEquals(ToolStatus.OK, res.status)
        assertEquals("CLEAN_TREE", res.content)
    }

    @Test
    fun agentLoopExecutesApprovedRemoteMcpToolEndToEnd() {
        val tempRoot = java.nio.file.Files.createTempDirectory("rurea-mcp-loop-")
        try {
            val transport = ScriptedTransport { req ->
                when {
                    req.body.contains("\"initialize\"") -> HttpResponse(
                        200,
                        contentType = "application/json",
                        body = """{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"N","version":"1"}}}""",
                    )
                    req.body.contains("\"notifications/initialized\"") -> HttpResponse(202, "")
                    req.body.contains("\"tools/call\"") -> HttpResponse(
                        200,
                        contentType = "application/json",
                        body = """{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"BUILD_GREEN"}]}}""",
                    )
                    else -> HttpResponse(500, "")
                }
            }
            val client = StreamableHttpMcpClient(McpNodeConfig("n10", "WorkPC", "http://127.0.0.1:7777/mcp"), transport)
            val adapter = McpToolAdapter(
                "n10",
                "WorkPC",
                McpRemoteTool("run_tests", "Run suite on PC", destructiveHint = false),
                client,
                allowAutonomousRead = false,
            )
            var turn = 0
            val model = object : ModelClient {
                override fun complete(request: ModelRequest): ModelReply {
                    return if (turn++ == 0) {
                        ModelReply.Calls(listOf(ToolCall("mc-1", adapter.spec.name, mapOf("target" to "all"))))
                    } else {
                        val toolMsg = request.messages.filterIsInstance<AgentMessage.Tool>().lastOrNull()
                        assertNull(request.messages.filterIsInstance<AgentMessage.Tool>().firstOrNull { it.content.contains("DENIED") })
                        ModelReply.Text("PC reported: ${toolMsg?.content}")
                    }
                }
            }
            val executor = ActionExecutor(
                registry = ToolRegistry(listOf(adapter)),
                approvals = { ApprovalDecision.ALLOW_ONCE },
            )
            val result = AgentLoop(model, executor, FileRunStore(tempRoot)).run(RunSpec("run-mcp", "run pc tests", maxSteps = 4))
            assertEquals(RunPhase.COMPLETED, result.phase)
            assertEquals("PC reported: BUILD_GREEN", result.finalText)
        } finally {
            tempRoot.toFile().deleteRecursively()
        }
    }

    @Test
    fun cancelInFlightDelegatesToTransport() {
        val transport = ScriptedTransport {
            throw IOException("aborted")
        }
        val client = StreamableHttpMcpClient(McpNodeConfig("n11", "PC", "https://pc.example.com/mcp"), transport)
        assertFalse(transport.cancelled)
        client.cancelInFlight()
        assertTrue(transport.cancelled)
    }
}
