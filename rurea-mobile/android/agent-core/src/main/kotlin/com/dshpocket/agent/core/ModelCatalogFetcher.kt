package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Fetches available chat models from OpenAI-compatible, OpenAI Responses,
 * Anthropic, or Gemini `/models` endpoints without following redirects or
 * leaking API keys into URLs or error text.
 */
object ModelCatalogFetcher {
    private const val MAX_MODELS = 300
    private val json = Json { ignoreUnknownKeys = true }

    private val NON_CHAT_PREFIXES = listOf(
        "text-embedding",
        "embedding-",
        "embeddings",
        "whisper-",
        "tts-",
        "dall-e",
        "gpt-image-",
        "-image-",
        "omni-moderation",
        "text-moderation",
        "moderation-",
        "babbage-",
        "davinci-",
        "rerank",
        "bge-",
        "imagen-",
        "veo-",
        "aqa",
        "text-bison",
        "embedding-gecko",
    )

    private val FORBIDDEN_CUSTOM_HEADERS = setOf(
        "authorization",
        "x-api-key",
        "x-goog-api-key",
        "host",
        "content-length",
        "transfer-encoding",
        "connection",
    )

    data class Item(
        val id: String,
        val displayName: String? = null,
    )

    data class Result(
        val ok: Boolean,
        val models: List<Item>,
        val latencyMs: Long,
        val errorCode: String? = null,
        val message: String? = null,
    )

    fun parseCustomHeaders(raw: String?): Map<String, String> {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty()) return emptyMap()
        val parsed = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
            ?: throw IllegalArgumentException("自定义请求头必须是 JSON 对象")
        require(parsed.size <= 8) { "自定义请求头最多支持 8 项" }
        val result = linkedMapOf<String, String>()
        for ((key, value) in parsed) {
            val k = key.trim()
            val v = (value as? JsonPrimitive)?.contentOrNull?.trim()
                ?: throw IllegalArgumentException("请求头值必须为字符串")
            require(k.isNotEmpty() && k.length <= 64 && k.matches(Regex("[A-Za-z0-9_-]+"))) {
                "请求头名称格式无效"
            }
            require(k.lowercase() !in FORBIDDEN_CUSTOM_HEADERS) {
                "不允许覆盖鉴权或底层传输请求头：$k"
            }
            require(v.length <= 1024 && v.all { it.code in 32..126 }) {
                "请求头值只能包含可见 ASCII 字符"
            }
            result[k] = v
        }
        return result
    }

    fun endpoint(protocol: ModelProtocol, baseUrl: String): String {
        val base = baseUrl.trim().trimEnd('/')
        return when (protocol) {
            ModelProtocol.OPENAI_COMPAT, ModelProtocol.OPENAI_RESPONSES ->
                if (base.endsWith("/models")) base else "$base/models"
            ModelProtocol.ANTHROPIC -> when {
                base.endsWith("/models") -> base
                base.endsWith("/v1") -> "$base/models"
                else -> "$base/v1/models"
            }
            ModelProtocol.GEMINI -> {
                val root = if (base.endsWith("/v1beta") || base.endsWith("/v1")) base else "$base/v1beta"
                "$root/models?pageSize=100"
            }
        }
    }

    fun fetch(
        protocol: ModelProtocol,
        baseUrl: String,
        apiKey: String,
        customHeaders: Map<String, String> = emptyMap(),
        transport: HttpTransport = UrlConnectionTransport(timeoutCapMs = 12_000),
    ): Result {
        val started = System.currentTimeMillis()
        val elapsed = { (System.currentTimeMillis() - started).coerceAtLeast(1L) }
        val cleanUrl = baseUrl.trim()
        val cleanKey = apiKey.trim()
        if (cleanUrl.isEmpty() || !modelBaseUrlAllowed(cleanUrl)) {
            return Result(false, emptyList(), elapsed(), "insecure-base-url", "服务地址必须使用 HTTPS")
        }
        if (cleanKey.isEmpty()) {
            return Result(false, emptyList(), elapsed(), "missing-key", "请先填写 API Key")
        }
        val headers = linkedMapOf<String, String>()
        for ((k, v) in customHeaders) {
            if (k.lowercase() !in FORBIDDEN_CUSTOM_HEADERS) headers[k] = v
        }
        headers["Accept"] = "application/json"
        when (protocol) {
            ModelProtocol.OPENAI_COMPAT, ModelProtocol.OPENAI_RESPONSES ->
                headers["Authorization"] = "Bearer $cleanKey"
            ModelProtocol.ANTHROPIC -> {
                headers["x-api-key"] = cleanKey
                headers["anthropic-version"] = "2023-06-01"
            }
            ModelProtocol.GEMINI ->
                headers["x-goog-api-key"] = cleanKey
        }
        val response = try {
            transport.get(
                HttpGetRequest(
                    url = endpoint(protocol, cleanUrl),
                    headers = headers,
                    connectTimeoutMs = 10_000,
                    readTimeoutMs = 12_000,
                    maxBytes = 1024 * 1024,
                ),
            )
        } catch (error: Exception) {
            val detail = redact(error.message ?: error.javaClass.simpleName, cleanKey)
            return Result(false, emptyList(), elapsed(), "model-transport", detail.take(240))
        }
        if (response.status !in 200..299) {
            val detail = redact(response.body, cleanKey).replace(Regex("\\s+"), " ").trim().take(240)
            return Result(
                false,
                emptyList(),
                elapsed(),
                "http-${response.status}",
                detail.ifBlank { "拉取模型列表失败（HTTP ${response.status}）" },
            )
        }
        val items = parseModels(protocol, response.body)
        if (items.isEmpty()) {
            return Result(false, emptyList(), elapsed(), "empty-catalog", "服务商未返回可用对话模型，可手动填写模型名")
        }
        return Result(true, items, elapsed())
    }

    internal fun parseModels(protocol: ModelProtocol, body: String): List<Item> {
        val root = runCatching { json.parseToJsonElement(body) }.getOrNull() ?: return emptyList()
        val array: JsonArray = when (root) {
            is JsonArray -> root
            is JsonObject -> when {
                protocol == ModelProtocol.GEMINI && root["models"] is JsonArray -> root["models"] as JsonArray
                root["data"] is JsonArray -> root["data"] as JsonArray
                root["models"] is JsonArray -> root["models"] as JsonArray
                else -> return emptyList()
            }
            else -> return emptyList()
        }
        val seen = linkedSetOf<String>()
        val result = mutableListOf<Item>()
        for (element in array) {
            if (result.size >= MAX_MODELS) break
            val obj = element as? JsonObject ?: continue
            if (protocol == ModelProtocol.GEMINI) {
                val methods = obj["supportedGenerationMethods"] as? JsonArray
                if (methods != null && methods.none { (it as? JsonPrimitive)?.contentOrNull == "generateContent" }) {
                    continue
                }
            }
            val rawId = (obj["id"] as? JsonPrimitive)?.contentOrNull
                ?: (obj["name"] as? JsonPrimitive)?.contentOrNull
                ?: continue
            val cleanId = rawId.trim().removePrefix("models/").trim()
            if (cleanId.isEmpty() || cleanId.length > 160 || cleanId.any(Char::isISOControl)) continue
            if (!isLikelyChatModel(cleanId)) continue
            if (!seen.add(cleanId)) continue
            val display = ((obj["display_name"] as? JsonPrimitive)?.contentOrNull
                ?: (obj["displayName"] as? JsonPrimitive)?.contentOrNull)
                ?.trim()
                ?.takeIf { it.isNotEmpty() && it != cleanId }
            result += Item(cleanId, display)
        }
        return result
    }

    internal fun isLikelyChatModel(modelId: String): Boolean {
        val tail = modelId.lowercase().substringAfterLast('/')
        if (NON_CHAT_PREFIXES.any { tail.startsWith(it) }) return false
        if ("embedding" in tail || "whisper" in tail || "moderation" in tail || "tts-" in tail) return false
        return true
    }

    private fun redact(value: String, key: String): String =
        if (key.isBlank()) value else value.replace(key, "[redacted]")
}
