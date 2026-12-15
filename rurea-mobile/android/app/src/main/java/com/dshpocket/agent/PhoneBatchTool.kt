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
        error == "BACKGROUND_DISPLAY_LOST" -> "BACKGROUND_DISPLAY_LOST"
        packageName?.let(AppCatalog::isPaymentRestricted) == true || sensitiveReason == "payment confirmation" -> "PAYMENT_HARD_DENIED"
        sensitiveReason == "APP_BLOCKED" || AppAccessPolicy.denial(null, packageName, "phone_do_steps", AgentSettingsStore(context).blockedPackages()) != null -> "APP_BLOCKED"
        packageName == context.packageName -> "SELF_UI_WRITE_DENIED"
        sensitiveReason == "password field" || elements.any { it.isPassword } -> "PASSWORD_FIELD_BLOCKED"
        sensitive || locked || PhoneBridge.isSensitivePackage(packageName) -> "SENSITIVE_SCREEN"
        error != null || packageName == null || windowId < 0 -> "SCREEN_UNAVAILABLE"
        else -> null
    }
    val labels = if (code == null) elements.filterNot { it.masked || it.isPassword }.flatMap {
        if (it.editable) listOf(it.hintText) else listOf(it.text, it.description, it.hintText)
    } else emptyList()
    return StepScreen(packageName, displayId, windowId, OutpostAccessibilityService.fingerprintOf(this), labels, !truncated, code)
}

internal class PhoneBatchTool(private val context: Context, private val interrupt: () -> String?,
    private val ledger: CheckpointLedger, private val lookup: (String, String) -> PlaybookRule?,
    private val handoff: (String) -> Boolean,
    private val child: (ToolCall, Boolean, () -> String?) -> ToolResult) : AgentTool {
    private var stagnant = 0
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec("phone_do_steps", "Execute 1-8 steps. For consecutive browsing scrolls use distinct new expect labels and wait_stable=true on every step only when each destination is known. Verify the final page. For collection, demonstrated routes and side effects, set route={package,source,item,value?}; each step has rule (saved name or exact page/control landmarks). Use {{item}} or {{value}} in rules. Set postCheck to an observable exact label, postGone for disappearance, idempotencyCheck to an item-specific applied state, retryCondition to explicit evidence it was not applied. A verified route needs no element ordinal. Reissue the same route after handoff. Legacy steps accept previously observed element IDs and wait conditions.", mapOf(
        "type" to "object", "required" to listOf("steps"), "properties" to mapOf(
            "route" to mapOf("type" to "object", "required" to listOf("package", "item"), "properties" to
                listOf("package", "source", "item", "value").associateWith { mapOf("type" to "string") }),
            "noProgressLimit" to mapOf("type" to "integer", "minimum" to 1, "maximum" to 8, "default" to 2), "steps" to mapOf(
            "type" to "array", "minItems" to 1, "maxItems" to 8, "items" to mapOf("type" to "object", "required" to listOf("tool"),
                "properties" to mapOf("tool" to mapOf("type" to "string", "enum" to BatchStepRunner.tools.toList()),
                    "rule" to mapOf("oneOf" to listOf(mapOf("type" to "string"), PlaybookRule.schema)),
                    "arguments" to mapOf("type" to "object"), "expect" to mapOf("type" to "string"), "expect_gone" to mapOf("type" to "string"),
                    "expect_package" to mapOf("type" to "string"), "wait_stable" to mapOf("type" to "boolean"), "timeoutSeconds" to mapOf("type" to "integer", "maximum" to 15)))))))

    override fun execute(call: ToolCall): ToolOutput {
        if (call.arguments.containsKey("route")) return verified(call)
        if (ledger.stopReason() != null) return ToolOutput(ToolStatus.DENIED, ledger.summary())
        val limit = call.arguments["noProgressLimit"] ?: 2
        if (limit !is Number || limit.toDouble() != limit.toInt().toDouble() || limit.toInt() !in 1..8) return ToolOutput(ToolStatus.ERROR, "INVALID_BATCH")
        val steps = try { BatchStepRunner.parse(call.arguments["steps"]) } catch (_: IllegalArgumentException) {
            return ToolOutput(ToolStatus.ERROR, "INVALID_BATCH")
        }
        val verifiedScrolls = BatchStepRunner.verifiesScrolls(steps)
        val published = PhoneBridge.publishedSnapshot()
        fun snapshot() = PhoneBridge.snapshot().stepScreen(context)
        fun await(step: BatchStepRunner.Step, before: StepScreen): String? {
            var observed: PhoneSnapshot? = null
            val result = step.wait.await(before, {
                PhoneBridge.snapshot().also { observed = it }.stepScreen(context)
            }, interrupt, SystemClock::elapsedRealtime, { PhoneScreenEvents.version }, PhoneScreenEvents::await)
            if (result == null && verifiedScrolls && step !== steps.last()) {
                val settled = observed ?: return "SCREEN_UNAVAILABLE"
                PhoneBridge.publishScreen(settled, emptySet())
            }
            return result
        }
        val receipts = BatchStepRunner.run(steps, ::snapshot, interrupt, execute = { i, step, before ->
            val target = published?.elements?.find { it.id == step.args["element"] }
            if (step.tool == "phone_tap" && target != null && listOf(target.text, target.description, target.resourceId.substringAfterLast('/')).any {
                    ActionSafetyPolicy.isPublicationLabel(it) || it.trim().lowercase() in setOf("保存", "提交", "save", "submit") }) {
                return@run "VERIFIED_ROUTE_REQUIRED"
            }
            val args = if (step.tool == "phone_wait_for") mapOf("expect" to step.wait.expect, "expect_gone" to step.wait.gone,
                "expect_package" to step.wait.pkg, "timeoutSeconds" to step.wait.timeoutMs / 1000, "wait_stable" to step.wait.stable) else step.args
            if (verifiedScrolls && before.labels.any { step.wait.expect.orEmpty() in it }) return@run "TARGET_ALREADY_VISIBLE"
            val result = child(ToolCall(call.id + "/" + (i+1), step.tool, args), verifiedScrolls) {
                val live = PhoneBridge.snapshot()
                val element = args["element"] as? String
                val original = published?.elements?.firstOrNull { it.id == element }
                interrupt() ?: live.stepScreen(context).changeFrom(before, null) ?: if (verifiedScrolls &&
                    OutpostAccessibilityService.fingerprintOf(live) != before.fingerprint) "STALE_SCREEN" else if (element != null &&
                    (original == null || published.packageName != live.packageName || published.windowId != live.windowId ||
                        original != live.elements.firstOrNull { it.id == element })) "STALE_NODE" else null
            }
            if (result.status == ToolStatus.OK) null else result.content.substringBefore(':').substringBefore(' ').takeIf { it.matches(Regex("[A-Za-z_]{1,64}")) } ?: "CHILD_FAILED"
        }, wait = { step, before ->
            val reason = if (step.tool == "phone_wait_for") snapshot().changeFrom(before, step.wait.pkg) else await(step, before)
            if (reason == "WAIT_TIMEOUT") {
                val page = observeRoutePage(context, true).second
                val current = page.screen
                val condition = step.wait
                interrupt() ?: page.unsafe(before.display) ?: current.changeFrom(before, condition.pkg) ?: if (!condition.stable &&
                    (condition.pkg == null || condition.pkg == current.pkg) &&
                    (condition.expect == null || current.labels.any { condition.expect.orEmpty() in it }) &&
                    (condition.gone == null || current.complete && current.labels.any(String::isNotBlank) && current.labels.none { condition.gone.orEmpty() in it })) null else reason
            } else if (reason == null && step.tool != "phone_wait_for" && !step.wait.required) {
                val after = snapshot()
                if (before.pkg == after.pkg && before.window == after.window && before.labels == after.labels) stagnant++ else stagnant = 0
                if (stagnant >= limit.toInt()) {
                    val again = observeRoutePage(context, true).second
                    interrupt() ?: again.unsafe(before.display) ?: if (again.screen.pkg == before.pkg && again.screen.window == before.window &&
                        snapshot().labels == before.labels) "NO_PROGRESS" else null
                } else null
            } else reason
        },
            observed = published?.stepScreen(context))
        val abort = receipts.firstOrNull { it.status == "aborted" }
        val screen = PhoneBridge.snapshot()
        val safe = screen.stepScreen(context)
        val state = if (safe.denial != null) JSONObject().put("code", safe.denial) else JSONObject(PhoneBridge.screenJson(screen))
        if (abort?.reason in setOf("WAIT_TIMEOUT", "NO_PROGRESS")) {
            ledger.stop("第 "+abort!!.index+" 步 · "+abort.tool, abort.reason!!, safe.denial ?: safe.labels.filter(String::isNotBlank).take(4).joinToString("、"))
            if (interrupt() == null && handoff(ledger.summary()) && interrupt() == null) {
                val current = observeRoutePage(context, false).second
                if (current.unsafe(safe.display) == null) ledger.clearStop()
            }
        }
        val rows = receipts.map { JSONObject().put("step", it.index).put("tool", it.tool).put("status", it.status)
            .put("executed", it.executed).put("reason", it.reason ?: JSONObject.NULL) }
        return ToolOutput(if (abort == null) ToolStatus.OK else ToolStatus.DENIED, JSONObject().put("steps", JSONArray(rows))
            .put("reason", abort?.reason ?: JSONObject.NULL).put("screen", state).toString())
    }

    private fun verified(call: ToolCall): ToolOutput {
        val plan = VerifiedPhoneSteps.parse(call.arguments, lookup)
        var bound: PhoneSnapshot? = null
        fun observe(ocr: Boolean): RoutePage {
            val (raw, page) = observeRoutePage(context, ocr)
            bound = raw
            return page
        }
        fun settled(): RoutePage {
            var current = observe(false)
            val first = current.screen
            if (current.unsafe(first.display) != null) return current
            val reason = StepWaitPolicy.parse(mapOf("wait_stable" to true)).await(first,
                { PhoneBridge.snapshot().stepScreen(context) }, interrupt, SystemClock::elapsedRealtime,
                { PhoneScreenEvents.version }, PhoneScreenEvents::await)
            current = observe(false)
            val changed = current.screen.changeFrom(first, null)
            if (changed != null) return current.copy(screen = current.screen.copy(denial = changed))
            return if (reason == null) current else current.copy(screen = current.screen.copy(denial = reason))
        }
        val runner = VerifiedPhoneSteps(ledger, ::observe, interrupt, ::settled) { i, tool, args, before, mark ->
            val original = requireNotNull(bound)
            PhoneBridge.publishScreen(original)
            child(ToolCall(call.id + "/" + (i + 1), tool, args), false) {
                val current = observeRoutePage(context, false).second
                interrupt() ?: current.unsafe(before.screen.display) ?: if (current.screen.window != before.screen.window ||
                    current.screen.fingerprint != before.screen.fingerprint) "STALE_NODE" else mark()
            }
        }
        var result = runner.run(plan)
        val reason = result.failure?.reason
        if (reason != null && reason !in setOf("BACKGROUND_DISPLAY_LOST", "CANCELLED", "skipped_for_new_message", "PAYMENT_HARD_DENIED", "APP_BLOCKED", "SELF_UI_WRITE_DENIED") &&
            interrupt() == null && handoff(ledger.summary()) && interrupt() == null) {
            result = runner.run(plan)
        }
        val rows = result.receipts.map { JSONObject().put("step", it.index).put("tool", it.tool).put("status", it.status)
            .put("executed", it.executed).put("reason", it.reason ?: JSONObject.NULL) }
        return ToolOutput(if (result.failure == null) ToolStatus.OK else ToolStatus.DENIED, JSONObject()
            .put("steps", JSONArray(rows)).put("reason", result.failure?.reason ?: JSONObject.NULL)
            .put("seen", result.seen).put("observations", result.observations).put("secondObservations", result.secondObservations)
            .put("checkpoint", ledger.summary())
            .put("entries", JSONArray(ledger.entries().takeLast(32).map { JSONObject(it.json().toString()).apply { remove("signature") } })).toString())
    }
}

internal fun observeRoutePage(context: Context, ocr: Boolean): Pair<PhoneSnapshot, RoutePage> {
    val raw = PhoneBridge.snapshot()
    val screen = raw.stepScreen(context)
    val bounds = if (screen.denial == null) OutpostAccessibilityService.instance?.unobscuredBounds(raw.displayId, raw.windowId, false) else null
    val labels = if (bounds != null && ocr) PhoneOcr.supplement(context, raw, explicit = true) else null
    val extra = if (labels == null) emptyList() else List(labels.length()) { labels.getJSONObject(it).getString("text") }
    val controls = if (bounds == null) emptyList() else raw.elements.filter { it.enabled && !it.masked && !it.isPassword && bounds.contains(it.bounds.centerX(), it.bounds.centerY()) }.map {
        RouteControl(it.id, it.resourceId, listOf(it.text.takeUnless { _ -> it.editable }.orEmpty(), it.description, it.hintText), it.editable, it.clickable)
    }
    return raw to RoutePage(screen.copy(labels = (screen.labels + extra).filter(String::isNotBlank).distinct()), controls,
        OutpostAccessibilityService.collectionPageFingerprint(raw), bounds == null)
}
