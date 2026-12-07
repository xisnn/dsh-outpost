package com.dshpocket.agent

import android.content.Context
import android.util.Base64
import com.dshpocket.agent.core.CloudModelClient
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.FloatingReplyPrompt
import com.dshpocket.agent.core.FloatingReplyResult
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.ModelReply
import com.dshpocket.agent.core.PersonContextRecord
import com.dshpocket.agent.core.ThinkingEffort
import com.dshpocket.agent.core.ThinkingEffortPolicy
import com.dshpocket.agent.core.UrlConnectionTransport
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Independent, stateless lightweight reply channel for Floating Reply 2.0.
 *
 * Architectural guarantee:
 * - Never invokes [AgentService.launchCloud], never writes to [AgentThreadStore]
 *   or [FileRunStore], never creates a sidebar conversation turn, and passes
 *   `sessionId = null` so main-conversation Prompt Cache streams remain untouched.
 * - Reuses the user's configured active cloud model and encrypted Keystore key.
 */
internal class FloatingReplyService(private val context: Context) {
    private val app = context.applicationContext
    private val settings = AgentSettingsStore(app)
    private val executor = Executors.newSingleThreadExecutor()

    sealed interface Outcome {
        data class Success(val result: FloatingReplyResult) : Outcome
        data class Failure(val message: String) : Outcome
        data object Cancelled : Outcome
    }

    class RequestHandle(
        private val cancelled: AtomicBoolean,
        @Volatile var activeClient: CloudModelClient? = null,
    ) {
        fun cancel() {
            cancelled.set(true)
            runCatching { activeClient?.cancelInFlight() }
        }

        val isCancelled: Boolean get() = cancelled.get()
    }

    fun generate(
        person: PersonContextRecord?,
        fallbackContactName: String?,
        screens: List<CollectedScreen>,
        regenerateSeed: Int = 0,
        temporaryRelationship: String? = null,
        onComplete: (Outcome) -> Unit,
    ): RequestHandle {
        val cancelled = AtomicBoolean(false)
        val handle = RequestHandle(cancelled)
        executor.execute {
            if (cancelled.get()) {
                onComplete(Outcome.Cancelled)
                return@execute
            }
            val outcome = runCatching {
                executeSync(person, fallbackContactName, screens, regenerateSeed, temporaryRelationship, handle)
            }.getOrElse { error ->
                if (cancelled.get()) Outcome.Cancelled
                else Outcome.Failure(friendlyFailure("model-transport", error.message))
            }
            onComplete(if (cancelled.get()) Outcome.Cancelled else outcome)
        }
        return handle
    }

    fun close() {
        executor.shutdownNow()
    }

    private fun executeSync(
        person: PersonContextRecord?,
        fallbackContactName: String?,
        screens: List<CollectedScreen>,
        regenerateSeed: Int,
        temporaryRelationship: String?,
        handle: RequestHandle,
    ): Outcome {
        val baseConfig = settings.modelConfig()
            ?: return Outcome.Failure("尚未配置模型，请先在 Rurea 设置中配置模型与密钥")
        val spec = ThinkingEffortPolicy.inspect(baseConfig.protocol, baseConfig.model)
        val lightEffort = when {
            ThinkingEffort.OFF in spec.tiers -> ThinkingEffort.OFF
            else -> ThinkingEffort.AUTO
        }
        val lightTokens = if (spec.mode == ThinkingEffortPolicy.SupportMode.FIXED_ON) 2048 else 1024
        val lightConfig = baseConfig.copy(
            maxOutputTokens = lightTokens,
            thinkingEffort = lightEffort,
        )

        val blocked = settings.blockedPackages()
        if (screens.any { it.source in blocked }) {
            return Outcome.Failure("所选应用已在应用访问中禁用，无法生成回复")
        }

        val summaries = screens.mapNotNull { it.summary.trim().takeIf(String::isNotEmpty) }
        val images = screens.takeLast(3).mapNotNull { screen ->
            runCatching {
                val bytes = screen.image.takeIf { it.isFile && it.length() in 1L..6_000_000L }?.readBytes()
                    ?: return@runCatching null
                ModelImagePart(
                    mimeType = "image/jpeg",
                    base64Data = Base64.encodeToString(bytes, Base64.NO_WRAP),
                )
            }.getOrNull()
        }

        if (handle.isCancelled) return Outcome.Cancelled

        val request = FloatingReplyPrompt.buildRequest(
            person = person,
            fallbackContactName = fallbackContactName,
            screenSummaries = summaries,
            images = images,
            regenerateSeed = regenerateSeed,
            selfStyleProfile = AgentPeopleStore(app).selfStyleProfile(),
            temporaryRelationship = temporaryRelationship,
        )
        val transport = UrlConnectionTransport(
            timeoutCapMs = 35_000,
            cancelled = { handle.isCancelled },
        )
        // sessionId = null guarantees zero overlap with main conversation prompt caches.
        val client = CloudModelClient(lightConfig, transport, sessionId = null)
        handle.activeClient = client

        val reply = client.complete(request)
        if (handle.isCancelled) return Outcome.Cancelled

        return when (reply) {
            is ModelReply.Text -> {
                val parsed = FloatingReplyPrompt.parse(reply.text)
                if (parsed != null && parsed.candidates.isNotEmpty()) {
                    Outcome.Success(parsed)
                } else {
                    Outcome.Failure("暂时没能整理出候选回复，请点「重试」再试一次")
                }
            }
            is ModelReply.Calls -> Outcome.Failure("模型返回格式异常，请点「重试」")
            is ModelReply.Failure -> Outcome.Failure(friendlyFailure(reply.code, reply.message))
        }
    }

    private fun friendlyFailure(code: String, detail: String?): String = when {
        code == "missing-key" || code == "missing-model" ->
            "尚未配置模型，请先在 Rurea 设置中配置模型与密钥"
        code == "http-401" || code == "http-403" ->
            "模型密钥校验失败，请检查设置中的 API 密钥"
        code == "http-429" ->
            "请求较频繁，请稍后点「重试」"
        code.startsWith("http-5") ->
            "模型服务暂时繁忙，请稍后点「重试」"
        detail?.contains("timeout", ignoreCase = true) == true ||
            detail?.contains("timed out", ignoreCase = true) == true ->
            "网络请求超时，请检查网络后重试"
        else -> "生成回复失败，请检查网络或模型设置后重试"
    }
}
