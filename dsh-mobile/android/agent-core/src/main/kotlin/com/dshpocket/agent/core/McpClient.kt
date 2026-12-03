package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class McpNodeConfig(
    val id: String,
    val name: String,
    val url: String,
    val authToken: String? = null,
    val enabled: Boolean = true,
    val allowLanHttp: Boolean = false,
    val allowAutonomousRead: Boolean = false,
)

data class McpRemoteTool(
    val name: String,
    val description: String,
    val inputSchema: Map<String, Any?> = defaultMcpInputSchema(),
    val readOnlyHint: Boolean = false,
    val destructiveHint: Boolean = false,
    val idempotentHint: Boolean = false,
    val openWorldHint: Boolean = false,
)

data class McpDiscoveryResult(
    val ok: Boolean,
    val serverName: String? = null,
    val serverVersion: String? = null,
    val protocolVersion: String? = null,
    val latencyMs: Long = 0L,
    val tools: List<McpRemoteTool> = emptyList(),
    val errorCode: String? = null,
    val message: String? = null,
)

/**
 * URL security boundary for remote MCP endpoints (parity with `src/core/net-security.ts`):
 * - `https://` is always allowed (excluding inline credentials in userinfo).
 * - `http://` is allowed on loopback (`localhost`, `127.0.0.1`, `::1`).
 * - Private/LAN/Tailscale IPv4 (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`,
 *   `169.254/16`, `127/8`, `10.0.2.2`) and `*.local` mDNS hostnames are allowed
 *   over `http://` ONLY when [allowLanHttp] is true.
 * - Public IPs, public domains over plaintext `http://`, and non-HTTP schemes
 *   always fail closed.
 */
fun mcpEndpointAllowed(url: String, allowLanHttp: Boolean): Boolean {
    val clean = url.trim()
    if (clean.isEmpty()) return false
    val uri = try {
        URI(clean)
    } catch (_: Exception) {
        return false
    }
    if (uri.rawUserInfo != null) return false
    val host = uri.host?.trim()?.lowercase()?.removePrefix("[")?.removeSuffix("]")
        ?.takeIf { it.isNotEmpty() } ?: return false
    return when (uri.scheme?.lowercase()) {
        "https" -> true
        "http" -> {
            if (host in LOOPBACK_HOSTS) return true
            if (!allowLanHttp) return false
            isPrivateIpv4(host) || MDNS_LOCAL_REGEX.matches(host)
        }
        else -> false
    }
}

/**
 * Produces a deterministic provider-valid tool name (`^[A-Za-z0-9_-]{1,64}$`)
 * namespaced per MCP node so remote tools never collide with phone/workspace
 * tools or across similarly named nodes.
 */
fun mcpQualifiedToolName(nodeId: String, nodeName: String, remoteToolName: String): String {
    val asciiSlug = nodeName.lowercase()
        .replace(Regex("[^a-z0-9]+"), "_")
        .trim('_')
        .take(12)
    val idHash = sha256Hex(nodeId).take(4)
    val nodeTag = if (asciiSlug.isNotEmpty()) "${asciiSlug}_$idHash" else "node_$idHash"
    val toolSlug = remoteToolName
        .replace(Regex("[^A-Za-z0-9_-]+"), "_")
        .trim('_')
        .ifEmpty { "tool" }
    val raw = "mcp__${nodeTag}__${toolSlug}"
    if (raw.length <= MAX_QUALIFIED_TOOL_NAME_LEN) return raw
    val disambiguator = sha256Hex("$nodeId:$remoteToolName").take(6)
    val budget = MAX_QUALIFIED_TOOL_NAME_LEN - 1 - disambiguator.length
    val prefix = raw.take(budget).trimEnd('_')
    return "${prefix}_$disambiguator"
}

fun defaultMcpInputSchema(): Map<String, Any?> = mapOf(
    "type" to "object",
    "properties" to emptyMap<String, Any?>(),
)

/**
 * Strips JSON Schema meta keys unsupported by mobile/cloud tool declarations
 * and guarantees top-level `type = "object"` + `properties`.
 */
fun normalizeMcpInputSchema(raw: JsonObject?): Map<String, Any?> {
    if (raw == null) return defaultMcpInputSchema()
    val cleaned = sanitizeSchemaObject(raw).toMutableMap()
    if (cleaned["type"] !is String) cleaned["type"] = "object"
    if (cleaned["properties"] !is Map<*, *>) cleaned["properties"] = emptyMap<String, Any?>()
    return cleaned
}

/**
 * Fail-closed conservative risk classification for remote MCP tools:
 * - `destructiveHint` -> [ToolRisk.DANGEROUS]
 * - `readOnlyHint` + user opt-in [allowAutonomousRead] -> [ToolRisk.READ]
 * - everything else (including undeclared tools) -> [ToolRisk.WRITE] (requires approval)
 */
fun resolveMcpToolRisk(tool: McpRemoteTool, allowAutonomousRead: Boolean): ToolRisk = when {
    tool.destructiveHint -> ToolRisk.DANGEROUS
    allowAutonomousRead && tool.readOnlyHint -> ToolRisk.READ
    else -> ToolRisk.WRITE
}

/**
 * Standard MCP Streamable HTTP client (MCP 2025-03-26 JSON-RPC 2.0 over HTTP POST).
 * Supports both direct `application/json` responses and `text/event-stream` SSE
 * responses, tracks `Mcp-Session-Id`, redacts bearer tokens in all errors/results,
 * and supports cooperative in-flight cancellation.
 */
class StreamableHttpMcpClient(
    private val config: McpNodeConfig,
    private val transport: HttpTransport = UrlConnectionTransport(),
    private val protocolVersion: String = DEFAULT_PROTOCOL_VERSION,
) {
    @Volatile
    private var sessionId: String? = null
    private val initialized = AtomicBoolean(false)
    private val requestSeq = AtomicInteger(1)
    private val initLock = Any()

    fun cancelInFlight() {
        transport.cancelInFlight()
    }

    fun redact(text: String): String {
        val token = config.authToken?.trim()?.takeIf { it.isNotEmpty() } ?: return text
        return text.replace(token, "[redacted]")
    }

    fun discover(): McpDiscoveryResult {
        val startedAt = System.currentTimeMillis()
        if (!mcpEndpointAllowed(config.url, config.allowLanHttp)) {
            return McpDiscoveryResult(
                ok = false,
                latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L),
                errorCode = "insecure-mcp-url",
                message = "MCP 地址仅支持 HTTPS，或开启局域网开关后的内网/本机 HTTP",
            )
        }
        return try {
            val handshake = performInitialize()
            if (handshake.error != null) {
                return McpDiscoveryResult(
                    ok = false,
                    latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L),
                    errorCode = handshake.error.code,
                    message = redact(handshake.error.message),
                )
            }
            val initResult = handshake.result
            val serverInfo = initResult?.get("serverInfo") as? JsonObject
            val serverName = serverInfo?.str("name")
            val serverVersion = serverInfo?.str("version")
            val negotiatedProtocol = initResult?.str("protocolVersion") ?: protocolVersion

            val allTools = mutableListOf<McpRemoteTool>()
            var cursor: String? = null
            var pages = 0
            while (pages < MAX_DISCOVERY_PAGES && allTools.size < MAX_DISCOVERED_TOOLS) {
                pages += 1
                val params = if (cursor == null) {
                    buildJsonObject { }
                } else {
                    buildJsonObject { put("cursor", cursor!!) }
                }
                val rpc = callJsonRpc("tools/list", params)
                if (rpc.error != null) {
                    return McpDiscoveryResult(
                        ok = false,
                        serverName = serverName,
                        serverVersion = serverVersion,
                        protocolVersion = negotiatedProtocol,
                        latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L),
                        errorCode = rpc.error.code,
                        message = redact(rpc.error.message),
                    )
                }
                val resultObj = rpc.result ?: JsonObject(emptyMap())
                val toolsArray = resultObj["tools"] as? JsonArray ?: JsonArray(emptyList())
                for (elem in toolsArray) {
                    if (allTools.size >= MAX_DISCOVERED_TOOLS) break
                    val toolObj = elem as? JsonObject ?: continue
                    val parsed = parseRemoteTool(toolObj) ?: continue
                    if (allTools.none { it.name == parsed.name }) {
                        allTools += parsed
                    }
                }
                val nextCursor = resultObj.str("nextCursor")?.takeIf { it.isNotBlank() }
                if (nextCursor == null || nextCursor == cursor) break
                cursor = nextCursor
            }
            initialized.set(true)
            McpDiscoveryResult(
                ok = true,
                serverName = serverName,
                serverVersion = serverVersion,
                protocolVersion = negotiatedProtocol,
                latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L),
                tools = allTools,
            )
        } catch (error: Exception) {
            McpDiscoveryResult(
                ok = false,
                latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L),
                errorCode = "mcp-transport",
                message = redact(error.message?.take(400) ?: error.javaClass.simpleName),
            )
        }
    }

    fun callTool(remoteToolName: String, arguments: Map<String, Any?>): ToolOutput {
        if (!mcpEndpointAllowed(config.url, config.allowLanHttp)) {
            return ToolOutput(ToolStatus.ERROR, "insecure-mcp-url: endpoint rejected by URL policy")
        }
        return try {
            ensureInitialized()?.let { initErr ->
                return ToolOutput(ToolStatus.ERROR, redact(initErr))
            }
            val hadSession = !sessionId.isNullOrBlank()
            val params = buildJsonObject {
                put("name", remoteToolName)
                put("arguments", arguments.toJsonElement())
            }
            var response = callJsonRpc("tools/call", params)
            if (response.error != null && hadSession && response.httpStatus in setOf(404, 410)) {
                // Expired Streamable HTTP session: re-initialize once and retry the call once.
                synchronized(initLock) {
                    sessionId = null
                    initialized.set(false)
                }
                ensureInitialized()?.let { initErr ->
                    return ToolOutput(ToolStatus.ERROR, redact(initErr))
                }
                response = callJsonRpc("tools/call", params)
            }
            if (response.error != null) {
                return ToolOutput(
                    ToolStatus.ERROR,
                    redact("${response.error.code}: ${response.error.message}").take(MAX_TOOL_OUTPUT_CHARS),
                )
            }
            val resultObj = response.result ?: return ToolOutput(ToolStatus.OK, "OK")
            val isError = (resultObj["isError"] as? JsonPrimitive)?.booleanOrNull == true
            val formatted = clipToolOutput(redact(formatToolResultPayload(resultObj)))
            if (isError) {
                ToolOutput(ToolStatus.ERROR, formatted.ifBlank { "remote tool returned error" })
            } else {
                ToolOutput(ToolStatus.OK, formatted.ifBlank { "OK" })
            }
        } catch (error: Exception) {
            val detail = redact(error.message?.take(400) ?: error.javaClass.simpleName)
            ToolOutput(ToolStatus.ERROR, "mcp-transport: $detail")
        }
    }

    private fun ensureInitialized(): String? {
        if (initialized.get()) return null
        synchronized(initLock) {
            if (initialized.get()) return null
            val init = performInitialize()
            if (init.error != null) return "${init.error.code}: ${init.error.message}"
            initialized.set(true)
            return null
        }
    }

    private fun performInitialize(): RpcOutcome {
        synchronized(initLock) {
            sessionId = null
            initialized.set(false)
            val initParams = buildJsonObject {
                put("protocolVersion", protocolVersion)
                put("capabilities", buildJsonObject { })
                put(
                    "clientInfo",
                    buildJsonObject {
                        put("name", CLIENT_NAME)
                        put("version", CLIENT_VERSION)
                    },
                )
            }
            val outcome = callJsonRpc("initialize", initParams)
            if (outcome.error != null) return outcome
            // Best-effort MCP initialized notification (stateless servers may return 404/405).
            val notifBody = buildJsonObject {
                put("jsonrpc", "2.0")
                put("method", "notifications/initialized")
            }.toString()
            runCatching {
                transport.post(
                    HttpRequest(
                        url = config.url.trim(),
                        headers = requestHeaders(),
                        body = notifBody,
                        connectTimeoutMs = CONNECT_TIMEOUT_MS,
                        readTimeoutMs = READ_TIMEOUT_MS,
                    ),
                ).also { captureSessionId(it) }
            }
            return outcome
        }
    }

    private data class RpcError(val code: String, val message: String)
    private data class RpcOutcome(
        val result: JsonObject? = null,
        val error: RpcError? = null,
        val httpStatus: Int = 200,
    )

    private fun callJsonRpc(method: String, params: JsonObject): RpcOutcome {
        val reqId = requestSeq.getAndIncrement()
        val body = buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", reqId)
            put("method", method)
            put("params", params)
        }.toString()
        val response = transport.post(
            HttpRequest(
                url = config.url.trim(),
                headers = requestHeaders(),
                body = body,
                connectTimeoutMs = CONNECT_TIMEOUT_MS,
                readTimeoutMs = READ_TIMEOUT_MS,
            ),
        )
        captureSessionId(response)
        if (response.status !in 200..299) {
            val detail = redact(response.body).replace(Regex("\\s+"), " ").trim().take(360)
            return RpcOutcome(
                error = RpcError(
                    code = "http-${response.status}",
                    message = detail.ifBlank { "MCP server returned HTTP ${response.status}" },
                ),
                httpStatus = response.status,
            )
        }
        val rpcObj = extractJsonRpcObject(response, reqId)
            ?: return RpcOutcome(
                error = RpcError("mcp-protocol", "invalid or empty JSON-RPC response for $method"),
                httpStatus = response.status,
            )
        val rpcError = rpcObj["error"] as? JsonObject
        if (rpcError != null) {
            val codeVal = (rpcError["code"] as? JsonPrimitive)?.longOrNull
            val msg = rpcError.str("message") ?: "JSON-RPC error"
            val code = if (codeVal != null) "rpc-$codeVal" else "rpc-error"
            return RpcOutcome(error = RpcError(code, redact(msg).take(400)), httpStatus = response.status)
        }
        val resultObj = rpcObj["result"] as? JsonObject
            ?: return RpcOutcome(
                error = RpcError("mcp-protocol", "missing result object in $method response"),
                httpStatus = response.status,
            )
        return RpcOutcome(result = resultObj, httpStatus = response.status)
    }

    private fun captureSessionId(response: HttpResponse) {
        val next = response.header("Mcp-Session-Id")?.trim()?.takeIf { it.isNotEmpty() }
        if (next != null) sessionId = next
    }

    private fun requestHeaders(): Map<String, String> = linkedMapOf<String, String>().apply {
        put("Content-Type", "application/json")
        put("Accept", "application/json, text/event-stream")
        put("MCP-Protocol-Version", protocolVersion)
        val token = config.authToken?.trim()?.takeIf { it.isNotEmpty() }
        if (token != null) put("Authorization", "Bearer $token")
        val sid = sessionId?.trim()?.takeIf { it.isNotEmpty() }
        if (sid != null) put("Mcp-Session-Id", sid)
    }

    private fun extractJsonRpcObject(response: HttpResponse, expectedId: Int): JsonObject? {
        val contentType = response.contentType?.lowercase().orEmpty()
        val trimmed = response.body.trim()
        if (trimmed.isEmpty()) return null
        if (!contentType.contains("text/event-stream") && trimmed.startsWith("{")) {
            return parseObject(trimmed)
        }
        val events = parseSse(response.body)
        if (events.isEmpty()) return parseObject(trimmed)
        var fallback: JsonObject? = null
        for (event in events) {
            val obj = parseObject(event.data.trim()) ?: continue
            val idPrim = obj["id"] as? JsonPrimitive
            val matchesId = idPrim != null &&
                (idPrim.longOrNull == expectedId.toLong() || idPrim.contentOrNull == expectedId.toString())
            if (matchesId && (obj.containsKey("result") || obj.containsKey("error"))) {
                return obj
            }
            if (fallback == null && (obj.containsKey("result") || obj.containsKey("error"))) {
                fallback = obj
            }
        }
        return fallback
    }

    companion object {
        const val DEFAULT_PROTOCOL_VERSION = "2025-03-26"
        const val MAX_TOOL_OUTPUT_CHARS = 32_000
        const val MAX_DISCOVERED_TOOLS = 64
        const val MAX_DISCOVERY_PAGES = 5
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 30_000
        private const val CLIENT_NAME = "rurea-android"
        private const val CLIENT_VERSION = "0.18.3"
    }
}

/**
 * Exposes a discovered remote MCP tool as a local [AgentTool] inside [ToolRegistry],
 * routing every invocation through [ActionExecutor] and [ActionSafetyPolicy].
 */
class McpToolAdapter(
    nodeId: String,
    nodeName: String,
    val remoteTool: McpRemoteTool,
    private val client: StreamableHttpMcpClient,
    allowAutonomousRead: Boolean,
) : AgentTool {
    override val risk: ToolRisk = resolveMcpToolRisk(remoteTool, allowAutonomousRead)

    override val spec: ToolSpec = ToolSpec(
        name = mcpQualifiedToolName(nodeId, nodeName, remoteTool.name),
        description = "[远端节点: $nodeName] ${remoteTool.description.ifBlank { remoteTool.name }}",
        parameters = remoteTool.inputSchema,
    )

    override fun prepareWrite(call: ToolCall): PreparedWrite? {
        if (remoteTool.name != "pc_write_file") return null
        val path = call.arguments["path"] as? String ?: error("missing path")
        SoulPersonaPolicy.checkPath(path)
        val content = call.arguments["content"] as? String ?: error("missing content")
        require(content.toByteArray().size <= 256 * 1024) { "content is too large" }
        val result = client.callTool("rurea_file_approval_base", mapOf("path" to path, "content" to content))
        check(result.status == ToolStatus.OK) { "电脑节点无法校验文件版本，请更新节点：" + result.content.take(180) }
        val base = mcpJson.parseToJsonElement(result.content).jsonObject
        val version = requireNotNull(base.str("version"))
        require(version == "missing" || version.matches(Regex("[a-f0-9]{64}"))) { "invalid file version" }
        val preview = if ("lines" in base || "note" in base) {
            val note = base.str("note")?.take(100)?.takeIf(String::isNotEmpty)
            val lines = (base["lines"] as? JsonArray).orEmpty().take(12).map {
                val row = it.jsonObject
                ChangeLine(requireNotNull(row.str("kind")).also { kind -> require(kind in setOf("add", "del", "ctx")) }, row.str("text").orEmpty())
            }
            FileChangePreview(path, base.str("added")?.toIntOrNull(), base.str("removed")?.toIntOrNull(), lines, note)
        } else previewWrite(path, FileBase(version, requireNotNull(base.str("before")).toByteArray(), version != "missing"), base.str("after") ?: content, false)
        return PreparedWrite(version, preview) {
            client.callTool(remoteTool.name, mapOf("path" to path, "content" to content, "expectedVersion" to version))
        }
    }

    override fun execute(call: ToolCall): ToolOutput =
        client.callTool(remoteTool.name, call.arguments)
}

private const val MAX_QUALIFIED_TOOL_NAME_LEN = 64
private val LOOPBACK_HOSTS = setOf("localhost", "127.0.0.1", "::1")
private val MDNS_LOCAL_REGEX = Regex("^[a-z0-9-]+(\\.[a-z0-9-]+)*\\.local$")
private val STRIPPED_SCHEMA_KEYS = setOf("\$schema", "additionalProperties", "\$id")
private val mcpJson = Json {
    ignoreUnknownKeys = true
    isLenient = true
}

private fun isPrivateIpv4(host: String): Boolean {
    val parts = host.split('.')
    if (parts.size != 4) return false
    val octets = parts.map { it.toIntOrNull() ?: return false }
    if (octets.any { it !in 0..255 }) return false
    val (a, b) = octets[0] to octets[1]
    return when {
        a == 10 -> true
        a == 172 && b in 16..31 -> true
        a == 192 && b == 168 -> true
        a == 100 && b in 64..127 -> true // Tailscale / CGNAT
        a == 169 && b == 254 -> true // link-local / direct USB tethering
        a == 127 -> true
        else -> false
    }
}

private fun sha256Hex(value: String): String {
    val bytes = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
    return bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
}

private fun parseObject(raw: String): JsonObject? = try {
    mcpJson.parseToJsonElement(raw) as? JsonObject
} catch (_: Exception) {
    null
}

private fun parseRemoteTool(obj: JsonObject): McpRemoteTool? {
    val name = obj.str("name")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val description = obj.str("description")?.trim().orEmpty()
    val inputSchema = normalizeMcpInputSchema(obj["inputSchema"] as? JsonObject)
    val annotations = obj["annotations"] as? JsonObject
    return McpRemoteTool(
        name = name,
        description = description,
        inputSchema = inputSchema,
        readOnlyHint = annotations?.bool("readOnlyHint") ?: false,
        destructiveHint = annotations?.bool("destructiveHint") ?: false,
        idempotentHint = annotations?.bool("idempotentHint") ?: false,
        openWorldHint = annotations?.bool("openWorldHint") ?: false,
    )
}

private fun formatToolResultPayload(resultObj: JsonObject): String {
    val content = resultObj["content"] as? JsonArray
    val chunks = mutableListOf<String>()
    if (content != null) {
        for (elem in content) {
            val item = elem as? JsonObject ?: continue
            when (item.str("type")?.lowercase()) {
                "text" -> item.str("text")?.takeIf { it.isNotEmpty() }?.let { chunks += it }
                "image" -> {
                    val mime = item.str("mimeType") ?: "image"
                    chunks += "[image: $mime]"
                }
                "audio" -> {
                    val mime = item.str("mimeType") ?: "audio"
                    chunks += "[audio: $mime]"
                }
                "resource" -> {
                    val res = item["resource"] as? JsonObject
                    val resText = res?.str("text")?.takeIf { it.isNotBlank() }
                    val uri = res?.str("uri") ?: item.str("uri") ?: "unknown"
                    chunks += resText ?: "[resource: $uri]"
                }
                "resource_link" -> {
                    val uri = item.str("uri") ?: item.str("name") ?: "resource"
                    chunks += "[resource: $uri]"
                }
                else -> item.str("text")?.takeIf { it.isNotBlank() }?.let { chunks += it }
            }
        }
    }
    if (chunks.isNotEmpty()) return chunks.joinToString("\n\n")
    val structured = resultObj["structuredContent"]
    if (structured != null && structured !is JsonNull) return structured.toString()
    return ""
}

private fun clipToolOutput(text: String): String =
    if (text.length <= StreamableHttpMcpClient.MAX_TOOL_OUTPUT_CHARS) {
        text
    } else {
        text.take(StreamableHttpMcpClient.MAX_TOOL_OUTPUT_CHARS) +
            "\n…[truncated ${text.length - StreamableHttpMcpClient.MAX_TOOL_OUTPUT_CHARS} chars]"
    }

private fun sanitizeSchemaObject(obj: JsonObject): Map<String, Any?> {
    val out = linkedMapOf<String, Any?>()
    for ((k, v) in obj.entries) {
        if (k in STRIPPED_SCHEMA_KEYS) continue
        out[k] = sanitizeSchemaElement(v)
    }
    return out
}

private fun sanitizeSchemaElement(elem: JsonElement): Any? = when (elem) {
    is JsonNull -> null
    is JsonPrimitive -> when {
        elem.isString -> elem.content
        elem.booleanOrNull != null -> elem.booleanOrNull
        elem.longOrNull != null -> elem.longOrNull
        elem.doubleOrNull != null -> elem.doubleOrNull
        else -> elem.content
    }
    is JsonObject -> sanitizeSchemaObject(elem)
    is JsonArray -> elem.map { sanitizeSchemaElement(it) }
}

private fun Any?.toJsonElement(): JsonElement = when (this) {
    null -> JsonNull
    is JsonElement -> this
    is String -> JsonPrimitive(this)
    is Boolean -> JsonPrimitive(this)
    is Int -> JsonPrimitive(this)
    is Long -> JsonPrimitive(this)
    is Double -> JsonPrimitive(this)
    is Float -> JsonPrimitive(this)
    is Number -> JsonPrimitive(this.toString())
    is Map<*, *> -> buildJsonObject {
        for ((key, value) in this@toJsonElement) {
            put(key.toString(), value.toJsonElement())
        }
    }
    is Iterable<*> -> buildJsonArray { for (value in this@toJsonElement) add(value.toJsonElement()) }
    is Array<*> -> buildJsonArray { for (value in this@toJsonElement) add(value.toJsonElement()) }
    else -> JsonPrimitive(this.toString())
}

private fun JsonObject.str(name: String): String? =
    (this[name] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.bool(name: String): Boolean? =
    (this[name] as? JsonPrimitive)?.booleanOrNull
