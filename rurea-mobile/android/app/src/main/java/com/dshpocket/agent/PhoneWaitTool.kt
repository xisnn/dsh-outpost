package com.dshpocket.agent

import android.os.SystemClock
import android.view.Display
import com.dshpocket.agent.core.DeadlinePollingTool
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.MediaKind
import com.dshpocket.agent.core.PhoneWait
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

internal class PhoneWaitTool(private val media: WorkspaceMedia, private val cancelled: () -> Boolean,
    private val eventWait: ((ToolCall) -> ToolOutput)? = null) : DeadlinePollingTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec("phone_wait_for", "Wait locally until any selected screen or new-media condition is met. " +
        "Use a baseline captured before the external operation. Media is confirmed in two successive observations.", mapOf(
        "type" to "object",
        "additionalProperties" to false,
        "required" to listOf("timeoutSeconds"),
        "properties" to mapOf(
            "timeoutSeconds" to mapOf("type" to "integer", "minimum" to 3, "maximum" to 60),
            "expectText" to mapOf("type" to "string"),
            "goneText" to mapOf("type" to "string"),
            "expectNewMedia" to mapOf("type" to "boolean"),
            "sinceEpochMs" to epochParameter,
            "mediaKind" to mediaKindParameter,
        ),
    ))

    override fun execute(call: ToolCall): ToolOutput = if ("wait_stable" in call.arguments && eventWait != null) eventWait.invoke(call) else legacyWait(call)

    private fun legacyWait(call: ToolCall): ToolOutput = try {
        val args = call.arguments
        val timeout = (args["timeoutSeconds"] as? Number)?.toDouble()
        require(timeout != null && timeout in 3.0..60.0 && timeout % 1 == 0.0) { "timeoutSeconds must be an integer in 3..60" }
        fun text(key: String): String? = args[key]?.let {
            require(it is String && it.isNotBlank() && it.length <= 200) { "invalid $key" }
            it.trim()
        }
        val expectMedia = args["expectNewMedia"]?.let {
            require(it is Boolean) { "expectNewMedia must be a boolean" }
            it
        } ?: false
        val options = PhoneWait.Options(timeout.toLong(), text("expectText"), text("goneText"), expectMedia)
        val baseline = if (expectMedia) epochArgument(args["sinceEpochMs"]) else 0L
        val kind = args["mediaKind"]?.let(MediaKind::parse) ?: MediaKind.ANY
        val display = PhoneBridge.currentDisplayId()
        val startedAt = SystemClock.elapsedRealtime()
        val deadline = startedAt + options.timeoutSeconds * 1000
        val check = {
            when {
                cancelled() || PhoneBridge.isCancelled() || Thread.currentThread().isInterrupted -> "CANCELLED"
                display < Display.DEFAULT_DISPLAY || display != PhoneBridge.currentDisplayId() -> "BACKGROUND_DISPLAY_LOST"
                else -> null
            }
        }
        var visibility: String? = null
        var screenUnavailable: String? = null
        val result = PhoneWait(SystemClock::elapsedRealtime, Thread::sleep).await(options,
            check = check,
            startedAt = startedAt,
            screen = {
                val snapshot = probe(deadline, check) { OutpostAccessibilityService.instance?.snapshotSummary(display) }
                screenUnavailable = snapshot?.error ?: if (snapshot == null) "ACCESSIBILITY_NOT_CONNECTED" else null
                snapshot?.takeIf { it.error == null && !it.sensitive && !it.locked &&
                    it.packageName?.let(AppCatalog::isPaymentRestricted) != true && !PhoneBridge.isSensitivePackage(it.packageName) }
                    ?.let { screen ->
                        val labels = screen.elements.filterNot { it.isPassword || it.masked }
                            .flatMap { listOf(it.text.takeUnless { _ -> it.editable }.orEmpty(), it.description, it.hintText) }
                            .filter(String::isNotBlank).distinct()
                        PhoneWait.Screen(labels, !screen.truncated, screen.packageName.orEmpty())
                    }
            },
            media = { probe(deadline, check) { media.latest(kind, baseline) }?.let { search ->
                visibility = search.visibility
                search.output
            } },
        )
        val hit = result.code in setOf("TEXT_FOUND", "TEXT_GONE", "NEW_MEDIA")
        val summary = JSONObject().put("displayId", display).put("error", screenUnavailable ?: JSONObject.NULL)
        result.screen?.takeIf { display == PhoneBridge.currentDisplayId() }?.let {
            summary.put("package", it.summary).put("labels", JSONArray(it.labels.take(30).map { label -> label.take(160) }))
                .put("complete", it.complete)
        }
        ToolOutput(if (hit) ToolStatus.OK else ToolStatus.ERROR, JSONObject()
            .put("code", result.code).put("elapsedMs", result.elapsedMs).put("screen", summary)
            .put("media", result.media?.toJson() ?: JSONObject.NULL).put("visibility", visibility ?: JSONObject.NULL).toString())
    } catch (error: IllegalArgumentException) {
        ToolOutput(ToolStatus.ERROR, JSONObject().put("code", "INVALID_WAIT_ARGUMENT").put("detail", error.message).toString())
    }

    // Binder calls can take longer than a poll interval. Keep the agent thread
    // responsive to stop, display loss and the deadline even during those reads.
    private fun <T> probe(deadline: Long, check: () -> String?, read: () -> T): T? {
        val future = probes.submit<T> { read() }
        try {
            while (check() == null) {
                val remaining = deadline - SystemClock.elapsedRealtime()
                if (remaining <= 0) return null
                try {
                    return future.get(minOf(remaining, 50), TimeUnit.MILLISECONDS)
                } catch (_: TimeoutException) {
                    // Recheck stop and display binding before waiting again.
                }
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        } catch (_: ExecutionException) {
            // The next observation may recover from an unavailable provider.
        } finally {
            if (!future.isDone) future.cancel(true)
        }
        return null
    }

    private companion object {
        val probes = Executors.newSingleThreadExecutor { read -> Thread(read, "rurea-phone-observation").apply { isDaemon = true } }
    }
}
