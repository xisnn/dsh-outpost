package com.dshpocket.agent

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.dshpocket.agent.core.ArcQuickConfig
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AppAccessPolicy
import com.dshpocket.agent.core.ModelCatalogFetcher
import com.dshpocket.agent.core.ModelConfig
import com.dshpocket.agent.core.ModelProtocol
import com.dshpocket.agent.core.ModelWindowCatalog
import com.dshpocket.agent.core.StorageMigrator
import com.dshpocket.agent.core.ThinkingEffort
import com.dshpocket.agent.core.WebSearchConfig
import com.dshpocket.agent.core.WebSearchMode
import com.dshpocket.agent.core.WebSearchProvider
import com.dshpocket.agent.core.WebUrlPolicy
import com.dshpocket.agent.core.mcpEndpointAllowed
import com.dshpocket.agent.core.modelBaseUrlAllowed
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores cloud-model metadata and named multi-provider profiles atomically,
 * encrypting each API key in Android Keystore AES/GCM. Plaintext keys are never
 * returned back to JS; only [hasKey] booleans are exposed.
 */
class AgentSettingsStore private constructor(context: Context) {
    companion object {
        @Volatile private var shared: AgentSettingsStore? = null
        operator fun invoke(context: Context): AgentSettingsStore = shared ?: synchronized(this) {
            shared ?: AgentSettingsStore(context.applicationContext).also { shared = it }
        }
        private const val PREFS = "outpost-agent-model"
        private const val KEY_PROTOCOL = "protocol"
        private const val KEY_BASE_URL = "baseUrl"
        private const val KEY_MODEL = "model"
        private const val KEY_CIPHER = "apiKeyCipher"
        private const val KEY_ACTIVE_PROFILE_ID = "activeProfileId"
        private const val KEY_THINKING_EFFORT = "thinkingEffort"
        private const val KEY_APPROVAL_MODE = "approvalMode"
        private const val KEY_WECHAT_FILE_TRANSFER = "allowWeChatFileTransfer"
        private const val KEY_ACCESSIBILITY_REPAIR = "accessibilityRepair"
        private const val KEY_ACCESSIBILITY_EVER_AUTHORIZED = "accessibilityEverAuthorized"
        private val appAccessLock = Any()
        private const val KEY_AUTO_MUTE = "backgroundAutoMute"
        private const val KEY_BLOCKED_PACKAGES = "blockedPackages"
        private const val KEY_CONTEXT_WINDOW = "contextWindow"
        private const val KEY_MAX_STEPS = "cloudMaxSteps"
        private const val KEY_WEB_SEARCH_MODE = "webSearchMode"
        private const val KEY_WEB_SEARCH_PROVIDER = "webSearchProvider"
        private const val KEY_WEB_SEARCH_BASE_URL = "webSearchBaseUrl"
        private const val KEY_WEB_SEARCH_CIPHER = "webSearchApiKeyCipher"
        private const val KEY_WEB_SEARCH_ALLOW_LAN_HTTP = "webSearchAllowLanHttp"
        // R27.9.8 本机系统助手 MCP
        private const val KEY_ASSISTANT_ENABLED = "systemAssistantEnabled"
        private const val KEY_ASSISTANT_FOREGROUND_FALLBACK = "systemAssistantForegroundFallback"
        private const val KEY_ASSISTANT_CUSTOM_PACKAGE = "systemAssistantCustomPackage"
        private const val PROFILE_CIPHER_PREFIX = "profileCipher_"
        private const val KEY_ALIAS = "dsh.agent.model.key.v1"
        private const val PROFILES_FILE = "agent-model-profiles.json"
        private const val MAX_PROFILES = 12
    }

    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val profilesFile = File(app.filesDir, PROFILES_FILE)

    fun accessibilityRepairEnabled(): Boolean = prefs.getBoolean(KEY_ACCESSIBILITY_REPAIR, false)
    fun setAccessibilityRepairEnabled(value: Boolean) = prefs.edit().putBoolean(KEY_ACCESSIBILITY_REPAIR, value).commit()
    fun accessibilityEverAuthorized(): Boolean = prefs.getBoolean(KEY_ACCESSIBILITY_EVER_AUTHORIZED, false)
    fun setAccessibilityEverAuthorized(value: Boolean) = prefs.edit().putBoolean(KEY_ACCESSIBILITY_EVER_AUTHORIZED, value).commit()

    // ── R27.9.8 本机系统助手 MCP ────────────────────────────────
    /** 总开关。默认关闭 —— 涉及系统特权与家居控制，必须用户显式开启。 */
    fun systemAssistantEnabled(): Boolean =
        runCatching { prefs.getBoolean(KEY_ASSISTANT_ENABLED, false) }.getOrDefault(false)

    fun setSystemAssistantEnabled(value: Boolean): Boolean {
        check(prefs.edit().putBoolean(KEY_ASSISTANT_ENABLED, value).commit()) { "could not persist system assistant switch" }
        return systemAssistantEnabled()
    }

    /** 无后台副屏时是否允许在主屏执行。默认关闭 —— 静默是本功能的前提。 */
    fun systemAssistantForegroundFallback(): Boolean =
        runCatching { prefs.getBoolean(KEY_ASSISTANT_FOREGROUND_FALLBACK, false) }.getOrDefault(false)

    fun setSystemAssistantForegroundFallback(value: Boolean): Boolean {
        check(prefs.edit().putBoolean(KEY_ASSISTANT_FOREGROUND_FALLBACK, value).commit()) {
            "could not persist system assistant foreground fallback"
        }
        return systemAssistantForegroundFallback()
    }

    /** 自定义适配槽的包名；空表示不启用自定义槽。 */
    fun systemAssistantCustomPackage(): String =
        runCatching { prefs.getString(KEY_ASSISTANT_CUSTOM_PACKAGE, "").orEmpty().trim() }.getOrDefault("")

    fun setSystemAssistantCustomPackage(value: String): String {
        val packageName = value.trim()
        require(packageName.isEmpty() || Regex("^[A-Za-z][A-Za-z0-9_.]*$").matches(packageName)) { "invalid package name" }
        check(prefs.edit().putString(KEY_ASSISTANT_CUSTOM_PACKAGE, packageName).commit()) {
            "could not persist system assistant custom package"
        }
        return systemAssistantCustomPackage()
    }
    fun backgroundAutoMuteEnabled(): Boolean = prefs.getBoolean(KEY_AUTO_MUTE, true)
    fun setBackgroundAutoMuteEnabled(value: Boolean) = prefs.edit().putBoolean(KEY_AUTO_MUTE, value).commit()
    fun overlayDataConsent() = prefs.getBoolean("overlayDataConsent", false)
    fun confirmOverlayDataNotice() = prefs.edit().putBoolean("overlayDataConsent", true).apply()
    fun paused() = prefs.getBoolean("rureaPaused", false)
    fun setPaused(value: Boolean) = check(prefs.edit().putBoolean("rureaPaused", value).commit())
    fun arcQuickConfig() = prefs.getString("capsuleArc", null)?.let {
        runCatching { ArcQuickConfig.decode(it) }.getOrNull()
    } ?: ArcQuickConfig()

    fun saveArcQuickConfig(value: ArcQuickConfig) = prefs.edit().putString("capsuleArc", value.encode()).commit()

    fun capsuleVisible() = !paused() && capsuleEnabled()
    fun capsuleEnabled(): Boolean = prefs.getBoolean("floatingCapsule", false)
    fun setCapsuleEnabled(value: Boolean): Boolean = prefs.edit().putBoolean("floatingCapsule", value).commit()
    fun cloudMaxSteps(): Int = prefs.getInt(KEY_MAX_STEPS, 80).coerceIn(10, 200)
    fun stepSettings(): JSONObject = JSONObject().put("maxSteps", cloudMaxSteps())
    fun setCloudMaxSteps(value: Int): JSONObject {
        require(value in 10..200) { "step budget must be between 10 and 200" }
        check(prefs.edit().putInt(KEY_MAX_STEPS, value).commit()) { "could not persist step budget" }
        return stepSettings()
    }
    fun blockedPackages(): Set<String> = AppAccessPolicy.normalizeBlocked(prefs.getStringSet(KEY_BLOCKED_PACKAGES, emptySet()).orEmpty())
    internal fun ifAppAccessible(packageName: String, action: () -> Boolean): Boolean = synchronized(appAccessLock) {
        packageName !in blockedPackages() && action()
    }
    internal fun replaceBlocked(packages: Set<String>) = synchronized(appAccessLock) {
        check(prefs.edit().putStringSet(KEY_BLOCKED_PACKAGES, packages).commit()); PhoneScreenEvents.signal()
    }
    fun setPackageBlocked(packageName: String, blocked: Boolean): Boolean = synchronized(appAccessLock) {
        val pkg = AppAccessPolicy.normalize(packageName) ?: return false
        val next = blockedPackages().toMutableSet().apply { if (blocked) add(pkg) else remove(pkg) }
        return prefs.edit().putStringSet(KEY_BLOCKED_PACKAGES, next).commit().also { if (it) PhoneScreenEvents.signal() }
    }

    @Synchronized
    fun read(): JSONObject {
        val protocol = ModelProtocol.fromWire(prefs.getString(KEY_PROTOCOL, null))
            ?: ModelProtocol.OPENAI_COMPAT
        val cipherText = prefs.getString(KEY_CIPHER, null)
        val readable = cipherText != null && runCatching { decrypt(cipherText) }.isSuccess
        val currentModel = prefs.getString(KEY_MODEL, null) ?: ""
        val explicitWindow = prefs.getInt(KEY_CONTEXT_WINDOW, 0).takeIf { it >= ModelWindowCatalog.MIN_WINDOW }
        val effectiveWindow = ModelWindowCatalog.inferContextWindow(currentModel, explicitWindow)
        return JSONObject()
            .put("supported", true)
            .put("protocol", protocol.name)
            .put("baseUrl", prefs.getString(KEY_BASE_URL, null) ?: ModelConfig.defaultBaseUrl(protocol))
            .put("model", currentModel)
            .put("hasKey", readable)
            .put("activeProfileId", prefs.getString(KEY_ACTIVE_PROFILE_ID, null) ?: JSONObject.NULL)
            .put("thinkingEffort", thinkingEffort().name.lowercase())
            .put("approvalMode", approvalMode().name.lowercase())
            .put("allowWeChatFileTransfer", allowsWeChatFileTransfer())
            .put("webSearchMode", webSearchMode().name.lowercase())
            .put("contextWindow", effectiveWindow)
            .put("explicitContextWindow", explicitWindow ?: JSONObject.NULL)
            .put("maxSteps", cloudMaxSteps())
    }

    @Synchronized
    fun save(protocol: String, baseUrl: String, model: String, apiKey: String?): JSONObject {
        val parsed = ModelProtocol.fromWire(protocol) ?: ModelProtocol.OPENAI_COMPAT
        require(baseUrl.isNotBlank()) { "baseUrl required" }
        require(modelBaseUrlAllowed(baseUrl)) {
            "baseUrl must use HTTPS, or HTTP on loopback for local testing"
        }
        require(model.isNotBlank()) { "model required" }
        val cleanUrl = baseUrl.trim()
        val cleanModel = model.trim()
        val previousEndpoint = endpointIdentity(prefs.getString(KEY_BASE_URL, null))
        val edit = prefs.edit()
            .putString(KEY_PROTOCOL, parsed.name)
            .putString(KEY_BASE_URL, cleanUrl)
            .putString(KEY_MODEL, cleanModel)
        if (!apiKey.isNullOrBlank()) {
            edit.putString(KEY_CIPHER, encrypt(apiKey.trim()))
        } else if (previousEndpoint != endpointIdentity(cleanUrl)) {
            // Saving a different provider without a new key must not leave the
            // previous credential behind: modelConfig() would pair it with the new
            // endpoint and hand one operator's secret to another.
            edit.remove(KEY_CIPHER)
        }
        check(edit.commit()) { "could not persist model settings" }
        syncLegacyIntoActiveProfileLocked(parsed, cleanUrl, cleanModel, prefs.getString(KEY_CIPHER, null))
        return read()
    }

    @Synchronized
    fun thinkingEffort(): ThinkingEffort =
        ThinkingEffort.fromWire(prefs.getString(KEY_THINKING_EFFORT, "auto"))

    @Synchronized
    fun setThinkingEffort(effort: String): JSONObject {
        val parsed = ThinkingEffort.fromWire(effort)
        check(prefs.edit().putString(KEY_THINKING_EFFORT, parsed.name.lowercase()).commit()) {
            "could not persist thinking effort"
        }
        val activeId = prefs.getString(KEY_ACTIVE_PROFILE_ID, null)
        if (!activeId.isNullOrBlank()) {
            val profiles = loadAndMigrateProfilesLocked().toMutableList()
            val idx = profiles.indexOfFirst { it.optString("id") == activeId }
            if (idx >= 0) {
                profiles[idx] = JSONObject(profiles[idx].toString())
                    .put("thinkingEffort", parsed.name.lowercase())
                    .put("updatedAt", System.currentTimeMillis())
                writeProfilesLocked(profiles)
            }
        }
        return listProfiles()
    }

    @Synchronized
    fun approvalMode(): ActionSafetyPolicy.ApprovalMode =
        ActionSafetyPolicy.ApprovalMode.fromWire(prefs.getString(KEY_APPROVAL_MODE, "balanced"))

    @Synchronized
    fun setApprovalMode(mode: String): JSONObject {
        val parsed = ActionSafetyPolicy.ApprovalMode.fromWire(mode)
        check(prefs.edit().putString(KEY_APPROVAL_MODE, parsed.name.lowercase()).commit()) {
            "could not persist approval mode"
        }
        return listProfiles()
    }

    fun allowsWeChatFileTransfer(): Boolean =
        runCatching { prefs.getBoolean(KEY_WECHAT_FILE_TRANSFER, false) }.getOrDefault(false)

    fun setWeChatFileTransferAllowed(allowed: Boolean): Boolean {
        check(prefs.edit().putBoolean(KEY_WECHAT_FILE_TRANSFER, allowed).commit()) {
            "could not persist WeChat file transfer setting"
        }
        return allowsWeChatFileTransfer()
    }

    @Synchronized
    fun webSearchMode(): WebSearchMode =
        WebSearchMode.fromWire(prefs.getString(KEY_WEB_SEARCH_MODE, "auto"))

    @Synchronized
    fun webSearchProvider(): WebSearchProvider =
        WebSearchProvider.fromWire(prefs.getString(KEY_WEB_SEARCH_PROVIDER, "free_auto"))

    @Synchronized
    fun setWebSearchMode(mode: String): JSONObject {
        val parsed = WebSearchMode.fromWire(mode)
        check(prefs.edit().putString(KEY_WEB_SEARCH_MODE, parsed.name.lowercase()).commit()) {
            "could not persist web search mode"
        }
        return listProfiles()
    }

    @Synchronized
    fun readSearchSettings(): JSONObject {
        val cipher = prefs.getString(KEY_WEB_SEARCH_CIPHER, null)
        val hasKey = cipher != null && runCatching { decrypt(cipher) }.isSuccess
        return JSONObject()
            .put("mode", webSearchMode().name.lowercase())
            .put("provider", webSearchProvider().name.lowercase())
            .put("customBaseUrl", prefs.getString(KEY_WEB_SEARCH_BASE_URL, "") ?: "")
            .put("allowPrivateSearxngHttp", prefs.getBoolean(KEY_WEB_SEARCH_ALLOW_LAN_HTTP, false))
            .put("hasKey", hasKey)
    }

    @Synchronized
    fun saveSearchSettings(
        mode: String,
        provider: String,
        customBaseUrl: String?,
        apiKey: String?,
        clearKey: Boolean,
        allowPrivateSearxngHttp: Boolean,
    ): JSONObject {
        val parsedMode = WebSearchMode.fromWire(mode)
        val parsedProvider = WebSearchProvider.fromWire(provider)
        val cleanUrl = customBaseUrl?.trim().orEmpty()
        if (cleanUrl.isNotEmpty()) {
            if (parsedProvider == WebSearchProvider.SEARXNG) {
                require(mcpEndpointAllowed(cleanUrl, allowPrivateSearxngHttp)) {
                    "SearXNG endpoint must use HTTPS or allowed LAN HTTP"
                }
            } else {
                require(WebUrlPolicy.isSafeResultUrlSyntax(cleanUrl)) {
                    "search endpoint must use public HTTPS"
                }
            }
        } else if (parsedProvider == WebSearchProvider.SEARXNG) {
            throw IllegalArgumentException("SearXNG base URL required")
        }

        val previousProvider = webSearchProvider()
        val previousEndpoint = endpointIdentity(prefs.getString(KEY_WEB_SEARCH_BASE_URL, null))
        val newEndpoint = endpointIdentity(cleanUrl.takeIf { it.isNotEmpty() })
        val edit = prefs.edit()
            .putString(KEY_WEB_SEARCH_MODE, parsedMode.name.lowercase())
            .putString(KEY_WEB_SEARCH_PROVIDER, parsedProvider.name.lowercase())
            .putBoolean(KEY_WEB_SEARCH_ALLOW_LAN_HTTP, allowPrivateSearxngHttp)
        if (cleanUrl.isNotEmpty()) edit.putString(KEY_WEB_SEARCH_BASE_URL, cleanUrl) else edit.remove(KEY_WEB_SEARCH_BASE_URL)

        val cleanKey = apiKey?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanKey != null) {
            edit.putString(KEY_WEB_SEARCH_CIPHER, encrypt(cleanKey))
        } else if (
            clearKey ||
            previousProvider != parsedProvider ||
            (previousEndpoint != null && previousEndpoint != newEndpoint) ||
            (previousEndpoint == null && newEndpoint != null)
        ) {
            edit.remove(KEY_WEB_SEARCH_CIPHER)
        }
        check(edit.commit()) { "could not persist web search settings" }
        return readSearchSettings()
    }

    @Synchronized
    fun webSearchConfig(): WebSearchConfig {
        val cipher = prefs.getString(KEY_WEB_SEARCH_CIPHER, null)
        val key = cipher?.let { runCatching { decrypt(it) }.getOrNull()?.trim()?.takeIf { k -> k.isNotEmpty() } }
        return WebSearchConfig(
            mode = webSearchMode(),
            provider = webSearchProvider(),
            apiKey = key,
            customBaseUrl = prefs.getString(KEY_WEB_SEARCH_BASE_URL, null)?.trim()?.takeIf { it.isNotEmpty() },
            allowPrivateSearxngHttp = prefs.getBoolean(KEY_WEB_SEARCH_ALLOW_LAN_HTTP, false),
        )
    }

    @Synchronized
    fun resolveSearchProbeConfig(
        provider: String,
        customBaseUrl: String?,
        apiKey: String?,
        allowPrivateSearxngHttp: Boolean,
    ): WebSearchConfig {
        val parsedProvider = WebSearchProvider.fromWire(provider)
        val cleanUrl = customBaseUrl?.trim()?.takeIf { it.isNotEmpty() }
        val explicitKey = apiKey?.trim()?.takeIf { it.isNotEmpty() }
        val resolvedKey = if (explicitKey != null) {
            explicitKey
        } else {
            val savedProvider = webSearchProvider()
            val savedUrl = endpointIdentity(prefs.getString(KEY_WEB_SEARCH_BASE_URL, null))
            val probeUrl = endpointIdentity(cleanUrl)
            if (savedProvider == parsedProvider && savedUrl == probeUrl) {
                prefs.getString(KEY_WEB_SEARCH_CIPHER, null)
                    ?.let { runCatching { decrypt(it) }.getOrNull()?.trim()?.takeIf { k -> k.isNotEmpty() } }
            } else {
                null
            }
        }
        return WebSearchConfig(
            mode = WebSearchMode.AUTO,
            provider = parsedProvider,
            apiKey = resolvedKey,
            customBaseUrl = cleanUrl,
            allowPrivateSearxngHttp = allowPrivateSearxngHttp,
        )
    }

    @Synchronized
    fun listProfiles(): JSONObject {
        val rows = loadAndMigrateProfilesLocked()
        val activeId = prefs.getString(KEY_ACTIVE_PROFILE_ID, null)
        val arr = JSONArray()
        for (row in rows) {
            val id = row.optString("id")
            val cipher = row.optString("keyCipher").takeIf(String::isNotEmpty)
            val hasKey = cipher != null && runCatching { decrypt(cipher) }.isSuccess
            val modelName = row.optString("model")
            val explicitWindow = row.optInt("contextWindow", 0).takeIf { it >= ModelWindowCatalog.MIN_WINDOW }
            val effectiveWindow = ModelWindowCatalog.inferContextWindow(modelName, explicitWindow)
            val headersCipher = row.optString("headersCipher").takeIf(String::isNotEmpty)
            val hasCustomHeaders = headersCipher != null && runCatching { decrypt(headersCipher) }.isSuccess
            val enabledModels = normalizeModelList(row.optJSONArray("enabledModels"), fallback = modelName)
            val availableModels = normalizeModelList(row.optJSONArray("availableModels"), fallback = null)
                .ifEmpty { enabledModels }
            arr.put(
                JSONObject()
                    .put("id", id)
                    .put("name", row.optString("name"))
                    .put("protocol", row.optString("protocol"))
                    .put("baseUrl", row.optString("baseUrl"))
                    .put("model", modelName)
                    .put("enabledModels", JSONArray(enabledModels))
                    .put("availableModels", JSONArray(availableModels))
                    .put("thinkingEffort", row.optString("thinkingEffort", "auto"))
                    .put("contextWindow", effectiveWindow)
                    .put("explicitContextWindow", explicitWindow ?: JSONObject.NULL)
                    .put("hasKey", hasKey)
                    .put("hasCustomHeaders", hasCustomHeaders)
                    .put("active", id == activeId)
                    .put("updatedAt", row.optLong("updatedAt", 0L)),
            )
        }
        return JSONObject()
            .put("activeProfileId", activeId ?: JSONObject.NULL)
            .put("thinkingEffort", thinkingEffort().name.lowercase())
            .put("approvalMode", approvalMode().name.lowercase())
            .put("webSearchMode", webSearchMode().name.lowercase())
            .put("profiles", arr)
    }

    @Synchronized
    fun setProfileContextWindow(id: String, contextWindow: Int?): JSONObject {
        val cleanId = id.trim()
        val rows = loadAndMigrateProfilesLocked().toMutableList()
        val idx = rows.indexOfFirst { it.optString("id") == cleanId }
        if (idx < 0) throw IllegalArgumentException("MODEL_PROFILE_NOT_FOUND")
        val updated = JSONObject(rows[idx].toString())
        val validated = contextWindow
            ?.takeIf { it >= ModelWindowCatalog.MIN_WINDOW }
            ?.coerceAtMost(ModelWindowCatalog.MAX_WINDOW)
        if (validated != null) {
            updated.put("contextWindow", validated)
        } else {
            updated.remove("contextWindow")
        }
        updated.put("updatedAt", System.currentTimeMillis())
        rows[idx] = updated
        writeProfilesLocked(rows)
        if (prefs.getString(KEY_ACTIVE_PROFILE_ID, null) == cleanId) {
            applyActiveProfileToPrefsLocked(cleanId, updated)
        }
        return listProfiles()
    }

    @Synchronized
    fun saveProfile(
        id: String?,
        name: String,
        protocol: String,
        baseUrl: String,
        model: String,
        apiKey: String?,
        clearKey: Boolean,
        thinkingEffort: String,
        activate: Boolean,
        enabledModels: List<String>? = null,
        availableModels: List<String>? = null,
        customHeaders: String? = null,
        clearHeaders: Boolean = false,
    ): JSONObject {
        val cleanName = name.trim().takeIf { it.isNotEmpty() } ?: model.trim()
        require(cleanName.isNotEmpty() && cleanName.length <= 40) { "profile name must be 1-40 characters" }
        val parsedProtocol = ModelProtocol.fromWire(protocol) ?: ModelProtocol.OPENAI_COMPAT
        require(baseUrl.isNotBlank()) { "baseUrl required" }
        val cleanUrl = baseUrl.trim()
        require(modelBaseUrlAllowed(cleanUrl)) {
            "baseUrl must use HTTPS, or HTTP on loopback for local testing"
        }
        val cleanEnabled = enabledModels?.map(String::trim)?.filter(String::isNotEmpty)?.distinct()?.take(300)
        val cleanAvailable = availableModels?.map(String::trim)?.filter(String::isNotEmpty)?.distinct()?.take(300)
        val cleanModel = model.trim().ifEmpty { cleanEnabled?.firstOrNull().orEmpty() }
        require(cleanModel.isNotEmpty()) { "model required" }
        val effort = ThinkingEffort.fromWire(thinkingEffort).name.lowercase()
        val now = System.currentTimeMillis()
        val rows = loadAndMigrateProfilesLocked().toMutableList()
        val editId = id?.trim()?.takeIf { it.isNotEmpty() }
        val existingIdx = if (editId != null) rows.indexOfFirst { it.optString("id") == editId } else -1
        val targetId = if (existingIdx >= 0) editId!! else "p-${UUID.randomUUID().toString().take(8)}"
        val previousEndpoint = if (existingIdx >= 0) endpointIdentity(rows[existingIdx].optString("baseUrl")) else null
        val preservedWindow = if (existingIdx >= 0) {
            rows[existingIdx].optInt("contextWindow", 0).takeIf { it >= ModelWindowCatalog.MIN_WINDOW }
        } else {
            null
        }

        if (existingIdx < 0 && rows.size >= MAX_PROFILES) {
            throw IllegalArgumentException("maximum of $MAX_PROFILES model profiles reached")
        }

        val cipher = when {
            !apiKey.isNullOrBlank() -> encrypt(apiKey.trim())
            clearKey || previousEndpoint != endpointIdentity(cleanUrl) -> ""
            else -> rows.getOrNull(existingIdx)?.optString("keyCipher").orEmpty()
        }
        val cleanHeadersJson = customHeaders?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanHeadersJson != null) {
            ModelCatalogFetcher.parseCustomHeaders(cleanHeadersJson)
        }
        val headersCipher = when {
            cleanHeadersJson != null -> encrypt(cleanHeadersJson)
            clearHeaders || previousEndpoint != endpointIdentity(cleanUrl) -> ""
            else -> rows.getOrNull(existingIdx)?.optString("headersCipher").orEmpty()
        }
        val existingEnabled = rows.getOrNull(existingIdx)?.let { normalizeModelList(it.optJSONArray("enabledModels"), fallback = null) }
        val existingAvailable = rows.getOrNull(existingIdx)?.let { normalizeModelList(it.optJSONArray("availableModels"), fallback = null) }
        val finalEnabled = when {
            cleanEnabled != null && cleanEnabled.isNotEmpty() ->
                if (cleanModel in cleanEnabled) cleanEnabled else listOf(cleanModel) + cleanEnabled
            existingEnabled != null && existingEnabled.isNotEmpty() ->
                if (cleanModel in existingEnabled) existingEnabled else listOf(cleanModel) + existingEnabled
            else -> listOf(cleanModel)
        }
        val finalAvailable = when {
            cleanAvailable != null && cleanAvailable.isNotEmpty() -> (cleanAvailable + finalEnabled).distinct().take(300)
            existingAvailable != null && existingAvailable.isNotEmpty() -> (existingAvailable + finalEnabled).distinct().take(300)
            else -> finalEnabled
        }
        val record = JSONObject()
            .put("id", targetId)
            .put("keyCipher", cipher)
            .put("headersCipher", headersCipher)
            .put("name", cleanName)
            .put("protocol", parsedProtocol.name)
            .put("baseUrl", cleanUrl)
            .put("model", cleanModel)
            .put("enabledModels", JSONArray(finalEnabled))
            .put("availableModels", JSONArray(finalAvailable))
            .put("thinkingEffort", effort)
            .put("updatedAt", now)
            .apply {
                if (preservedWindow != null) put("contextWindow", preservedWindow)
            }
        if (existingIdx >= 0) rows[existingIdx] = record else rows += record
        writeProfilesLocked(rows)

        val currentActive = prefs.getString(KEY_ACTIVE_PROFILE_ID, null)
        if (activate || rows.size == 1 || currentActive == targetId) {
            applyActiveProfileToPrefsLocked(targetId, record)
        }
        return listProfiles()
    }

    @Synchronized
    fun selectProfileModel(id: String, model: String): JSONObject {
        val cleanId = id.trim()
        val cleanModel = model.trim()
        require(cleanModel.isNotEmpty()) { "model required" }
        val rows = loadAndMigrateProfilesLocked().toMutableList()
        val idx = rows.indexOfFirst { it.optString("id") == cleanId }
        if (idx < 0) throw IllegalArgumentException("MODEL_PROFILE_NOT_FOUND")
        val updated = JSONObject(rows[idx].toString())
        val enabled = normalizeModelList(updated.optJSONArray("enabledModels"), fallback = updated.optString("model"))
        val nextEnabled = if (cleanModel in enabled) enabled else listOf(cleanModel) + enabled
        val available = normalizeModelList(updated.optJSONArray("availableModels"), fallback = null)
        val nextAvailable = (available + nextEnabled).distinct().take(300)
        updated.put("model", cleanModel)
            .put("enabledModels", JSONArray(nextEnabled))
            .put("availableModels", JSONArray(nextAvailable))
            .put("updatedAt", System.currentTimeMillis())
        rows[idx] = updated
        writeProfilesLocked(rows)
        applyActiveProfileToPrefsLocked(cleanId, updated)
        return listProfiles()
    }

    @Synchronized
    fun setProfileEnabledModels(
        id: String,
        enabledModels: List<String>,
        availableModels: List<String>? = null,
    ): JSONObject {
        val cleanId = id.trim()
        val cleanEnabled = enabledModels.map(String::trim).filter(String::isNotEmpty).distinct().take(300)
        require(cleanEnabled.isNotEmpty()) { "至少保留一个已启用模型" }
        val rows = loadAndMigrateProfilesLocked().toMutableList()
        val idx = rows.indexOfFirst { it.optString("id") == cleanId }
        if (idx < 0) throw IllegalArgumentException("MODEL_PROFILE_NOT_FOUND")
        val updated = JSONObject(rows[idx].toString())
        val currentModel = updated.optString("model").trim()
        val nextActiveModel = if (currentModel in cleanEnabled) currentModel else cleanEnabled.first()
        val prevAvailable = normalizeModelList(updated.optJSONArray("availableModels"), fallback = null)
        val nextAvailable = ((availableModels?.map(String::trim)?.filter(String::isNotEmpty) ?: prevAvailable) + cleanEnabled)
            .distinct()
            .take(300)
        updated.put("model", nextActiveModel)
            .put("enabledModels", JSONArray(cleanEnabled))
            .put("availableModels", JSONArray(nextAvailable))
            .put("updatedAt", System.currentTimeMillis())
        rows[idx] = updated
        writeProfilesLocked(rows)
        if (prefs.getString(KEY_ACTIVE_PROFILE_ID, null) == cleanId) {
            applyActiveProfileToPrefsLocked(cleanId, updated)
        }
        return listProfiles()
    }

    @Synchronized
    fun selectProfile(id: String): JSONObject {
        val cleanId = id.trim()
        val rows = loadAndMigrateProfilesLocked()
        val match = rows.firstOrNull { it.optString("id") == cleanId }
            ?: throw IllegalArgumentException("MODEL_PROFILE_NOT_FOUND")
        applyActiveProfileToPrefsLocked(cleanId, match)
        return listProfiles()
    }

    @Synchronized
    fun deleteProfile(id: String): JSONObject {
        val cleanId = id.trim()
        val rows = loadAndMigrateProfilesLocked().toMutableList()
        val removed = rows.removeAll { it.optString("id") == cleanId }
        if (removed) {
            prefs.edit().remove(PROFILE_CIPHER_PREFIX + cleanId).commit()
            writeProfilesLocked(rows)
            if (prefs.getString(KEY_ACTIVE_PROFILE_ID, null) == cleanId) {
                if (rows.isNotEmpty()) {
                    applyActiveProfileToPrefsLocked(rows[0].optString("id"), rows[0])
                } else {
                    prefs.edit()
                        .remove(KEY_ACTIVE_PROFILE_ID)
                        .remove(KEY_MODEL)
                        .remove(KEY_BASE_URL)
                        .remove(KEY_CIPHER)
                        .remove(KEY_CONTEXT_WINDOW)
                        .commit()
                }
            }
        }
        return listProfiles()
    }

    private fun applyActiveProfileToPrefsLocked(profileId: String, profile: JSONObject) {
        val protocol = ModelProtocol.fromWire(profile.optString("protocol")) ?: ModelProtocol.OPENAI_COMPAT
        val baseUrl = profile.optString("baseUrl")
        val model = profile.optString("model")
        val effort = ThinkingEffort.fromWire(profile.optString("thinkingEffort")).name.lowercase()
        val explicitWindow = profile.optInt("contextWindow", 0).takeIf { it >= ModelWindowCatalog.MIN_WINDOW }
        val cipher = profile.optString("keyCipher").takeIf(String::isNotEmpty)
        val edit = prefs.edit()
            .putString(KEY_ACTIVE_PROFILE_ID, profileId)
            .putString(KEY_PROTOCOL, protocol.name)
            .putString(KEY_BASE_URL, baseUrl)
            .putString(KEY_MODEL, model)
            .putString(KEY_THINKING_EFFORT, effort)
        if (explicitWindow != null) edit.putInt(KEY_CONTEXT_WINDOW, explicitWindow) else edit.remove(KEY_CONTEXT_WINDOW)
        if (cipher != null) edit.putString(KEY_CIPHER, cipher) else edit.remove(KEY_CIPHER)
        check(edit.commit()) { "could not activate model profile" }
    }

    private fun syncLegacyIntoActiveProfileLocked(
        protocol: ModelProtocol,
        baseUrl: String,
        model: String,
        cipher: String?,
    ) {
        val rows = loadAndMigrateProfilesLocked().toMutableList()
        val now = System.currentTimeMillis()
        val activeId = prefs.getString(KEY_ACTIVE_PROFILE_ID, null)?.takeIf { it.isNotBlank() }
        val targetId = activeId ?: if (rows.isNotEmpty()) rows[0].optString("id") else "default"
        val idx = rows.indexOfFirst { it.optString("id") == targetId }
        val existingName = if (idx >= 0) rows[idx].optString("name").takeIf { it.isNotBlank() } else null
        val updated = JSONObject()
            .put("id", targetId)
            .put("name", existingName ?: model)
            .put("keyCipher", cipher.orEmpty())
            .put("protocol", protocol.name)
            .put("baseUrl", baseUrl)
            .put("model", model)
            .put("thinkingEffort", thinkingEffort().name.lowercase())
            .put("updatedAt", now)
        if (idx >= 0) rows[idx] = updated else rows += updated
        writeProfilesLocked(rows)
        check(prefs.edit().putString(KEY_ACTIVE_PROFILE_ID, targetId).commit())
    }

    private fun loadAndMigrateProfilesLocked(): List<JSONObject> {
        val parsed = readProfilesRawLocked()
        val arr = parsed.optJSONArray("profiles")
        val rows = mutableListOf<JSONObject>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id").trim().takeIf { it.isNotEmpty() } ?: continue
                val baseUrl = obj.optString("baseUrl").trim().takeIf { it.isNotEmpty() } ?: continue
                val model = obj.optString("model").trim().takeIf { it.isNotEmpty() } ?: continue
                rows += JSONObject()
                    .put("id", id)
                    .put("name", obj.optString("name").trim().ifEmpty { model })
                    .put("keyCipher", obj.optString("keyCipher", prefs.getString(PROFILE_CIPHER_PREFIX + id, "").orEmpty()))
                    .put("headersCipher", obj.optString("headersCipher", ""))
                    .apply { if (obj.has("contextWindow")) put("contextWindow", obj.getInt("contextWindow")) }
                    .put("protocol", (ModelProtocol.fromWire(obj.optString("protocol")) ?: ModelProtocol.OPENAI_COMPAT).name)
                    .put("baseUrl", baseUrl)
                    .put("model", model)
                    .put("enabledModels", JSONArray(normalizeModelList(obj.optJSONArray("enabledModels"), fallback = model)))
                    .put("availableModels", JSONArray(normalizeModelList(obj.optJSONArray("availableModels"), fallback = null)))
                    .put("thinkingEffort", ThinkingEffort.fromWire(obj.optString("thinkingEffort")).name.lowercase())
                    .put("updatedAt", obj.optLong("updatedAt", System.currentTimeMillis()))
            }
        }
        if (rows.isEmpty()) {
            val legacyModel = prefs.getString(KEY_MODEL, null)?.trim().orEmpty()
            val legacyUrl = prefs.getString(KEY_BASE_URL, null)?.trim().orEmpty()
            val legacyProtocol = ModelProtocol.fromWire(prefs.getString(KEY_PROTOCOL, null)) ?: ModelProtocol.OPENAI_COMPAT
            if (legacyModel.isNotEmpty() && legacyUrl.isNotEmpty() && modelBaseUrlAllowed(legacyUrl)) {
                val id = "default"
                val seeded = JSONObject()
                    .put("id", id)
                    .put("name", legacyModel)
                    .put("keyCipher", prefs.getString(KEY_CIPHER, "").orEmpty())
                    .apply { if (prefs.contains(KEY_CONTEXT_WINDOW)) put("contextWindow", prefs.getInt(KEY_CONTEXT_WINDOW, 0)) }
                    .put("protocol", legacyProtocol.name)
                    .put("baseUrl", legacyUrl)
                    .put("model", legacyModel)
                    .put("thinkingEffort", thinkingEffort().name.lowercase())
                    .put("updatedAt", System.currentTimeMillis())
                rows += seeded
                writeProfilesLocked(rows)
                check(prefs.edit().putString(KEY_ACTIVE_PROFILE_ID, id).commit())
            }
        }
        return rows
    }

    @Synchronized internal fun searchExclusions(): List<SearchExclusion> {
        val profiles = if (profilesFile.isFile) JSONObject(profilesFile.readText(Charsets.UTF_8)).optJSONArray("profiles") else null
        val encrypted = buildSet<String> {
            if (profiles != null) for (i in 0 until profiles.length()) {
                val obj = profiles.getJSONObject(i)
                add(obj.optString("keyCipher"))
                add(obj.optString("headersCipher"))
            }
            for ((k, v) in prefs.all) {
                if (v is String && (k == KEY_CIPHER || k == KEY_WEB_SEARCH_CIPHER || k.startsWith(PROFILE_CIPHER_PREFIX))) add(v)
            }
        }
        return encrypted.filter(String::isNotBlank).map { cipher ->
            SearchExclusion(cipher) {
                val plain = decrypt(cipher)
                val extra = runCatching { ModelCatalogFetcher.parseCustomHeaders(plain).values.toList() }.getOrDefault(emptyList())
                if (extra.isNotEmpty()) extra + plain else listOf(plain)
            }
        }
    }

    private fun normalizeModelList(arr: JSONArray?, fallback: String?): List<String> {
        val list = mutableListOf<String>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val item = arr.optString(i).trim()
                if (item.isNotEmpty() && item !in list) list += item
            }
        }
        if (list.isEmpty() && !fallback.isNullOrBlank()) list += fallback.trim()
        return list
    }

    private fun decryptHeaders(cipher: String?): Map<String, String> {
        val raw = cipher?.takeIf(String::isNotBlank)?.let { runCatching { decrypt(it) }.getOrNull() } ?: return emptyMap()
        return runCatching { ModelCatalogFetcher.parseCustomHeaders(raw) }.getOrDefault(emptyMap())
    }

    /**
     * Kotlin-only helper so SpeechSettingsModule can copy an existing LLM Key
     * into VoiceProfileStore encrypted storage without exposing plaintext to JS.
     */
    @Synchronized internal fun decryptKeyForInternalReuse(profileId: String): Pair<String, String>? {
        val cleanId = profileId.trim()
        if (cleanId.isEmpty()) return null
        val row = loadAndMigrateProfilesLocked().firstOrNull { it.optString("id") == cleanId } ?: return null
        val cipher = row.optString("keyCipher").takeIf(String::isNotBlank) ?: return null
        val key = runCatching { decrypt(cipher) }.getOrNull()?.trim()?.takeIf(String::isNotEmpty) ?: return null
        return row.optString("baseUrl") to key
    }

    @Synchronized
    fun resolveCatalogRequest(
        profileId: String?,
        protocol: String,
        baseUrl: String,
        apiKey: String?,
        customHeaders: String?,
    ): Triple<ModelProtocol, String, Map<String, String>>? {
        val cleanUrl = baseUrl.trim()
        if (cleanUrl.isEmpty() || !modelBaseUrlAllowed(cleanUrl)) return null
        val parsed = ModelProtocol.fromWire(protocol) ?: ModelProtocol.OPENAI_COMPAT
        val probeEndpoint = endpointIdentity(cleanUrl) ?: return null
        val explicitKey = apiKey?.trim()?.takeIf { it.isNotEmpty() }
        val matchingRow = profileId?.trim()?.takeIf { it.isNotEmpty() }?.let { id ->
            loadAndMigrateProfilesLocked().firstOrNull { it.optString("id") == id }
        }
        val resolvedKey = when {
            explicitKey != null -> explicitKey
            matchingRow != null && endpointIdentity(matchingRow.optString("baseUrl")) == probeEndpoint ->
                matchingRow.optString("keyCipher").takeIf(String::isNotBlank)
                    ?.let { runCatching { decrypt(it) }.getOrNull()?.trim()?.takeIf(String::isNotEmpty) }
            else -> {
                val savedEndpoint = endpointIdentity(prefs.getString(KEY_BASE_URL, null))
                if (savedEndpoint == null || savedEndpoint != probeEndpoint) null
                else prefs.getString(KEY_CIPHER, null)
                    ?.let { runCatching { decrypt(it) }.getOrNull()?.trim()?.takeIf(String::isNotEmpty) }
            }
        } ?: return null
        val resolvedHeaders = when {
            !customHeaders.isNullOrBlank() -> ModelCatalogFetcher.parseCustomHeaders(customHeaders)
            matchingRow != null && endpointIdentity(matchingRow.optString("baseUrl")) == probeEndpoint ->
                decryptHeaders(matchingRow.optString("headersCipher"))
            else -> emptyMap()
        }
        return Triple(parsed, resolvedKey, resolvedHeaders)
    }

    private fun readProfilesRawLocked(): JSONObject {
        if (!profilesFile.isFile) return JSONObject()
        return try {
            val obj = JSONObject(profilesFile.readText(Charsets.UTF_8))
            val arr = obj.opt("profiles")
            if (arr != null && arr !is JSONArray) {
                StorageMigrator.quarantineCorruptFile(profilesFile.toPath())
                return JSONObject()
            }
            obj
        } catch (_: Exception) {
            StorageMigrator.quarantineCorruptFile(profilesFile.toPath())
            JSONObject()
        }
    }

    private fun writeProfilesLocked(rows: List<JSONObject>) {
        val payload = JSONObject()
            .put("version", 1)
            .put("profiles", JSONArray(rows))
        StorageMigrator.atomicWriteBytes(
            target = profilesFile.toPath(),
            bytes = payload.toString().toByteArray(Charsets.UTF_8),
            tempPrefix = ".agent-profiles-",
        )
        // The complete row is durable before retiring credentials from older installations.
        val legacyKeys = prefs.all.keys.filter { it.startsWith(PROFILE_CIPHER_PREFIX) }
        if (legacyKeys.isNotEmpty()) prefs.edit().apply { legacyKeys.forEach(::remove) }.apply()
    }

    /**
     * Identity of the party that would receive the API key. A different scheme,
     * host or port is a different trust boundary.
     */
    private fun endpointIdentity(baseUrl: String?): String? {
        val raw = baseUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val uri = runCatching { URI(raw) }.getOrNull()
        // An unparseable endpoint falls back to the raw string so it still compares
        // unequal to a parseable one instead of both collapsing to the same value.
        if (uri?.host == null) return raw.lowercase()
        return "${uri.scheme?.lowercase()}://${uri.host.lowercase()}:${uri.port}"
    }

    @Synchronized
    fun clear(): JSONObject {
        val effort = prefs.getString(KEY_THINKING_EFFORT, "auto") ?: "auto"
        val approval = prefs.getString(KEY_APPROVAL_MODE, "strict") ?: "strict"
        val maxSteps = cloudMaxSteps()
        check(prefs.edit().clear().putString(KEY_THINKING_EFFORT, effort).putString(KEY_APPROVAL_MODE, approval)
            .putInt(KEY_MAX_STEPS, maxSteps).commit()) {
            "could not clear model settings"
        }
        runCatching { profilesFile.delete() }
        // Delete the wrapping key too: an old ciphertext must not remain
        // decryptable after the user removes the provider configuration.
        runCatching {
            val keyStore = keyStore()
            if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
        }
        return read()
    }

    /**
     * Resolves an ephemeral [ModelConfig] for read-only connection probing without
     * mutating stored settings or returning any saved API key to JS. When [apiKey]
     * is blank, the stored Keystore credential is reused ONLY if [baseUrl] shares
     * the exact endpoint trust boundary with the saved configuration.
     */
    @Synchronized
    fun resolveProbeConfig(
        protocol: String,
        baseUrl: String,
        model: String,
        apiKey: String?,
    ): ModelConfig? {
        val cleanUrl = baseUrl.trim()
        val cleanModel = model.trim()
        if (cleanUrl.isEmpty() || cleanModel.isEmpty()) return null
        if (!modelBaseUrlAllowed(cleanUrl)) return null
        val parsed = ModelProtocol.fromWire(protocol) ?: ModelProtocol.OPENAI_COMPAT
        val explicitKey = apiKey?.trim()?.takeIf { it.isNotEmpty() }
        val resolvedKey = if (explicitKey != null) {
            explicitKey
        } else {
            val savedEndpoint = endpointIdentity(prefs.getString(KEY_BASE_URL, null))
            val probeEndpoint = endpointIdentity(cleanUrl)
            if (savedEndpoint == null || savedEndpoint != probeEndpoint) {
                return null
            }
            val cipherText = prefs.getString(KEY_CIPHER, null) ?: return null
            runCatching { decrypt(cipherText) }.getOrNull()?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        }
        return ModelConfig(
            protocol = parsed,
            baseUrl = cleanUrl,
            model = cleanModel,
            apiKey = resolvedKey,
            maxOutputTokens = 32,
        )
    }

    /** Select credentials and endpoint from one profile while its writers hold the same monitor. */
    @Synchronized
    fun runProfile(preferred: String?, selected: Boolean): Pair<String?, ModelConfig?> {
        val rows = loadAndMigrateProfilesLocked()
        val active = prefs.getString(KEY_ACTIVE_PROFILE_ID, null)
        val id = preferred ?: if (selected) active else rows.singleOrNull()?.optString("id")
        if (id == null) return null to if (selected) modelConfig() else null
        val row = rows.firstOrNull { it.optString("id") == id } ?: return id to null
        val cipher = row.optString("keyCipher").takeIf(String::isNotEmpty) ?: return id to null
        val key = runCatching { decrypt(cipher) }.getOrNull()?.takeIf { it.isNotBlank() } ?: return id to null
        val model = row.getString("model")
        return id to ModelConfig(protocol = ModelProtocol.fromWire(row.getString("protocol")) ?: return id to null,
            baseUrl = row.getString("baseUrl"), model = model, apiKey = key,
            thinkingEffort = ThinkingEffort.fromWire(row.optString("thinkingEffort")),
            contextWindowTokens = ModelWindowCatalog.inferContextWindow(model, row.optInt("contextWindow").takeIf { it > 0 }),
            customHeaders = decryptHeaders(row.optString("headersCipher")))
    }

    /** Returns null when metadata or the API key is missing/unreadable. */
    @Synchronized
    fun modelConfig(): ModelConfig? {
        val protocol = ModelProtocol.fromWire(prefs.getString(KEY_PROTOCOL, null)) ?: return null
        val baseUrl = prefs.getString(KEY_BASE_URL, null)?.takeIf { it.isNotBlank() } ?: return null
        val model = prefs.getString(KEY_MODEL, null)?.takeIf { it.isNotBlank() } ?: return null
        val cipherText = prefs.getString(KEY_CIPHER, null) ?: return null
        val apiKey = runCatching { decrypt(cipherText) }.getOrNull()?.takeIf { it.isNotBlank() } ?: return null
        val explicitWindow = prefs.getInt(KEY_CONTEXT_WINDOW, 0).takeIf { it >= ModelWindowCatalog.MIN_WINDOW }
        val activeId = prefs.getString(KEY_ACTIVE_PROFILE_ID, null)
        val activeHeaders = activeId?.let { id ->
            loadAndMigrateProfilesLocked().firstOrNull { it.optString("id") == id }?.optString("headersCipher")
        }.let(::decryptHeaders)
        return ModelConfig(
            protocol = protocol,
            baseUrl = baseUrl,
            model = model,
            apiKey = apiKey,
            thinkingEffort = thinkingEffort(),
            contextWindowTokens = ModelWindowCatalog.inferContextWindow(model, explicitWindow),
            customHeaders = activeHeaders,
        )
    }

    @Synchronized internal fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val packed = ByteArray(cipher.iv.size + encrypted.size)
        cipher.iv.copyInto(packed, 0)
        encrypted.copyInto(packed, cipher.iv.size)
        return Base64.encodeToString(packed, Base64.NO_WRAP)
    }

    @Synchronized internal fun decrypt(packed: String): String {
        val bytes = Base64.decode(packed, Base64.NO_WRAP)
        require(bytes.size > 12) { "invalid encrypted value" }
        val iv = bytes.copyOfRange(0, 12)
        val encrypted = bytes.copyOfRange(12, bytes.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(encrypted), Charsets.UTF_8)
    }

    private fun secretKey(): SecretKey {
        val keyStore = keyStore()
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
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

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
}
