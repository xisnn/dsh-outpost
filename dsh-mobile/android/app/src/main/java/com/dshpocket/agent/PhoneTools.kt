package com.dshpocket.agent

import android.content.Context
import android.util.Base64
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.AppPlaybookStore
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.PhoneCoordinatePolicy
import com.dshpocket.agent.core.PhoneOpenPolicy
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus

fun interface HandoffGate {
    /** Blocks until the user resumes or stops; true means resume. */
    fun await(reason: String): Boolean
}

/** P6-2 phone tools. Element ids replace model-supplied coordinates. */
class PhoneTools(
    private val context: Context,
    private val installedApps: () -> List<AppCatalog.InstalledApp>,
    private val appPlaybooks: AppPlaybookStore,
    private val handoff: HandoffGate,
) {
    fun all(): List<AgentTool> = listOf(
        PhoneScreenTool(handoff),
        PhoneScreenshotTool(context, handoff),
        PhoneAppsTool(installedApps, appPlaybooks),
        PhoneOpenTool(context, handoff, appPlaybooks),
        PhoneTapTool(handoff),
        PhoneTapXyTool(context, handoff),
        PhoneTypeTool(handoff),
        PhoneScrollTool(handoff),
        PhoneKeyTool(handoff),
        PhoneHandoffTool(handoff),
    )
}

private fun guard(handoff: HandoffGate): ToolOutput? {
    val screen = PhoneBridge.stableSnapshot()
    if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
    if (ActionSafetyPolicy.isPaymentPackage(screen.packageName)) {
        return ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment or banking app is hard-denied")
    }
    if (screen.locked) {
        return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone before using phone tools")
    }
    if (screen.sensitive) {
        val reason = screen.sensitiveReason ?: "sensitive screen"
        val resumed = handoff.await("需要你接管手机：$reason")
        return ToolOutput(
            ToolStatus.DENIED,
            "SENSITIVE_SCREEN: $reason; the action was not executed" +
                if (resumed) " (handoff resumed)" else " (handoff stopped)",
        )
    }
    return null
}

private fun screenOutput(prefix: String, allowEmptyWindowOnDisplayId: Int? = null): ToolOutput {
    val screen = PhoneBridge.stableSnapshot()
    if (screen.error == null) return ToolOutput(ToolStatus.OK, "$prefix\n" + PhoneBridge.screenJson(screen))
    if (allowEmptyWindowOnDisplayId != null && screen.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW") {
        val empty = PhoneSnapshot(
            screenId = 0,
            packageName = null,
            elements = emptyList(),
            sensitive = false,
            sensitiveReason = null,
            locked = false,
            truncated = false,
            error = null,
            displayId = allowEmptyWindowOnDisplayId,
        )
        return ToolOutput(ToolStatus.OK, "$prefix\n" + PhoneBridge.screenJson(empty))
    }
    return ToolOutput(ToolStatus.ERROR, "$prefix\n${screen.error}")
}

/**
 * A successful back/home can close the last app on a virtual display. The
 * display stays alive but has no application window, so the post-key snapshot
 * legitimately reports ACCESSIBILITY_NO_ACTIVE_WINDOW. The key was already
 * injected; report it as success with an empty screen instead of turning the
 * key into a model-visible error.
 */
private fun keyOutput(prefix: String, displayId: Int): ToolOutput {
    val screen = PhoneBridge.stableSnapshot(attempts = 3, delayMs = 250)
    if (screen.error == null) return ToolOutput(ToolStatus.OK, "$prefix\n" + PhoneBridge.screenJson(screen))
    // Only the legitimate empty-window state gets the empty-screen fallback.
    // ACCESSIBILITY_NOT_CONNECTED means the service died after injection; that
    // is an infrastructure failure the model must see, not a fabricated screen.
    if (screen.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW") {
        val empty = PhoneSnapshot(
            screenId = 0,
            packageName = null,
            elements = emptyList(),
            sensitive = false,
            sensitiveReason = null,
            locked = false,
            truncated = false,
            error = null,
            displayId = displayId,
        )
        return ToolOutput(ToolStatus.OK, "$prefix\n" + PhoneBridge.screenJson(empty))
    }
    return ToolOutput(ToolStatus.ERROR, "$prefix\n${screen.error}")
}

private fun sleepCancellable(totalMs: Long): Boolean {
    var remaining = totalMs
    while (remaining > 0L) {
        if (PhoneBridge.isCancelled()) return false
        val slice = remaining.coerceAtMost(50L)
        try {
            Thread.sleep(slice)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return false
        }
        remaining -= slice
    }
    return !PhoneBridge.isCancelled()
}

private fun stringArgument(call: ToolCall, name: String): String? =
    (call.arguments[name] as? String)?.takeIf { it.isNotBlank() }

private class PhoneScreenTool(private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "phone_screen",
        description = "Read the active phone screen element tree. Use its current IDs or the same IDs from a phone_screenshot SoM legend for later phone actions.",
        parameters = mapOf("type" to "object", "properties" to emptyMap<String, Any>()),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val screen = PhoneBridge.stableSnapshot()
        if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
        if (screen.locked) return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        if (screen.sensitive) {
            val reason = screen.sensitiveReason ?: "sensitive screen"
            val resumed = handoff.await("需要你接管手机：$reason")
            return ToolOutput(
                ToolStatus.DENIED,
                "SENSITIVE_SCREEN: $reason; screen content is not sent to the model" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        return ToolOutput(ToolStatus.OK, PhoneBridge.screenJson(screen))
    }
}

private class PhoneAppsTool(
    private val installedApps: () -> List<AppCatalog.InstalledApp>,
    private val appPlaybooks: AppPlaybookStore,
) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "phone_apps",
        description = "List launchable apps, or pass a query to search installed apps by name, category, or capability. " +
            "Never recommend apps marked [支付受限] for payment or banking.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf("query" to mapOf("type" to "string")),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val apps = installedApps()
        val query = stringArgument(call, "query")
        if (query != null) {
            val matches = appPlaybooks.searchCatalog(query, apps)
            val content = matches.joinToString("\n") { appCatalogLine(it.label, it.packageName, it, includeUnknown = true) }
            return ToolOutput(ToolStatus.OK, content.ifBlank { "NO_MATCHING_APPS" })
        }

        val legacyApps = apps.take(PhoneBridge.DEFAULT_APP_LIST_LIMIT)
        if (legacyApps.isEmpty()) return ToolOutput(ToolStatus.OK, "NO_LAUNCHABLE_APPS")
        val metadata = runCatching {
            appPlaybooks.searchCatalog(null, legacyApps, limit = legacyApps.size).associateBy { it.packageName }
        }.getOrDefault(emptyMap())
        val content = legacyApps.joinToString("\n") { app ->
            appCatalogLine(app.label, app.packageName, metadata[app.packageName])
        }
        return ToolOutput(ToolStatus.OK, content)
    }

    private fun appCatalogLine(
        label: String,
        packageName: String,
        match: AppCatalog.Match?,
        includeUnknown: Boolean = false,
    ): String = buildString {
        append(label).append('\t').append(packageName)
        if (match != null) {
            if ((match.source != null || includeUnknown) && match.summary.isNotBlank()) {
                append('\t').append(match.summary)
            }
            if (match.keywords.isNotEmpty()) append("\t标签 ").append(match.keywords.joinToString("、"))
            if (match.hasPlaybook) append("\t[已建手册]")
        }
        if (match?.paymentRestricted == true || AppCatalog.isPaymentRestricted(packageName)) append("\t[支付受限]")
    }
}

private class PhoneOpenTool(
    private val context: Context,
    private val handoff: HandoffGate,
    private val appPlaybooks: AppPlaybookStore,
) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "phone_open",
        description = "Open a launchable app by package name. Non-sensitive apps run autonomously; system/security settings require approval; payment apps are hard-denied.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf("package" to mapOf("type" to "string")),
            "required" to listOf("package"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        // Do not reject just because DSH itself is in front: this tool's job is
        // to leave the DSH app. Other phone tools still guard the active screen.
        val before = PhoneBridge.stableSnapshot()
        // A live background display may have no application window between
        // apps. Opening a target is exactly how it gets one, so tolerate only
        // that specific state; any other error still fails closed.
        val emptyBackgroundWindow = before.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW" &&
            PhoneBridge.isBackground() && PhoneBridge.currentDisplayId() > 0
        if (before.error != null && !emptyBackgroundWindow) {
            return ToolOutput(ToolStatus.ERROR, before.error)
        }
        if (before.error == null && before.locked) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        }
        val packageName = stringArgument(call, "package")
            ?: return ToolOutput(ToolStatus.ERROR, "INVALID_PACKAGE")
        // P4-0.1 P0-3B: refuse BEFORE launching. The old flow started the target
        // and only then noticed it was sensitive, i.e. the sensitive page was
        // already on screen before the tool reported DENIED.
        val preLaunch = PhoneOpenPolicy.preLaunchRefusal(
            packageName,
            sensitiveTarget = PhoneBridge.isSensitivePackage(packageName),
            locked = before.error == null && before.locked,
        )
        if (preLaunch != null) {
            if (preLaunch.startsWith("OPEN_SENSITIVE_PACKAGE")) {
                val resumed = handoff.await("打开的是系统或安全设置，需要你接管手机")
                return ToolOutput(
                    ToolStatus.DENIED,
                    "$preLaunch" + if (resumed) " (handoff resumed)" else " (handoff stopped)",
                )
            }
            return ToolOutput(ToolStatus.ERROR, preLaunch)
        }
        val result = PhoneBridge.openApp(context, packageName)
        if (result != "OK") return ToolOutput(ToolStatus.ERROR, result)
        if (PhoneBridge.isSensitivePackage(packageName)) {
            if (!sleepCancellable(500)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
            val resumed = handoff.await("打开的是系统或安全设置，需要你接管手机")
            return ToolOutput(
                ToolStatus.DENIED,
                "OPENED_SENSITIVE: $packageName; system or security settings" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        // The launch command returns before the target activity is drawn. Wait
        // for the requested package instead of returning the previous app.
        val screen = PhoneBridge.waitForPackage(packageName, attempts = 20, delayMs = 250)
        if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
        if (screen.packageName != packageName) {
            return ToolOutput(
                ToolStatus.ERROR,
                "OPEN_TIMEOUT: $packageName did not become foreground\n" + PhoneBridge.screenJson(screen),
            )
        }
        if (screen.sensitive) {
            val reason = screen.sensitiveReason ?: "sensitive screen"
            val resumed = handoff.await("打开后进入敏感页面，需要你接管：$reason")
            return ToolOutput(
                ToolStatus.DENIED,
                "OPENED_SENSITIVE: $packageName; $reason" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        val screenContent = "OPENED $packageName\n" + PhoneBridge.screenJson(screen)
        val playbook = if (!screen.locked && !PhoneBridge.isCancelled() && !AppCatalog.isPaymentRestricted(packageName)) {
            runCatching { appPlaybooks.get(packageName)?.renderForPrompt() }.getOrNull()
        } else {
            null
        }
        val content = if (playbook.isNullOrBlank()) screenContent else "$screenContent\n\n$playbook"
        return ToolOutput(ToolStatus.OK, content)
    }
}

private class PhoneTapTool(private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "phone_tap",
        description = "Tap the exact element ID shown by phone_screen or the phone_screenshot SoM legend. Balanced mode can tap verified in-app browsing controls autonomously. Other taps require approval, and payment actions are hard-denied.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "element" to mapOf("type" to "string"),
                "requireApproval" to mapOf("type" to "boolean", "description" to "Ask the user before retrying a tap that needs a gesture."),
            ),
            "required" to listOf("element"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput = executeTap(call, autonomous = false)

    override fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict): ToolOutput =
        executeTap(call, autonomous = verdict.tier == ActionSafetyPolicy.Tier.AUTONOMOUS)

    private fun executeTap(call: ToolCall, autonomous: Boolean): ToolOutput {
        guard(handoff)?.let { return it }
        val element = stringArgument(call, "element")
            ?: return ToolOutput(ToolStatus.ERROR, "INVALID_ELEMENT")
        val result = OutpostAccessibilityService.instance?.tap(element, PhoneBridge.currentDisplayId(), autonomous)
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result == "PAYMENT_HARD_DENIED" || result == "PASSWORD_FIELD_BLOCKED") return ToolOutput(ToolStatus.DENIED, result)
        if (result == "TAP_APPROVAL") return ToolOutput(ToolStatus.ERROR, "$result: retry with requireApproval=true if needed")
        if (result != "OK" && result != "OK_GESTURE") return ToolOutput(ToolStatus.ERROR, result)
        if (!sleepCancellable(350)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return screenOutput("TAPPED $element ($result)")
    }
}

private class PhoneTypeTool(private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "phone_type",
        description = "Set text in an editable element from phone_screen or the phone_screenshot SoM legend. Balanced mode can enter a short single-line query in a verified search box by ID. Other input, including the focused-field shortcut without an ID, requires approval. Payment text and screens are hard-denied.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "element" to mapOf("type" to "string"),
                "text" to mapOf("type" to "string"),
                "requireApproval" to mapOf("type" to "boolean", "description" to "Ask the user before retrying input that requires focus or another fallback."),
            ),
            "required" to listOf("text"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput = executeType(call, autonomous = false)

    override fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict): ToolOutput =
        executeType(call, autonomous = verdict.tier == ActionSafetyPolicy.Tier.AUTONOMOUS)

    private fun executeType(call: ToolCall, autonomous: Boolean): ToolOutput {
        guard(handoff)?.let { return it }
        val text = call.arguments["text"] as? String ?: return ToolOutput(ToolStatus.ERROR, "INVALID_TEXT")
        val element = stringArgument(call, "element")
        val result = OutpostAccessibilityService.instance?.type(element, text, PhoneBridge.currentDisplayId(), autonomous)
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result == "PAYMENT_HARD_DENIED") return ToolOutput(ToolStatus.DENIED, result)
        if (result == "PASSWORD_FIELD_BLOCKED") {
            val resumed = handoff.await("需要你接管手机：密码输入框")
            return ToolOutput(
                ToolStatus.DENIED,
                "PASSWORD_FIELD: the action was not executed" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        if (result == "TYPE_APPROVAL") return ToolOutput(ToolStatus.ERROR, "$result: retry with requireApproval=true if needed")
        if (result != "OK") return ToolOutput(ToolStatus.ERROR, result)
        if (!sleepCancellable(250)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return screenOutput("TYPED${element?.let { " $it" } ?: ""}")
    }
}

private class PhoneScrollTool(private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "phone_scroll",
        description = "Scroll the first scrollable element (up/down/left/right) for browsing/reading autonomously.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "direction" to mapOf("type" to "string", "enum" to listOf("up", "down", "left", "right")),
            ),
            "required" to listOf("direction"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        guard(handoff)?.let { return it }
        val direction = stringArgument(call, "direction")
            ?: return ToolOutput(ToolStatus.ERROR, "INVALID_DIRECTION")
        val result = OutpostAccessibilityService.instance?.scroll(direction, PhoneBridge.currentDisplayId())
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result != "OK") return ToolOutput(ToolStatus.ERROR, result)
        if (!sleepCancellable(300)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return screenOutput("SCROLLED $direction")
    }
}

private class PhoneKeyTool(private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "phone_key",
        description = "Perform a navigation key (back/home/recents) autonomously without arbitrary keycodes.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "key" to mapOf("type" to "string", "enum" to listOf("back", "home", "recents")),
            ),
            "required" to listOf("key"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val key = stringArgument(call, "key") ?: return ToolOutput(ToolStatus.ERROR, "INVALID_KEY")
        if (PhoneBridge.isUnsupportedBackgroundKey(key, PhoneBridge.currentDisplayId())) {
            return ToolOutput(ToolStatus.ERROR, "BACKGROUND_KEY_UNSUPPORTED")
        }
        guard(handoff)?.let { return it }
        // Re-read at action time like tap/type/scroll: the display may vanish
        // during the guard snapshot, and -1 fails closed instead of targeting
        // a stale display id.
        val displayId = PhoneBridge.currentDisplayId()
        val result = OutpostAccessibilityService.instance?.key(key, displayId)
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result == "OK_DISPLAY_EMPTY") {
            return ToolOutput(ToolStatus.OK, "KEY $key: display empty after injection")
        }
        if (result != "OK") return ToolOutput(ToolStatus.ERROR, result)
        if (!sleepCancellable(500)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return keyOutput("KEY $key", displayId)
    }
}

private class PhoneHandoffTool(private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "phone_handoff",
        description = "Pause and hand the phone back to the user, for example before a login, payment, or sensitive decision. The run resumes only when the user taps continue.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf("reason" to mapOf("type" to "string")),
            "required" to listOf("reason"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val reason = stringArgument(call, "reason") ?: "user handoff requested"
        val resumed = handoff.await("需要你接管手机：$reason")
        return if (resumed) {
            ToolOutput(ToolStatus.OK, "HANDOFF_COMPLETE")
        } else {
            ToolOutput(ToolStatus.DENIED, "HANDOFF_STOPPED")
        }
    }
}

private class PhoneScreenshotTool(
    private val context: Context,
    private val handoff: HandoffGate,
) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "phone_screenshot",
        description = "Capture the active phone display. By default, the screenshot labels controls with the same element IDs as phone_screen and includes a legend. Pass those IDs to phone_tap or phone_type. Set annotate=false for the original image. Use phone_tap_xy only for canvas, games, or controls absent from both the legend and phone_screen.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf("annotate" to mapOf("type" to "boolean", "default" to true)),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val annotate = call.arguments["annotate"] as? Boolean ?: true
        val screen = PhoneBridge.stableSnapshot()
        captureGuard(screen)?.let { return it }
        val shot = PhoneBridge.captureScreenshot(context)
        val original = shot.jpegBytes
        if (shot.error != null || original == null) {
            return ToolOutput(ToolStatus.ERROR, shot.error ?: "SCREENSHOT_EMPTY")
        }
        // Capture and the accessibility tree are separate reads. Recheck privacy
        // after capture, and only bind marks when both snapshots agree.
        val after = PhoneBridge.snapshot()
        captureGuard(after)?.let { return it }
        if (shot.displayId != screen.displayId || shot.displayId != after.displayId ||
            screen.packageName != after.packageName || screen.error != after.error
        ) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_CHANGED_DURING_CAPTURE: capture the current display again")
        }
        val annotated = if (annotate && screen.error == null &&
            OutpostAccessibilityService.fingerprintOf(screen) == OutpostAccessibilityService.fingerprintOf(after)
        ) {
            SomScreenshotRenderer.render(shot, screen)
        } else {
            null
        }
        val b64 = Base64.encodeToString(annotated?.jpegBytes ?: original, Base64.NO_WRAP)
        val guidance = if (annotated != null) {
            PhoneBridge.publishScreen(screen, annotated.elementIds)
            "SoM legend (use these exact IDs with phone_tap/phone_type):\n${annotated.legend}"
        } else {
            "Unmarked screenshot. Read phone_screen for element IDs before using phone_tap or phone_type."
        }
        return ToolOutput(
            status = ToolStatus.OK,
            content = "Captured phone screenshot (image=${shot.width}x${shot.height}, display=${shot.displayWidth}x${shot.displayHeight}, displayId=${shot.displayId}, package=${screen.packageName ?: "unknown"}). Use phone_tap_xy only for controls without an element ID, with coordinates in this ${shot.width}x${shot.height} image.\n$guidance",
            images = listOf(ModelImagePart("image/jpeg", b64)),
        )
    }

    private fun captureGuard(screen: PhoneSnapshot): ToolOutput? {
        if (screen.locked) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        }
        if (ActionSafetyPolicy.isPaymentPackage(screen.packageName)) {
            return ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment or banking app cannot be captured")
        }
        if (screen.sensitive) {
            val reason = screen.sensitiveReason ?: "sensitive screen"
            val resumed = handoff.await("需要你接管手机：$reason")
            return ToolOutput(
                ToolStatus.DENIED,
                "SENSITIVE_SCREEN: $reason; screen image is not sent to the model" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        if (screen.error != null && !(PhoneBridge.isBackground() && screen.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW")) {
            return ToolOutput(ToolStatus.ERROR, screen.error)
        }
        return null
    }
}

private class PhoneTapXyTool(
    private val context: Context,
    private val handoff: HandoffGate,
) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "phone_tap_xy",
        description = "Tap screen coordinates (x, y) measured on the latest phone_screenshot ONLY as a fallback for Canvas, game, or custom-drawn controls absent from phone_screen. Always prefer phone_tap with element ids when available. Requires user approval; payment screens/actions are hard-denied.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "x" to mapOf("type" to "integer"),
                "y" to mapOf("type" to "integer"),
                "reason" to mapOf("type" to "string"),
                "width" to mapOf("type" to "integer"),
                "height" to mapOf("type" to "integer"),
            ),
            "required" to listOf("x", "y", "reason"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val screen = PhoneBridge.stableSnapshot()
        if (screen.locked) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone before using phone tools")
        }
        val reason = stringArgument(call, "reason") ?: "tap visual coordinate"
        if (ActionSafetyPolicy.isPaymentPackage(screen.packageName) || ActionSafetyPolicy.isPaymentText(reason)) {
            return ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment action or screen is hard-denied")
        }
        if (screen.sensitive) {
            val sensitiveWhy = screen.sensitiveReason ?: "sensitive screen"
            val resumed = handoff.await("需要你接管手机：$sensitiveWhy")
            return ToolOutput(
                ToolStatus.DENIED,
                "SENSITIVE_SCREEN: $sensitiveWhy; the action was not executed" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        val displayId = PhoneBridge.currentDisplayId()
        if (displayId < 0) return ToolOutput(ToolStatus.ERROR, "BACKGROUND_DISPLAY_LOST")
        if (screen.error != null && !(PhoneBridge.isBackground() && screen.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW")) {
            return ToolOutput(ToolStatus.ERROR, screen.error)
        }
        val dispDims = PhoneBridge.resolveDisplayDimensions(context, displayId)
            ?: return ToolOutput(ToolStatus.ERROR, "DISPLAY_SIZE_UNAVAILABLE")
        val shotDims = PhoneBridge.recentScreenshotDimensions(displayId)
        val rawX = call.arguments["x"] as? Number
        val rawY = call.arguments["y"] as? Number
        val point = PhoneCoordinatePolicy.resolveDisplayPoint(
            rawX = rawX,
            rawY = rawY,
            explicitWidth = call.arguments["width"] as? Number,
            explicitHeight = call.arguments["height"] as? Number,
            screenshotWidth = shotDims?.first ?: 0,
            screenshotHeight = shotDims?.second ?: 0,
            displayWidth = dispDims.first,
            displayHeight = dispDims.second,
        ).getOrElse { err ->
            return ToolOutput(ToolStatus.ERROR, err.message ?: "INVALID_COORDINATES")
        }
        val result = OutpostAccessibilityService.instance?.tapCoordinates(point.displayX, point.displayY, displayId)
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result != "OK_GESTURE") return ToolOutput(ToolStatus.ERROR, result)
        if (!sleepCancellable(350)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        val allowEmptyDisplayId = if (PhoneBridge.isBackground() && displayId > 0) displayId else null
        return screenOutput(
            "TAPPED_XY (${point.displayX.toInt()}, ${point.displayY.toInt()}) " +
                "[from (${rawX!!.toInt()}, ${rawY!!.toInt()}) in ${point.refWidth}x${point.refHeight}] ($result)",
            allowEmptyWindowOnDisplayId = allowEmptyDisplayId,
        )
    }
}
