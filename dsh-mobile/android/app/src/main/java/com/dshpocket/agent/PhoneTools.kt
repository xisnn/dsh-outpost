package com.dshpocket.agent

import android.content.Context
import android.util.Base64
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AppAccessPolicy
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.AppPlaybook
import com.dshpocket.agent.core.AppPlaybookStore
import com.dshpocket.agent.core.AppShortcutPolicy
import com.dshpocket.agent.core.DisplayDialogGuard
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.PlaybookObservation
import com.dshpocket.agent.core.PlaybookRunTracker
import com.dshpocket.agent.core.PhoneCoordinatePolicy
import com.dshpocket.agent.core.PhoneOpenPolicy
import com.dshpocket.agent.core.SensitiveEscapePolicy
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.AgentTouchTelemetry
import com.dshpocket.agent.core.TouchFeedbackKind
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.background.BackgroundDisplayController

private fun recordElementTouch(bounds: android.graphics.Rect, displayId: Int) {
    val service = OutpostAccessibilityService.instance ?: return
    val (width, height) = service.resolveDisplaySize(displayId) ?: return
    AgentTouchFeedbackBridge.record(AgentTouchTelemetry.record(TouchFeedbackKind.TAP, displayId,
        bounds.exactCenterX(), bounds.exactCenterY(), width, height, label = "点击"))
}

fun interface HandoffGate {
    /** Blocks until the user resumes or stops; true means resume. */
    fun await(reason: String): Boolean
    val unattended: Boolean get() = false

    /** Optional model-facing note about how the handoff ended (R17 takeover). */
    fun lastOutcomeNote(): String? = null
}

/** P6-2 phone tools. Element ids replace model-supplied coordinates. */
internal class PhoneTools(
    private val context: Context,
    private val installedApps: () -> List<AppCatalog.InstalledApp>,
    private val appPlaybooks: AppPlaybookStore,
    private val documents: AgentWorkspaceDocuments,
    private val handoff: HandoffGate,
    /** R27.13 vision roles. Null means no vision model is configured, so the role tools are absent. */
    private val vision: ((com.dshpocket.agent.core.ModelRequest) -> com.dshpocket.agent.core.ModelReply)? = null,
    private val captureInterrupt: () -> String? = { null },
    private val scrollHasStableCheck: () -> Boolean = { false },
) {
    private val screenshot = PhoneScreenshotTool(context, captureInterrupt)

    fun all(): List<AgentTool> = listOf(
        PhoneScreenTool(context, handoff),
        screenshot,
        PhoneAppsTool(installedApps, appPlaybooks),
        PhoneOpenTool(context, handoff, appPlaybooks),
        AppShortcutOpenTool(context, handoff, appPlaybooks),
        PhoneTapTool(handoff, documents),
        PhoneTapXyTool(context, handoff),
        PhoneGestureTool { result -> screenOutput(result) },
        PhoneTypeTool(handoff),
        PhoneScrollTool(handoff, scrollHasStableCheck),
        PhoneKeyTool(handoff),
        PhoneHandoffTool(handoff),
    ) + (vision?.let { PhoneVisionTools(screenshot, it).all() } ?: emptyList())
}

/** R27.13: an action result carries what changed on screen, not the whole tree. */
private fun actionReceipt(screen: PhoneSnapshot): String {
    val json = org.json.JSONObject(PhoneBridge.screenJson(screen))
    json.put("treeChanges", org.json.JSONObject(PhoneTreeReceipts.changes(screen).toJson().toString()))
    return json.toString()
}

private fun guard(handoff: HandoffGate, screen: PhoneSnapshot = PhoneBridge.stableSnapshot()): ToolOutput? {
    if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
    if (ActionSafetyPolicy.isPaymentPackage(screen.packageName)) {
        return ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment or banking app is hard-denied")
    }
    if (screen.sensitiveReason == "APP_BLOCKED") {
        return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName!!))
    }
    if (screen.locked) {
        return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone before using phone tools")
    }
    if (screen.sensitive) {
        val reason = screen.sensitiveReason ?: "sensitive screen"
        // R16.1: no automatic handoff loop. The model gets a clear recovery
        // path (open a safe app or press Back/Home) and can escape by itself,
        // which is the only workable flow on a virtual secondary display.
        return ToolOutput(
            ToolStatus.DENIED,
            SensitiveEscapePolicy.sensitiveDenial(reason, "the action was not executed"),
        )
    }
    return null
}

private fun screenOutput(
    prefix: String,
    allowEmptyWindowOnDisplayId: Int? = null,
    navigation: PlaybookObservation.Navigated? = null,
): ToolOutput {
    val screen = PhoneBridge.stableSnapshot()
    if (screen.sensitiveReason == "APP_BLOCKED") return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName.orEmpty()))
    if (ActionSafetyPolicy.isPaymentPackage(screen.packageName)) return paymentDenied()
    if (screen.error == null) return ToolOutput(
        ToolStatus.OK, "$prefix\n" + actionReceipt(screen),
        playbookObservation = navigation?.takeIf {
            it.packageName == screen.packageName && !screen.locked && !screen.sensitive &&
                !PhoneBridge.isCancelled() && !PhoneBridge.isSensitivePackage(it.packageName) &&
                !AppCatalog.isPaymentRestricted(it.packageName)
        },
    )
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
    if (screen.sensitiveReason == "APP_BLOCKED") return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName.orEmpty()))
    if (ActionSafetyPolicy.isPaymentPackage(screen.packageName)) return paymentDenied()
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

private class PhoneScreenTool(private val context: Context, private val handoff: HandoffGate) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "phone_screen",
        description = "Read the active phone screen element tree. Use its current IDs or the same IDs from a phone_screenshot SoM legend for later phone actions.",
        parameters = mapOf("type" to "object", "properties" to mapOf(
            "offset" to mapOf("type" to "integer", "minimum" to 0, "maximum" to 119,
                "description" to "Start at this node index in a fresh observation. Use nextOffset only if still on the same page."),
            "ocr" to mapOf("type" to "boolean", "description" to "Read visible text using offline OCR, including dense screens."))),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val offset = call.arguments["offset"] ?: 0
        if (offset !is Number || offset.toDouble() !in 0.0..119.0 || offset.toDouble() % 1.0 != 0.0) {
            return ToolOutput(ToolStatus.ERROR, "INVALID_OFFSET")
        }
        val screen = PhoneBridge.stableSnapshot()
        if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
        if (screen.sensitiveReason == "APP_BLOCKED") {
            return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName!!))
        }
        if (screen.locked) return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        if (screen.sensitive) {
            val reason = screen.sensitiveReason ?: "sensitive screen"
            if (screen.displayId > 0 && DisplayDialogGuard.isSystemSecurityPackage(screen.packageName)) {
                // R17.2: a system security dialog trapped on the virtual display
                // yields to the user via takeover; it is never auto-clicked.
                val resumed = handoff.await(DisplayDialogGuard.YIELD_HINT)
                return ToolOutput(
                    ToolStatus.DENIED,
                    "SYSTEM_DIALOG_ON_BACKGROUND: " + reason +
                        if (resumed) " (handoff resumed)" else " (handoff stopped)",
                )
            }
            return ToolOutput(
                ToolStatus.DENIED,
                SensitiveEscapePolicy.sensitiveDenial(reason, "screen content is not sent to the model"),
            )
        }
        // R27.13: whether to read the text on screen is decided by tree quality, not by a timer.
        val assessment = PhoneTreeReceipts.assess(screen, call.arguments["ocr"] == true)
        val lines = if (assessment.readsText) PhoneOcr.supplement(context, screen, true) else null
        val fresh = PhoneBridge.snapshot()
        guard(handoff, fresh)?.let { return it }
        val result = org.json.JSONObject(PhoneBridge.screenJson(fresh))
        if (offset.toInt() > 0) result.put("offset", offset.toInt())
        if (screen.windowId != fresh.windowId || OutpostAccessibilityService.fingerprintOf(screen) != OutpostAccessibilityService.fingerprintOf(fresh)) return ToolOutput(ToolStatus.OK, result.toString())
        // An explicit observe is the only place the whole tree is returned, grouped by window.
        result.put("tree", org.json.JSONObject(PhoneTreeReceipts.observe(fresh)))
        result.put("treeQuality", assessment.decision.name.lowercase())
        result.put("treeQualityReason", assessment.reason)
        if (assessment.readsText) {
            val dims = PhoneBridge.resolveDisplayDimensions(context, fresh.displayId) ?: (1 to 1)
            val supplement = PhoneTreeReceipts.visibleText(fresh, lines, dims.first, dims.second)
            result.put("visibleText", org.json.JSONArray(supplement.visibleText))
            result.put("textStatus", supplement.status.name.lowercase())
            if (lines != null && lines.length() > 0) result.put("ocrLines", lines)
        }
        return ToolOutput(ToolStatus.OK, result.toString())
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
        if (match?.paymentRestricted == true || AppCatalog.isPaymentRestricted(packageName)) {
            append("\t[支付受限]")
        } else {
            val shortcutIds = AppShortcutPolicy.templateHints(packageName)
            if (shortcutIds.isNotEmpty()) append("\t直达 ").append(shortcutIds.joinToString("、"))
        }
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
        if (before.locked || PhoneBridge.isDeviceLocked(context)) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        }
        val packageName = stringArgument(call, "package")
            ?: return ToolOutput(ToolStatus.ERROR, "INVALID_PACKAGE")
        if (AppCatalog.isPaymentRestricted(packageName)) return paymentDenied()
        if (packageName in AgentSettingsStore(context).blockedPackages()) {
            return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(packageName))
        }
        // R16.1: opening a verified safe DIFFERENT app is an escape from a
        // sensitive or payment foreground. Staying on the same blocked page
        // is still refused; the target itself is fully validated below.
        val sameTarget = packageName == before.packageName
        if (before.packageName?.let(AppCatalog::isPaymentRestricted) == true && sameTarget) return paymentDenied()
        if (openScreenSensitive(context, before) && sameTarget) {
            return sensitiveOpen(handoff, "SENSITIVE_SCREEN", before.sensitiveReason ?: "当前页面需要接管")
        }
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
        if (AppCatalog.isPaymentRestricted(packageName)) return paymentDenied()
        val result = PhoneBridge.openApp(context, packageName)
        if (result != "OK") return navigationError(packageName, result)
        return openedAppResult(context, handoff, appPlaybooks, packageName, previousBlocked = before.packageName.takeIf { before.sensitiveReason == "APP_BLOCKED" })
    }
}

internal class AppShortcutOpenTool(
    private val context: Context,
    private val handoff: HandoffGate,
    private val appPlaybooks: AppPlaybookStore,
) : AgentTool {
    override val risk = ToolRisk.PHONE
    override val spec = ToolSpec(
        name = "app_shortcut_open",
        description = "Open a verified read-only shortcut in a specific installed app. Use either a listed shortcutId " +
            "and optional short query, or an allowed HTTPS url. If unresolved, use phone_open then phone_screenshot.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "package" to mapOf("type" to "string"),
                "shortcutId" to mapOf("type" to "string"),
                "query" to mapOf("type" to "string", "maxLength" to 80),
                "url" to mapOf("type" to "string"),
            ),
            "required" to listOf("package"),
            "oneOf" to listOf(mapOf("required" to listOf("shortcutId")), mapOf("required" to listOf("url"))),
            "additionalProperties" to false,
        ),
    )

    fun validate(call: ToolCall, packageName: String): AppShortcutPolicy.Validated? {
        if (listOf("shortcutId", "query", "url").any { it in call.arguments && call.arguments[it] !is String }) return null
        val shortcutId = call.arguments["shortcutId"] as? String
        val query = call.arguments["query"] as? String
        val url = call.arguments["url"] as? String
        val builtIn = AppShortcutPolicy.validate(packageName, shortcutId, query, url)
        if (builtIn != null || url == null || shortcutId != null || query != null || !AppShortcutPolicy.isSafeHttps(url)) {
            return builtIn
        }
        val saved = runCatching { appPlaybooks.get(packageName)?.shortcuts }.getOrNull().orEmpty()
        return AppShortcutPolicy.validate(packageName, url = url, savedShortcuts = saved)
    }

    override fun execute(call: ToolCall): ToolOutput {
        val packageName = stringArgument(call, "package") ?: return ToolOutput(ToolStatus.ERROR, "INVALID_PACKAGE")
        val payment = ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(spec.name, risk, call.arguments))
        if (payment.tier == ActionSafetyPolicy.Tier.HARD_DENY) return paymentDenied()
        if (PhoneBridge.isSensitivePackage(packageName)) {
            return sensitiveOpen(handoff, "SHORTCUT_SENSITIVE_PACKAGE", "打开的是系统或安全设置")
        }
        if (PhoneBridge.installedTarget(context, packageName) == null) return ToolOutput(ToolStatus.ERROR, "APP_NOT_INSTALLED")
        val shortcut = validate(call, packageName) ?: return ToolOutput(ToolStatus.DENIED, "SHORTCUT_REJECTED: use a verified read-only app link")
        if (PhoneBridge.isDeviceLocked(context)) return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        val before = PhoneBridge.stableSnapshot()
        if (before.locked) return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        // R16.1: a validated shortcut into a DIFFERENT safe app may escape a
        // sensitive foreground; the same blocked page still requires handoff.
        if (before.packageName?.let(AppCatalog::isPaymentRestricted) == true &&
            packageName == before.packageName
        ) return paymentDenied()
        if (openScreenSensitive(context, before) && packageName == before.packageName) {
            return sensitiveOpen(handoff, "SENSITIVE_SCREEN", before.sensitiveReason ?: "当前页面需要接管")
        }
        val emptyDisplay = before.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW" && before.displayId > 0
        if (before.error != null && !emptyDisplay) return ToolOutput(ToolStatus.ERROR, before.error)
        val launch = PhoneBridge.openShortcut(context, shortcut, before.displayId)
        if (launch == "PAYMENT_HARD_DENIED") return paymentDenied()
        if (launch == "SHORTCUT_UNRESOLVED") {
            return navigationError(packageName, launch, "use phone_open and phone_screenshot to browse the app")
        }
        if (launch != "OK") return ToolOutput(ToolStatus.ERROR, launch)
        // A same-package Intent can be delivered to the currently visible activity.
        // Give it time to update before reading the target screen.
        if (!sleepCancellable(350)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        val shortcutHint = when (shortcut.shortcutId) {
            "home" -> PlaybookRunTracker.Hint.SHORTCUT_HOME
            "search" -> PlaybookRunTracker.Hint.SHORTCUT_SEARCH
            else -> PlaybookRunTracker.Hint.SHORTCUT_LINK
        }
        return openedAppResult(context, handoff, appPlaybooks, packageName, shortcutFrom = before, shortcutHint = shortcutHint)
    }
}

// The accessibility service masks Outpost itself. Leaving its own app is allowed,
// subject to the lock and password checks, and never exposes its content.
internal fun openScreenSensitive(context: Context, screen: PhoneSnapshot): Boolean =
    screen.sensitive && (screen.packageName != context.packageName || screen.elements.any { it.isPassword })

private fun paymentDenied() = ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment or banking action is hard-denied")

private fun sensitiveOpen(handoff: HandoffGate, code: String, reason: String): ToolOutput {
    val resumed = handoff.await("需要你接管手机：$reason")
    val note = handoff.lastOutcomeNote()
    return ToolOutput(
        ToolStatus.DENIED,
        "$code: $reason" + if (resumed) " (handoff resumed)" else " (handoff stopped)" +
            if (resumed && note != null) ": $note" else "",
    )
}

private fun phoneFailureStatus(code: String) = when (code) {
    "APP_BLOCKED", "PAYMENT_HARD_DENIED", "SELF_UI_WRITE_DENIED", "PASSWORD_FIELD_BLOCKED", "SENSITIVE_SCREEN" -> ToolStatus.DENIED
    else -> ToolStatus.ERROR
}

private fun navigationError(packageName: String?, code: String, detail: String? = null) = ToolOutput(
    phoneFailureStatus(code), detail?.let { "$code: $it" } ?: code,
    playbookObservation = PlaybookRunTracker.navigationFailure(packageName, code),
)

private fun openedAppResult(
    context: Context,
    handoff: HandoffGate,
    appPlaybooks: AppPlaybookStore,
    packageName: String,
    shortcutFrom: PhoneSnapshot? = null,
    shortcutHint: PlaybookRunTracker.Hint? = null,
    previousBlocked: String? = null,
): ToolOutput {
    val previousFingerprint = shortcutFrom?.takeIf { it.packageName == packageName }
        ?.let(OutpostAccessibilityService::fingerprintOf)
    val screen = PhoneBridge.waitForPackage(packageName, previousFingerprint = previousFingerprint, ownPackage = context.packageName, previousBlocked = previousBlocked)
    if (PhoneBridge.isCancelled()) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
    if (shortcutFrom != null && shortcutFrom.displayId != screen.displayId) return ToolOutput(ToolStatus.ERROR, "BACKGROUND_DISPLAY_LOST")
    if (screen.locked) return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
    if (screen.packageName?.let(AppCatalog::isPaymentRestricted) == true) return paymentDenied()
    if (screen.sensitiveReason == "APP_BLOCKED") return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName.orEmpty()))
    if (openScreenSensitive(context, screen)) {
        return sensitiveOpen(handoff, "OPENED_SENSITIVE", screen.sensitiveReason ?: "打开后进入敏感页面")
    }
    if (screen.error != null && screen.error != "ACCESSIBILITY_NO_ACTIVE_WINDOW") {
        return ToolOutput(ToolStatus.ERROR, screen.error)
    }
    if (screen.packageName != packageName || screen.error != null) {
        return navigationError(packageName, "OPEN_TIMEOUT", "$packageName did not become foreground")
    }
    if (previousFingerprint != null && OutpostAccessibilityService.fingerprintOf(screen) == previousFingerprint) {
        return navigationError(packageName, "SHORTCUT_UNRESOLVED", "target screen did not change; use phone_open and phone_screenshot")
    }
    val target = PhoneBridge.installedTarget(context, packageName)
    val book = runCatching { target?.app?.let(appPlaybooks::getInstalled) ?: appPlaybooks.get(packageName) }.getOrNull()
    val playbook = book?.renderForPrompt() ?: listOfNotNull(
        AppPlaybook.renderShortcutHints(packageName),
        AppPlaybook.COLLECTION_HINTS,
    ).joinToString("\n")
    val screenContent = "OPENED $packageName\n" + PhoneBridge.screenJson(screen)
    val content = if (playbook.isNullOrBlank()) screenContent else "$screenContent\n\n$playbook"
    val observation = target?.takeIf { it.thirdParty }?.let {
        PlaybookObservation.Opened(it.app, book?.updatedAt, shortcutHint)
    }
    return ToolOutput(ToolStatus.OK, content, playbookObservation = observation)
}

private class PhoneTapTool(
    private val handoff: HandoffGate,
    private val documents: AgentWorkspaceDocuments,
) : AgentTool {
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

    override fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict): ToolOutput = executeTap(
        call,
        autonomous = verdict.tier == ActionSafetyPolicy.Tier.AUTONOMOUS,
        weChatSend = verdict.code == ActionSafetyPolicy.WECHAT_FILE_TRANSFER_AUTONOMOUS,
    )

    private fun executeTap(call: ToolCall, autonomous: Boolean, weChatSend: Boolean = false): ToolOutput {
        val before = PhoneBridge.stableSnapshot()
        guard(handoff, before)?.let { return it }
        val element = stringArgument(call, "element")
            ?: return ToolOutput(ToolStatus.ERROR, "INVALID_ELEMENT")
        var navigation: PlaybookObservation.Navigated? = null
        val displayId = PhoneBridge.currentDisplayId()
        val result = OutpostAccessibilityService.instance?.tap(
            element, displayId, autonomous,
            onTouch = { bounds -> recordElementTouch(bounds, displayId) },
            pendingWeChatDocument = if (weChatSend) ({ documents.pendingWeChatDocument(displayId) }) else null,
            consumeWeChatDocument = if (weChatSend) ({ name -> documents.consumeWeChatDocument(displayId, name) }) else null,
        ) {
            navigation = it.takeIf { it.packageName == before.packageName }
        } ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result == "PAYMENT_HARD_DENIED" || result == "PASSWORD_FIELD_BLOCKED") return ToolOutput(ToolStatus.DENIED, result)
        if (result == "TAP_APPROVAL" || result == "OUTWARD_ACTION_APPROVAL") {
            return ToolOutput(ToolStatus.ERROR, "$result: retry with requireApproval=true if needed")
        }
        if (result != "OK" && result != "OK_GESTURE" && result != "OK_SHELL") return navigationError(before.packageName, result)
        if (!sleepCancellable(350)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return screenOutput("TAPPED $element ($result)", navigation = navigation)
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
        val before = PhoneBridge.stableSnapshot()
        guard(handoff, before)?.let { return it }
        val text = call.arguments["text"] as? String ?: return ToolOutput(ToolStatus.ERROR, "INVALID_TEXT")
        val element = stringArgument(call, "element")
        var navigation: PlaybookObservation.Navigated? = null
        val result = OutpostAccessibilityService.instance?.type(element, text, PhoneBridge.currentDisplayId(), autonomous) {
            navigation = it.takeIf { it.packageName == before.packageName }
        } ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result == "PAYMENT_HARD_DENIED") return ToolOutput(ToolStatus.DENIED, result)
        if (result == "PASSWORD_FIELD_BLOCKED") {
            val resumed = handoff.await("需要你接管手机：密码输入框")
            return ToolOutput(
                ToolStatus.DENIED,
                "PASSWORD_FIELD_BLOCKED: the action was not executed" +
                    if (resumed) " (handoff resumed)" else " (handoff stopped)",
            )
        }
        if (result == "TYPE_APPROVAL") return ToolOutput(ToolStatus.ERROR, "$result: retry with requireApproval=true if needed")
        if (result != "OK") return navigationError(before.packageName, result)
        if (!sleepCancellable(250)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return screenOutput("TYPED${element?.let { " $it" } ?: ""}", navigation = navigation)
    }
}

internal class PhoneScrollTool(private val handoff: HandoffGate, private val stableCheck: () -> Boolean) : AgentTool {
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
        val service = OutpostAccessibilityService.instance ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        val displayId = PhoneBridge.currentDisplayId()
        val dimensions = service.resolveDisplaySize(displayId)
        val result = service.scroll(direction, displayId) { swipe ->
            dimensions?.let { (width, height) ->
                AgentTouchFeedbackBridge.record(AgentTouchTelemetry.record(TouchFeedbackKind.SCROLL, displayId,
                    swipe.fromX, swipe.fromY, width, height, toX = swipe.toX, toY = swipe.toY, label = "滚动"))
            }
        }
        if (result != "OK" && result != "OK_GESTURE") return ToolOutput(phoneFailureStatus(result), result)
        if (result == "OK" && stableCheck()) {
            if (PhoneBridge.isCancelled()) return ToolOutput(ToolStatus.DENIED, "CANCELLED")
            return ToolOutput(ToolStatus.OK, "SCROLLED $direction")
        }
        if (!sleepCancellable(300)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        return screenOutput(if (result == "OK_GESTURE") "SCROLLED $direction (gesture)" else "SCROLLED $direction")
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
        // R16.1: Back/Home may leave a sensitive or payment foreground without
        // exposing it; every other key still passes the full screen guard.
        val screen = PhoneBridge.stableSnapshot()
        val blockedScreen = screen.sensitive || ActionSafetyPolicy.isPaymentPackage(screen.packageName)
        val escape = blockedScreen && SensitiveEscapePolicy.allowsEscape(spec.name, call.arguments)
        if (escape) {
            if (screen.error != null) return ToolOutput(ToolStatus.ERROR, screen.error)
            if (screen.locked) return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        } else {
            guard(handoff, screen)?.let { return it }
        }
        // Re-read at action time like tap/type/scroll: the display may vanish
        // during the guard snapshot, and -1 fails closed instead of targeting
        // a stale display id.
        val displayId = PhoneBridge.currentDisplayId()
        val result = OutpostAccessibilityService.instance?.key(key, displayId, escape = escape)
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
        if (handoff.unattended) return ToolOutput(ToolStatus.DENIED, ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE)
        val reason = stringArgument(call, "reason") ?: "user handoff requested"
        val resumed = handoff.await("需要你接管手机：$reason")
        return if (resumed) {
            val note = handoff.lastOutcomeNote()
            ToolOutput(ToolStatus.OK, "HANDOFF_COMPLETE" + if (note != null) ": $note" else "")
        } else {
            ToolOutput(ToolStatus.DENIED, "HANDOFF_STOPPED")
        }
    }
}

internal class PhoneScreenshotTool(
    private val context: Context,
    private val interrupt: () -> String?,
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
        return withCapture(false) { screen, shot, _, validate ->
            val original = shot.jpegBytes ?: return@withCapture ToolOutput(ToolStatus.ERROR, "SCREENSHOT_EMPTY")
            val annotated = if (annotate) SomScreenshotRenderer.render(shot, screen) else null
            val b64 = Base64.encodeToString(annotated?.jpegBytes ?: original, Base64.NO_WRAP)
            validate()?.let { return@withCapture it }
            PhoneBridge.rememberShot(shot.displayId, shot.width to shot.height)
            val guidance = if (annotated != null) {
                PhoneBridge.publishScreen(screen, annotated.elementIds)
                "SoM legend (use these exact IDs with phone_tap/phone_type):\n${annotated.legend}"
            } else {
                "Unmarked screenshot. Read phone_screen for element IDs before using phone_tap or phone_type."
            }
            ToolOutput(
                status = ToolStatus.OK,
                content = "Captured phone screenshot (image=${shot.width}x${shot.height}, display=${shot.displayWidth}x${shot.displayHeight}, displayId=${shot.displayId}, package=${screen.packageName ?: "unknown"}). Use phone_tap_xy only for controls without an element ID, with coordinates in this ${shot.width}x${shot.height} image.\n$guidance",
                images = listOf(ModelImagePart("image/jpeg", b64)),
            )
        }
    }

    fun withCapture(vision: Boolean, deliver: (PhoneSnapshot, PhoneScreenshotResult, android.graphics.Rect, () -> ToolOutput?) -> ToolOutput): ToolOutput {
        val display = PhoneBridge.currentDisplayId()
        fun interrupted(): ToolOutput? {
            val reason = interrupt() ?: when {
                PhoneBridge.isCancelled() || Thread.currentThread().isInterrupted -> "CANCELLED"
                PhoneBridge.takeoverHandedOver() -> "HANDOFF_ACTIVE"
                display < 0 || display != PhoneBridge.currentDisplayId() -> "BACKGROUND_DISPLAY_LOST"
                else -> return null
            }
            return ToolOutput(ToolStatus.DENIED, reason)
        }
        interrupted()?.let { return it }
        val screen = PhoneBridge.stableSnapshot()
        captureGuard(screen, vision)?.let { return it }
        if (screen.displayId != display) return ToolOutput(ToolStatus.DENIED, "BACKGROUND_DISPLAY_LOST")
        val service = OutpostAccessibilityService.instance ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        val revision = service.captureRevision
        val visible = service.unobscuredBounds(screen.displayId, screen.windowId, false)
            ?: return ToolOutput(ToolStatus.DENIED, "SCREEN_REDACTION_UNAVAILABLE")
        val captured = PhoneBridge.captureScreenshot(context, recordCoordinates = false)
        if (captured.error != null || captured.jpegBytes == null) {
            return ToolOutput(ToolStatus.ERROR, captured.error ?: "SCREENSHOT_EMPTY")
        }
        // Capture and the accessibility tree are separate reads. Recheck privacy
        // after capture, and only bind marks when both snapshots agree.
        val after = PhoneBridge.snapshot()
        captureGuard(after, vision)?.let { return it }
        interrupted()?.let { return it }
        if (service !== OutpostAccessibilityService.instance || revision != service.captureRevision ||
            visible != service.unobscuredBounds(after.displayId, after.windowId, false) || captured.displayId != screen.displayId || captured.displayId != after.displayId ||
            screen.windowId != after.windowId || screen.packageName != after.packageName || after.truncated || screen.error != after.error ||
            screen.elements.filter { it.masked || it.isPassword } != after.elements.filter { it.masked || it.isPassword } ||
            OutpostAccessibilityService.fingerprintOf(screen) != OutpostAccessibilityService.fingerprintOf(after)
        ) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_CHANGED_DURING_CAPTURE: capture the current display again")
        }
        val shot = SomScreenshotRenderer.redact(captured, screen, visible) ?: return ToolOutput(ToolStatus.DENIED, "SCREEN_REDACTION_UNAVAILABLE")
        fun validate(): ToolOutput? = interrupted() ?: if (service !== OutpostAccessibilityService.instance ||
            revision != service.captureRevision || visible != service.unobscuredBounds(display, screen.windowId, false)) {
            ToolOutput(ToolStatus.DENIED, "SCREEN_CHANGED_DURING_CAPTURE")
        } else null
        return deliver(screen, shot, visible, ::validate)
    }

    private fun captureGuard(screen: PhoneSnapshot, vision: Boolean): ToolOutput? {
        if (screen.truncated || screen.windowId < 0 || screen.packageName.isNullOrBlank() || !screen.pixelsVerified) {
            return ToolOutput(ToolStatus.DENIED, "SCREEN_REDACTION_UNAVAILABLE")
        }
        if (vision) {
            com.dshpocket.agent.core.VisionRoles.denialFor(screen.packageName, screen.sensitive,
                screen.sensitiveReason, screen.elements.any { it.isPassword }, screen.locked)?.let {
                return ToolOutput(ToolStatus.DENIED, it)
            }
        }
        if (screen.packageName in AgentSettingsStore(context).blockedPackages()) {
            return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName!!))
        }
        if (screen.locked) {
            return ToolOutput(ToolStatus.ERROR, "SCREEN_LOCKED: unlock the phone first")
        }
        if (ActionSafetyPolicy.isPaymentPackage(screen.packageName)) {
            return ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment or banking app cannot be captured")
        }
        if (screen.sensitive) {
            val reason = screen.sensitiveReason ?: "sensitive screen"
            return ToolOutput(
                ToolStatus.DENIED,
                SensitiveEscapePolicy.sensitiveDenial(reason, "screen image is not sent to the model"),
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
        if (screen.sensitiveReason == "APP_BLOCKED") return ToolOutput(ToolStatus.DENIED, AppAccessPolicy.blockedMessage(screen.packageName.orEmpty()))
        val reason = stringArgument(call, "reason") ?: "tap visual coordinate"
        if (ActionSafetyPolicy.isPaymentPackage(screen.packageName) || ActionSafetyPolicy.isPaymentText(reason)) {
            return ToolOutput(ToolStatus.DENIED, "PAYMENT_HARD_DENIED: payment action or screen is hard-denied")
        }
        if (screen.sensitive) {
            val sensitiveWhy = screen.sensitiveReason ?: "sensitive screen"
            return ToolOutput(
                ToolStatus.DENIED,
                SensitiveEscapePolicy.sensitiveDenial(sensitiveWhy, "the action was not executed"),
            )
        }
        val displayId = PhoneBridge.currentDisplayId()
        if (displayId < 0) return ToolOutput(ToolStatus.ERROR, "BACKGROUND_DISPLAY_LOST")
        if (screen.error != null && !(PhoneBridge.isBackground() && screen.error == "ACCESSIBILITY_NO_ACTIVE_WINDOW")) {
            return ToolOutput(ToolStatus.ERROR, screen.error)
        }
        val point = phoneCoordinatePoint(context, call, displayId).getOrElse { err ->
            return ToolOutput(ToolStatus.ERROR, err.message ?: "INVALID_COORDINATES")
        }
        val rawX = (call.arguments["x"] as Number).toInt()
        val rawY = (call.arguments["y"] as Number).toInt()
        val result = OutpostAccessibilityService.instance?.tapCoordinates(point.displayX, point.displayY, displayId)
            ?: return ToolOutput(ToolStatus.ERROR, "ACCESSIBILITY_NOT_CONNECTED")
        if (result != "OK_GESTURE") return ToolOutput(phoneFailureStatus(result), result)
        val (width, height) = PhoneBridge.resolveDisplayDimensions(context, displayId) ?: (1 to 1)
        AgentTouchFeedbackBridge.record(AgentTouchTelemetry.record(TouchFeedbackKind.TAP, displayId,
            point.displayX, point.displayY, width, height, label = reason))
        if (!sleepCancellable(350)) return ToolOutput(ToolStatus.ERROR, "CANCELLED")
        val allowEmptyDisplayId = if (PhoneBridge.isBackground() && displayId > 0) displayId else null
        return screenOutput(
            "TAPPED_XY (${point.displayX.toInt()}, ${point.displayY.toInt()}) " +
                "[from ($rawX, $rawY) in ${point.refWidth}x${point.refHeight}] ($result)",
            allowEmptyWindowOnDisplayId = allowEmptyDisplayId,
        )
    }

}

internal fun phoneCoordinatePoint(context: Context, call: ToolCall, displayId: Int): Result<PhoneCoordinatePolicy.ResolvedPoint> {
    val (width, height) = PhoneBridge.resolveDisplayDimensions(context, displayId)
        ?: return Result.failure(IllegalArgumentException("DISPLAY_SIZE_UNAVAILABLE"))
    val shot = PhoneBridge.recentScreenshotDimensions(displayId)
    return PhoneCoordinatePolicy.resolveDisplayPoint(
        rawX = call.arguments["x"] as? Number,
        rawY = call.arguments["y"] as? Number,
        explicitWidth = call.arguments["width"] as? Number,
        explicitHeight = call.arguments["height"] as? Number,
        screenshotWidth = shot?.first ?: 0,
        screenshotHeight = shot?.second ?: 0,
        displayWidth = width,
        displayHeight = height,
    )
}
