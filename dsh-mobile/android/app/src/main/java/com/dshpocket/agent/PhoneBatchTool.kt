package com.dshpocket.agent

import android.content.Context
import android.os.SystemClock
import com.dshpocket.agent.core.*
import org.json.JSONArray
import org.json.JSONObject

internal object PhoneScreenEvents {
    private val monitor = Object()
    @Volatile var version = 0L
        private set
    fun signal() = synchronized(monitor) { version++; monitor.notifyAll() }
    fun await(versionSeen: Long, ms: Long) = synchronized(monitor) {
        if (versionSeen == version && ms > 0) monitor.wait(ms)
    }
}

internal fun PhoneSnapshot.stepScreen(context: Context): StepScreen {
    val code = when {
        packageName?.let(AppCatalog::isPaymentRestricted) == true || sensitiveReason == "payment confirmation" -> "PAYMENT_HARD_DENIED"
        sensitiveReason == "APP_BLOCKED" || AppAccessPolicy.denial(null, packageName, "phone_do_steps", AgentSettingsStore(context).blockedPackages()) != null -> "APP_BLOCKED"
        packageName == context.packageName -> "SELF_UI_WRITE_DENIED"
        sensitiveReason == "password field" || elements.any { it.isPassword } -> "PASSWORD_FIELD_BLOCKED"
        sensitive || locked || PhoneBridge.isSensitivePackage(packageName) -> "SENSITIVE_SCREEN"
        error != null || packageName == null || windowId < 0 -> "SCREEN_UNAVAILABLE"
        else -> null
    }
    val labels = if (code == null) elements.filterNot { it.editable }.flatMap { listOf(it.text, it.description, it.hintText) } else emptyList()
    return StepScreen(packageName, displayId, windowId, OutpostAccessibilityService.fingerprintOf(this), labels, !truncated, code)
}

internal class PhoneBatchTool(private val context: Context, private val interrupt: () -> String?,
    private val child: (ToolCall, () -> String?) -> ToolResult) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec("phone_do_steps", "Execute 1-8 deterministic phone steps locally. Use element IDs already observed. A wait step takes its conditions on the step itself. On interruption, inspect receipts; retry a step needing approval individually.", mapOf(
        "type" to "object", "required" to listOf("steps"), "properties" to mapOf("steps" to mapOf(
            "type" to "array", "minItems" to 1, "maxItems" to 8, "items" to mapOf("type" to "object", "required" to listOf("tool"),
                "properties" to mapOf("tool" to mapOf("type" to "string", "enum" to BatchStepRunner.tools.toList()),
                    "arguments" to mapOf("type" to "object"), "expect" to mapOf("type" to "string"), "expect_gone" to mapOf("type" to "string"),
                    "expect_package" to mapOf("type" to "string"), "wait_stable" to mapOf("type" to "boolean"), "timeoutSeconds" to mapOf("type" to "integer", "maximum" to 15)))))))

    override fun execute(call: ToolCall): ToolOutput {
        val steps = try { BatchStepRunner.parse(call.arguments["steps"]) } catch (_: IllegalArgumentException) {
            return ToolOutput(ToolStatus.ERROR, "INVALID_BATCH")
        }
        val published = PhoneBridge.publishedSnapshot()
        fun snapshot() = PhoneBridge.snapshot().stepScreen(context)
        fun await(step: BatchStepRunner.Step, before: StepScreen) = step.wait.await(before, ::snapshot, interrupt,
            SystemClock::elapsedRealtime, { PhoneScreenEvents.version }, PhoneScreenEvents::await)
        val receipts = BatchStepRunner.run(steps, ::snapshot, interrupt, execute = { i, step, before ->
            val args = if (step.tool == "phone_wait_for") mapOf("expect" to step.wait.expect, "expect_gone" to step.wait.gone,
                "expect_package" to step.wait.pkg, "timeoutSeconds" to step.wait.timeoutMs / 1000, "wait_stable" to step.wait.stable) else step.args
            val result = child(ToolCall(call.id + "/" + (i+1), step.tool, args)) {
                val live = PhoneBridge.snapshot()
                val element = args["element"] as? String
                val original = published?.elements?.firstOrNull { it.id == element }
                interrupt() ?: live.stepScreen(context).changeFrom(before, null) ?: if (element != null &&
                    (original == null || published.packageName != live.packageName || published.windowId != live.windowId ||
                        original != live.elements.firstOrNull { it.id == element })) "STALE_NODE" else null
            }
            if (result.status == ToolStatus.OK) null else result.content.substringBefore(':').substringBefore(' ').takeIf { it.matches(Regex("[A-Za-z_]{1,64}")) } ?: "CHILD_FAILED"
        }, wait = { step, before -> if (step.tool == "phone_wait_for") snapshot().changeFrom(before, step.wait.pkg) else await(step, before) },
            observed = published?.stepScreen(context))
        val abort = receipts.firstOrNull { it.status == "aborted" }
        val screen = PhoneBridge.snapshot()
        val safe = screen.stepScreen(context)
        val state = if (safe.denial != null) JSONObject().put("code", safe.denial) else JSONObject(PhoneBridge.screenJson(screen))
        val rows = receipts.map { JSONObject().put("step", it.index).put("tool", it.tool).put("status", it.status)
            .put("executed", it.executed).put("reason", it.reason ?: JSONObject.NULL) }
        return ToolOutput(if (abort == null) ToolStatus.OK else ToolStatus.DENIED, JSONObject().put("steps", JSONArray(rows))
            .put("reason", abort?.reason ?: JSONObject.NULL).put("screen", state).toString())
    }
}
