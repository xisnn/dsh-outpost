package com.dshpocket.agent

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.dshpocket.agent.core.McpDiscoveryResult
import com.dshpocket.agent.core.McpNodeConfig
import com.dshpocket.agent.core.McpRemoteTool
import com.dshpocket.agent.core.StorageMigrator
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.mcpEndpointAllowed
import com.dshpocket.agent.core.validateMcpHeaders
import com.dshpocket.agent.core.mcpQualifiedToolName
import com.dshpocket.agent.core.resolveMcpToolRisk
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Persists remote MCP node configs & cached discovered tools atomically under
 * `agent-mcp-nodes.json`, with optional per-node Bearer tokens encrypted in
 * Android Keystore AES/GCM (`dsh.agent.mcp.key.v1`). Plaintext tokens are
 * never returned to JS; changing a node's endpoint trust boundary clears any
 * previous credential and cached tools.
 */
class AgentMcpStore(context: Context) {
    data class ActiveNodeBinding(
        val config: McpNodeConfig,
        val tools: List<McpRemoteTool>,
    )

    private val app = context.applicationContext
    private val file = File(app.filesDir, NODES_FILE)
    private val prefs = app.getSharedPreferences(SECRETS_PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun listJson(): JSONArray {
        val state = loadNodes()
        return JSONArray().apply {
            for (node in state) {
                put(toPublicJson(node))
            }
        }
    }

    @Synchronized
    fun summaryJson(): JSONObject {
        val nodes = loadNodes()
        var enabledNodes = 0
        var onlineNodes = 0
        var activeToolCount = 0
        val seenNames = HashSet<String>()
        for (node in nodes) {
            if (!node.enabled) continue
            enabledNodes += 1
            if (node.lastStatus == "online") onlineNodes += 1
            if (!mcpEndpointAllowed(node.url, node.allowLanHttp)) continue
            val remaining = MAX_ACTIVE_REMOTE_TOOLS - activeToolCount
            if (remaining <= 0) continue
            for (tool in node.tools) {
                if (activeToolCount >= MAX_ACTIVE_REMOTE_TOOLS) break
                val qname = mcpQualifiedToolName(node.id, node.name, tool.name)
                if (seenNames.add(qname)) {
                    activeToolCount += 1
                }
            }
        }
        return JSONObject()
            .put("totalNodes", nodes.size)
            .put("enabledNodes", enabledNodes)
            .put("onlineNodes", onlineNodes)
            .put("activeToolCount", activeToolCount)
    }

    @Synchronized
    fun saveNode(
        id: String?,
        name: String,
        url: String,
        authToken: String?,
        clearToken: Boolean,
        headersJson: String?,
        enabled: Boolean,
        allowLanHttp: Boolean,
        allowAutonomousRead: Boolean,
    ): JSONObject {
        val cleanName = name.trim()
        require(cleanName.isNotEmpty() && cleanName.length <= MAX_NAME_CHARS) {
            "节点名称需为 1-$MAX_NAME_CHARS 个字符"
        }
        val nodes = loadNodes().toMutableList()
        val editId = id?.trim()?.takeIf { it.isNotEmpty() }
        val existingIndex = if (editId != null) nodes.indexOfFirst { it.id == editId } else -1
        if (editId != null && existingIndex < 0) {
            throw IllegalArgumentException("未找到指定的 MCP 节点")
        }
        if (existingIndex < 0 && nodes.size >= MAX_NODES) {
            throw IllegalArgumentException("最多可配置 $MAX_NODES 个 MCP 节点")
        }

        val now = System.currentTimeMillis()
        val nodeId = if (existingIndex >= 0) nodes[existingIndex].id else "mcp-" + UUID.randomUUID().toString().take(8)
        val prev = if (existingIndex >= 0) nodes[existingIndex] else null
        val cleanUrl = url.trim().ifEmpty { prev?.url.orEmpty() }
        require(mcpEndpointAllowed(cleanUrl, allowLanHttp)) {
            "MCP 地址仅支持 HTTPS，或开启局域网开关后的内网/本机 HTTP"
        }
        val sameEndpoint = prev != null && prev.url == cleanUrl
        val previous = if (sameEndpoint) credentials(prev!!) else Credentials()
        val token = authToken?.trim()?.takeIf { it.isNotEmpty() } ?: previous.token?.takeUnless { clearToken }
        require(token == null || (token.length <= 4096 && token.all { it.code in 33..126 })) { "Bearer 凭据格式不正确" }
        val next = Credentials(token, headersJson?.let(::parseHeaders) ?: previous.headers)
        require(com.dshpocket.agent.core.mcpCredentialTransportAllowed(cleanUrl, token != null || next.headers.isNotEmpty())) { "使用服务凭据需要 HTTPS 或本机回环地址" }
        val credentialsChanged = !sameEndpoint || previous != next
        // Publish the endpoint and its new credential reference together in the atomic file rename.
        val secretRef = if (credentialsChanged) storeCredentials(next) else prev?.secretRef
        val keepCachedTools = sameEndpoint && !credentialsChanged
        val updated = StoredNode(
            id = nodeId,
            secretRef = secretRef,
            name = cleanName,
            url = cleanUrl,
            enabled = enabled,
            allowLanHttp = allowLanHttp,
            allowAutonomousRead = allowAutonomousRead,
            serverName = if (keepCachedTools) prev?.serverName else null,
            serverVersion = if (keepCachedTools) prev?.serverVersion else null,
            protocolVersion = if (keepCachedTools) prev?.protocolVersion else null,
            lastStatus = if (keepCachedTools) prev?.lastStatus ?: "idle" else "idle",
            lastError = if (keepCachedTools) prev?.lastError else null,
            lastLatencyMs = if (keepCachedTools) prev?.lastLatencyMs else null,
            lastSyncedAt = if (keepCachedTools) prev?.lastSyncedAt else null,
            createdAt = prev?.createdAt ?: now,
            updatedAt = now,
            tools = if (keepCachedTools) prev?.tools ?: emptyList() else emptyList(),
        )
        if (existingIndex >= 0) {
            nodes[existingIndex] = updated
        } else {
            nodes.add(0, updated)
        }
        try {
            saveNodes(nodes)
        } catch (error: Exception) {
            if (credentialsChanged && secretRef != null) prefs.edit().remove(secretRef).commit()
            throw error
        }
        if (credentialsChanged && prev != null) removeCredentials(prev)
        return toPublicJson(updated)
    }

    @Synchronized
    fun setEnabled(id: String, enabled: Boolean): JSONObject {
        val cleanId = id.trim()
        val nodes = loadNodes().toMutableList()
        val index = nodes.indexOfFirst { it.id == cleanId }
        if (index < 0) throw IllegalArgumentException("MCP_NODE_NOT_FOUND")
        val updated = nodes[index].copy(enabled = enabled, updatedAt = System.currentTimeMillis())
        nodes[index] = updated
        saveNodes(nodes)
        return toPublicJson(updated)
    }

    @Synchronized
    fun deleteNode(id: String): Boolean {
        val cleanId = id.trim()
        val nodes = loadNodes().toMutableList()
        val removed = nodes.firstOrNull { it.id == cleanId } ?: return false
        saveNodes(nodes - removed)
        removeCredentials(removed)
        return true
    }

    @Synchronized
    fun resolveNodeConfig(id: String): McpNodeConfig? {
        val cleanId = id.trim()
        val node = loadNodes().firstOrNull { it.id == cleanId } ?: return null
        val secrets = credentials(node)
        return McpNodeConfig(
            id = node.id,
            name = node.name,
            url = node.url,
            authToken = secrets.token,
            customHeaders = secrets.headers,
            enabled = node.enabled,
            allowLanHttp = node.allowLanHttp,
            allowAutonomousRead = node.allowAutonomousRead,
        )
    }

    @Synchronized
    fun getPublicNodeJson(id: String): JSONObject? {
        val cleanId = id.trim()
        return loadNodes().firstOrNull { it.id == cleanId }?.let { toPublicJson(it) }
    }

    @Synchronized
    fun recordDiscovery(expected: McpNodeConfig, result: McpDiscoveryResult, persist: Boolean = true): JSONObject {
        check(resolveNodeConfig(expected.id) == expected) { "服务配置已变更，请重新测试" }
        val nodes = loadNodes().toMutableList()
        val index = nodes.indexOfFirst { it.id == expected.id }
        val prev = nodes[index]
        val now = System.currentTimeMillis()
        val updated = if (result.ok) {
            prev.copy(
                serverName = result.serverName ?: prev.serverName,
                serverVersion = result.serverVersion ?: prev.serverVersion,
                protocolVersion = result.protocolVersion ?: prev.protocolVersion,
                lastStatus = "online",
                lastError = null,
                lastLatencyMs = result.latencyMs,
                lastSyncedAt = now,
                updatedAt = now,
                tools = result.tools,
            )
        } else {
            prev.copy(
                lastStatus = "error",
                lastError = result.message?.take(300) ?: result.errorCode ?: "mcp-error",
                lastLatencyMs = result.latencyMs,
                lastSyncedAt = now,
                updatedAt = now,
            )
        }
        if (persist) {
            nodes[index] = updated
            saveNodes(nodes)
        }
        return toPublicJson(updated)
    }

    @Synchronized
    fun activeNodeBindings(): List<ActiveNodeBinding> {
        val nodes = loadNodes()
        val bindings = mutableListOf<ActiveNodeBinding>()
        for (node in nodes) {
            if (!node.enabled || node.tools.isEmpty()) continue
            if (!mcpEndpointAllowed(node.url, node.allowLanHttp)) continue
            val secrets = credentials(node)
            bindings += ActiveNodeBinding(
                config = McpNodeConfig(
                    id = node.id,
                    name = node.name,
                    url = node.url,
                    authToken = secrets.token,
                    customHeaders = secrets.headers,
                    enabled = true,
                    allowLanHttp = node.allowLanHttp,
                    allowAutonomousRead = node.allowAutonomousRead,
                ),
                tools = node.tools,
            )
        }
        return bindings
    }

    @Synchronized
    fun isCurrent(config: McpNodeConfig, tool: McpRemoteTool): Boolean {
        val node = loadNodes().firstOrNull { it.id == config.id } ?: return false
        return node.enabled && tool in node.tools && resolveNodeConfig(node.id) == config
    }

    private val logFile = File(app.noBackupFilesDir, "mcp-call-log.json")

    @Synchronized
    fun listCalls(): JSONArray = if (logFile.exists()) JSONArray(logFile.readText()) else JSONArray()

    @Synchronized
    fun recordCall(service: String, tool: String, status: String, durationMs: Long?) {
        val row = JSONObject().put("time", System.currentTimeMillis()).put("service", service)
            .put("tool", tool).put("status", status).put("durationMs", durationMs)
        val previous = listCalls()
        val next = JSONArray().put(row)
        for (i in 0 until minOf(previous.length(), 199)) next.put(previous.getJSONObject(i))
        StorageMigrator.atomicWriteBytes(logFile.toPath(), next.toString().toByteArray(), ".mcp-log-")
    }

    private data class StoredNode(
        val secretRef: String?,
        val id: String,
        val name: String,
        val url: String,
        val enabled: Boolean,
        val allowLanHttp: Boolean,
        val allowAutonomousRead: Boolean,
        val serverName: String?,
        val serverVersion: String?,
        val protocolVersion: String?,
        val lastStatus: String,
        val lastError: String?,
        val lastLatencyMs: Long?,
        val lastSyncedAt: Long?,
        val createdAt: Long,
        val updatedAt: Long,
        val tools: List<McpRemoteTool>,
    )

    private fun toPublicJson(node: StoredNode): JSONObject {
        val secrets = credentials(node)
        val toolsArr = JSONArray().apply {
            for (tool in node.tools) {
                val risk = resolveMcpToolRisk(tool, node.allowAutonomousRead)
                val qname = mcpQualifiedToolName(node.id, node.name, tool.name)
                put(
                    JSONObject()
                        .put("name", tool.name)
                        .put("qualifiedName", qname)
                        .put("description", tool.description)
                        .put("risk", risk.name.lowercase())
                        .put("readOnlyHint", tool.readOnlyHint)
                        .put("destructiveHint", tool.destructiveHint)
                        .put("idempotentHint", tool.idempotentHint)
                        .put("openWorldHint", tool.openWorldHint)
                        .put("inputSchema", mapToJsonObject(tool.inputSchema)),
                )
            }
        }
        return JSONObject()
            .put("id", node.id)
            .put("name", node.name)
            .put("url", node.url.substringBefore('?'))
            .put("hasUrlQuery", '?' in node.url)
            .put("enabled", node.enabled)
            .put("allowLanHttp", node.allowLanHttp)
            .put("allowAutonomousRead", node.allowAutonomousRead)
            .put("hasAuthToken", secrets.token != null)
            .put("hasCustomHeaders", secrets.headers.isNotEmpty())
            .put("serverName", node.serverName ?: JSONObject.NULL)
            .put("serverVersion", node.serverVersion ?: JSONObject.NULL)
            .put("protocolVersion", node.protocolVersion ?: JSONObject.NULL)
            .put("lastStatus", node.lastStatus)
            .put("lastError", node.lastError ?: JSONObject.NULL)
            .put("lastLatencyMs", node.lastLatencyMs ?: JSONObject.NULL)
            .put("lastSyncedAt", node.lastSyncedAt ?: JSONObject.NULL)
            .put("createdAt", node.createdAt)
            .put("updatedAt", node.updatedAt)
            .put("tools", toolsArr)
    }

    private fun loadNodes(): List<StoredNode> {
        if (!file.isFile) return emptyList()
        val parsed = try {
            JSONObject(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            StorageMigrator.quarantineCorruptFile(file.toPath())
            return emptyList()
        }
        val rawArr = parsed.optJSONArray("nodes") ?: return emptyList()
        val result = mutableListOf<StoredNode>()
        for (i in 0 until rawArr.length()) {
            val obj = rawArr.optJSONObject(i) ?: continue
            parseStoredNode(obj)?.let { result += it }
        }
        return result
    }

    private fun saveNodes(nodes: List<StoredNode>) {
        val arr = JSONArray()
        for (node in nodes) {
            val toolsArr = JSONArray().apply {
                for (tool in node.tools) {
                    put(
                        JSONObject()
                            .put("name", tool.name)
                            .put("description", tool.description)
                            .put("readOnlyHint", tool.readOnlyHint)
                            .put("destructiveHint", tool.destructiveHint)
                            .put("idempotentHint", tool.idempotentHint)
                            .put("openWorldHint", tool.openWorldHint)
                            .put("inputSchema", mapToJsonObject(tool.inputSchema)),
                    )
                }
            }
            arr.put(
                JSONObject()
                    .put("id", node.id)
                    .put("secretRef", node.secretRef)
                    .put("name", node.name)
                    .put("urlCipher", encrypt(node.url))
                    .put("enabled", node.enabled)
                    .put("allowLanHttp", node.allowLanHttp)
                    .put("allowAutonomousRead", node.allowAutonomousRead)
                    .put("serverName", node.serverName ?: JSONObject.NULL)
                    .put("serverVersion", node.serverVersion ?: JSONObject.NULL)
                    .put("protocolVersion", node.protocolVersion ?: JSONObject.NULL)
                    .put("lastStatus", node.lastStatus)
                    .put("lastError", node.lastError ?: JSONObject.NULL)
                    .put("lastLatencyMs", node.lastLatencyMs ?: JSONObject.NULL)
                    .put("lastSyncedAt", node.lastSyncedAt ?: JSONObject.NULL)
                    .put("createdAt", node.createdAt)
                    .put("updatedAt", node.updatedAt)
                    .put("tools", toolsArr),
            )
        }
        val payload = JSONObject()
            .put("version", StorageMigrator.CURRENT_SCHEMA_VERSION)
            .put("nodes", arr)
        StorageMigrator.atomicWriteBytes(
            target = file.toPath(),
            bytes = payload.toString().toByteArray(Charsets.UTF_8),
            tempPrefix = ".agent-mcp-",
        )
    }

    private fun parseStoredNode(obj: JSONObject): StoredNode? {
        val id = obj.optString("id").trim().takeIf { it.isNotEmpty() } ?: return null
        val name = obj.optString("name").trim().takeIf { it.isNotEmpty() } ?: return null
        val cipherUrl = obj.optNullableString("urlCipher")
        val url = if (cipherUrl != null) decrypt(cipherUrl) else obj.optString("url").trim()
        if (url.isBlank()) return null
        val toolsArr = obj.optJSONArray("tools")
        val tools = mutableListOf<McpRemoteTool>()
        if (toolsArr != null) {
            for (i in 0 until toolsArr.length()) {
                val t = toolsArr.optJSONObject(i) ?: continue
                val tName = t.optString("name").trim().takeIf { it.isNotEmpty() } ?: continue
                val schemaMap = jsonObjectToPlainMap(t.optJSONObject("inputSchema"))
                tools += McpRemoteTool(
                    name = tName,
                    description = t.optString("description"),
                    inputSchema = if (schemaMap.isEmpty()) com.dshpocket.agent.core.defaultMcpInputSchema() else schemaMap,
                    readOnlyHint = t.optBoolean("readOnlyHint", false),
                    destructiveHint = t.optBoolean("destructiveHint", false),
                    idempotentHint = t.optBoolean("idempotentHint", false),
                    openWorldHint = t.optBoolean("openWorldHint", false),
                )
            }
        }
        val now = System.currentTimeMillis()
        return StoredNode(
            secretRef = obj.optNullableString("secretRef"),
            id = id,
            name = name,
            url = url,
            enabled = obj.optBoolean("enabled", true),
            allowLanHttp = obj.optBoolean("allowLanHttp", false),
            allowAutonomousRead = obj.optBoolean("allowAutonomousRead", false),
            serverName = obj.optNullableString("serverName"),
            serverVersion = obj.optNullableString("serverVersion"),
            protocolVersion = obj.optNullableString("protocolVersion"),
            lastStatus = obj.optString("lastStatus", "idle").ifBlank { "idle" },
            lastError = obj.optNullableString("lastError"),
            lastLatencyMs = if (obj.has("lastLatencyMs") && !obj.isNull("lastLatencyMs")) obj.optLong("lastLatencyMs") else null,
            lastSyncedAt = if (obj.has("lastSyncedAt") && !obj.isNull("lastSyncedAt")) obj.optLong("lastSyncedAt") else null,
            createdAt = obj.optLong("createdAt", now),
            updatedAt = obj.optLong("updatedAt", now),
            tools = tools,
        )
    }

    private fun JSONObject.optNullableString(key: String): String? {
        if (!has(key) || isNull(key)) return null
        return optString(key).takeIf { it.isNotBlank() }
    }

    private fun mapToJsonObject(map: Map<String, Any?>): JSONObject {
        val out = JSONObject()
        for ((k, v) in map) {
            out.put(k, anyToOrgJson(v))
        }
        return out
    }

    private fun anyToOrgJson(value: Any?): Any = when (value) {
        null -> JSONObject.NULL
        is JSONObject, is JSONArray, is String, is Boolean, is Int, is Long -> value
        is Double -> if (value.isFinite()) value else 0.0
        is Float -> if (value.isFinite()) value.toDouble() else 0.0
        is Number -> value.toDouble()
        is Map<*, *> -> JSONObject().apply {
            for ((k, v) in value) {
                put(k.toString(), anyToOrgJson(v))
            }
        }
        is Iterable<*> -> JSONArray().apply {
            for (item in value) put(anyToOrgJson(item))
        }
        is Array<*> -> JSONArray().apply {
            for (item in value) put(anyToOrgJson(item))
        }
        else -> value.toString()
    }

    private fun jsonObjectToPlainMap(obj: JSONObject?): Map<String, Any?> {
        if (obj == null) return emptyMap()
        val out = linkedMapOf<String, Any?>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            out[key] = orgJsonToPlainValue(obj.opt(key))
        }
        return out
    }

    private fun orgJsonToPlainValue(value: Any?): Any? = when (value) {
        null, JSONObject.NULL -> null
        is JSONObject -> jsonObjectToPlainMap(value)
        is JSONArray -> (0 until value.length()).map { idx -> orgJsonToPlainValue(value.opt(idx)) }
        else -> value
    }

    private data class Credentials(val token: String? = null, val headers: Map<String, String> = emptyMap())

    private fun parseHeaders(raw: String): Map<String, String> {
        require(raw.length <= 8192) { "请求头过长" }
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: error("请填写请求头 JSON 对象")
        val headers = obj.keys().asSequence().associateWith { name ->
            obj.opt(name) as? String ?: error("请求头的值须为字符串")
        }
        validateMcpHeaders(headers)
        return headers
    }

    internal fun searchExclusions(): List<SearchExclusion> = prefs.all.mapNotNull { (key, value) ->
        if (value !is String || !(key.startsWith("token_") || key.startsWith("bundle_"))) return@mapNotNull null
        SearchExclusion(value) {
            val clear = decrypt(value)
            if (key.startsWith("token_")) listOf(clear) else JSONObject(clear).let { obj ->
                listOfNotNull(obj.optNullableString("token")) + parseHeaders(obj.getJSONObject("headers").toString()).values
            }
        }
    }

    private fun credentials(node: StoredNode): Credentials {
        val ref = node.secretRef
        if (ref == null) {
            val legacy = prefs.getString("token_" + node.id, null) ?: return Credentials()
            return Credentials(decrypt(legacy))
        }
        val raw = prefs.getString(ref, null) ?: error("服务凭据不可用")
        val obj = JSONObject(decrypt(raw))
        return Credentials(obj.optNullableString("token"), parseHeaders(obj.getJSONObject("headers").toString()))
    }

    private fun storeCredentials(value: Credentials): String {
        val ref = "bundle_" + UUID.randomUUID()
        val json = JSONObject().put("token", value.token).put("headers", JSONObject(value.headers))
        check(prefs.edit().putString(ref, encrypt(json.toString())).commit()) { "无法保存服务凭据" }
        return ref
    }

    private fun removeCredentials(node: StoredNode) {
        prefs.edit().apply {
            remove("token_" + node.id)
            node.secretRef?.let { remove(it) }
        }.apply()
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val packed = ByteArray(cipher.iv.size + encrypted.size)
        cipher.iv.copyInto(packed, 0)
        encrypted.copyInto(packed, cipher.iv.size)
        return Base64.encodeToString(packed, Base64.NO_WRAP)
    }

    private fun decrypt(packed: String): String {
        val bytes = Base64.decode(packed, Base64.NO_WRAP)
        require(bytes.size > 12) { "invalid encrypted value" }
        val iv = bytes.copyOfRange(0, 12)
        val encrypted = bytes.copyOfRange(12, bytes.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(encrypted), Charsets.UTF_8)
    }

    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    companion object {
        const val NODES_FILE = "agent-mcp-nodes.json"
        const val MAX_NODES = 8
        const val MAX_ACTIVE_REMOTE_TOOLS = 40
        private const val MAX_NAME_CHARS = 40
        private const val SECRETS_PREFS = "outpost-agent-mcp-secrets"
        private const val KEY_ALIAS = "dsh.agent.mcp.key.v1"
    }
}
