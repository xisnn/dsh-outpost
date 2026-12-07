package com.dshpocket.agent

import android.content.Context
import android.util.Base64
import com.dshpocket.agent.core.CloudModelClient
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.FloatingQuickCard
import com.dshpocket.agent.core.FloatingQuickCardEngine
import com.dshpocket.agent.core.FloatingQuickCardKind
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.ModelReply
import com.dshpocket.agent.core.ThinkingEffort
import com.dshpocket.agent.core.ThinkingEffortPolicy
import com.dshpocket.agent.core.UrlConnectionTransport
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

internal class FloatingQuickCardService(private val context: Context) {
    private val settings = AgentSettingsStore(context.applicationContext)
    private val executor = Executors.newSingleThreadExecutor()

    sealed interface Outcome {
        data class Success(val card: FloatingQuickCard) : Outcome
        data class Failure(val message: String) : Outcome
        data object Cancelled : Outcome
    }

    class RequestHandle(private val cancelled: AtomicBoolean) {
        @Volatile var activeClient: CloudModelClient? = null
        val isCancelled: Boolean get() = cancelled.get()
        fun cancel() { cancelled.set(true); runCatching { activeClient?.cancelInFlight() } }
    }

    fun generate(kind: FloatingQuickCardKind, screens: List<CollectedScreen>, onComplete: (Outcome) -> Unit): RequestHandle {
        val handle = RequestHandle(AtomicBoolean(false))
        executor.execute {
            val outcome = runCatching { executeSync(kind, screens, handle) }.getOrElse {
                if (handle.isCancelled) Outcome.Cancelled else Outcome.Failure("生成失败，请检查网络或模型设置后重试")
            }
            onComplete(if (handle.isCancelled) Outcome.Cancelled else outcome)
        }
        return handle
    }

    fun close() { executor.shutdownNow() }

    private fun executeSync(kind: FloatingQuickCardKind, screens: List<CollectedScreen>, handle: RequestHandle): Outcome {
        val base = settings.modelConfig() ?: return Outcome.Failure("尚未配置模型，请先在 Rurea 设置中配置模型与密钥")
        if (screens.any { it.source in settings.blockedPackages() }) return Outcome.Failure("所选应用已在应用访问中禁用")
        val support = ThinkingEffortPolicy.inspect(base.protocol, base.model)
        val config = base.copy(maxOutputTokens = if (support.mode == ThinkingEffortPolicy.SupportMode.FIXED_ON) 2048 else 1200,
            thinkingEffort = if (ThinkingEffort.OFF in support.tiers) ThinkingEffort.OFF else ThinkingEffort.AUTO)
        val request = FloatingQuickCardEngine.buildRequest(kind, screens.takeLast(3)).let { original ->
            val last = original.messages.last()
            val images = screens.takeLast(3).mapNotNull { screen ->
                runCatching {
                    val bytes = screen.image.takeIf { it.isFile && it.length() in 1L..6_000_000L }?.readBytes() ?: return@runCatching null
                    ModelImagePart("image/jpeg", Base64.encodeToString(bytes, Base64.NO_WRAP))
                }.getOrNull()
            }
            val text = (last as com.dshpocket.agent.core.AgentMessage.User).text
            original.copy(messages = original.messages.dropLast(1) + com.dshpocket.agent.core.AgentMessage.User(text, images))
        }
        if (handle.isCancelled) return Outcome.Cancelled
        val client = CloudModelClient(config, UrlConnectionTransport(timeoutCapMs = 35_000, cancelled = { handle.isCancelled }), sessionId = null)
        handle.activeClient = client
        return when (val reply = client.complete(request)) {
            is ModelReply.Text -> FloatingQuickCardEngine.parse(kind, reply.text)?.let(Outcome::Success)
                ?: Outcome.Failure("暂时没能整理出内容，请点「重试」")
            is ModelReply.Calls -> Outcome.Failure("模型返回格式异常，请点「重试」")
            is ModelReply.Failure -> Outcome.Failure("生成失败，请检查网络或模型设置后重试")
        }
    }
}
