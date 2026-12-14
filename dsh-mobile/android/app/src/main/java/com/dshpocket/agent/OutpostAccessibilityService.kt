package com.dshpocket.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.GestureDescription
import android.annotation.TargetApi
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import com.dshpocket.agent.background.BackgroundDisplayController
import android.view.accessibility.AccessibilityWindowInfo
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.CapsuleEditor
import com.dshpocket.agent.core.CapsuleConversation
import com.dshpocket.agent.core.CapsuleSource
import com.dshpocket.agent.core.CapsuleSourceGuard
import com.dshpocket.agent.core.CapsuleSourceMatch
import com.dshpocket.agent.core.CapsuleWindow
import com.dshpocket.agent.core.ChatHeaderContactExtractor
import com.dshpocket.agent.core.QuickPassStore
import com.dshpocket.agent.core.SafeChatInputPolicy
import com.dshpocket.agent.core.ScrollFallbackPolicy
import com.dshpocket.agent.core.WirelessPairingDialog
import com.dshpocket.agent.core.ElementRelocator
import com.dshpocket.agent.core.PlaybookObservation
import com.dshpocket.agent.core.PlaybookRunTracker
import com.dshpocket.agent.core.PhoneGesture
import com.dshpocket.agent.core.ScreenGuard
import com.dshpocket.agent.core.ScreenSensitivity
import com.dshpocket.agent.core.TapFallbackDecision
import com.dshpocket.agent.core.TouchGesture
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ApprovalNodeBinding
import com.dshpocket.agent.core.KeyOutcomeDecision
import com.dshpocket.agent.core.TypeFallbackDecision
import com.dshpocket.agent.core.WeChatFileTransfer
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

data class PhoneElement(
    val id: String,
    val text: String,
    val description: String,
    val className: String,
    val clickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean,
    val enabled: Boolean,
    val isPassword: Boolean,
    val bounds: Rect,
    val hintText: String = "",
    val resourceId: String = "",
    val textIsHint: Boolean = false,
    val browsingContent: Boolean = false,
    val paymentTarget: Boolean = false,
    val actionablePayment: Boolean = false,
    /** R27.13 stable address, w<windowId>/<childIndex>/... so a node keeps its identity across reads. */
    val path: String = "",
    val focused: Boolean = false,
    val uniqueId: String? = null,
    val chatRegion: ChatHeaderContactExtractor.Region = ChatHeaderContactExtractor.Region.UNKNOWN,
    val heading: Boolean = false,
) {
    val masked get() = ScreenSensitivity.MASK in listOf(text, description, hintText)
}

data class PhoneSnapshot(
    val screenId: Int,
    val packageName: String?,
    val elements: List<PhoneElement>,
    val sensitive: Boolean,
    val sensitiveReason: String?,
    val locked: Boolean,
    val truncated: Boolean,
    val error: String?,
    val displayId: Int = Display.DEFAULT_DISPLAY,
    val explorePageKey: String? = null,
    val windowId: Int = -1,
    val pixelsVerified: Boolean = false,
)

/**
 * P6-2 accessibility adapter. It only exposes the active window's node tree
 * and element actions; there is no shell, arbitrary keycode, or model-supplied
 * coordinate path.
 */
class OutpostAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: OutpostAccessibilityService? = null
            private set

        @Volatile private var frameworkBinding: OutpostAccessibilityService? = null

        fun systemGrantPresent(context: android.content.Context): Boolean = runCatching {
            val resolver = context.contentResolver
            val expected = ComponentName(context, OutpostAccessibilityService::class.java)
            Settings.Secure.getInt(resolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0) == 1 &&
                Settings.Secure.getString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
                    .orEmpty().split(':').any { ComponentName.unflattenFromString(it) == expected }
        }.getOrDefault(false)

        @Synchronized fun hasResponsiveBinding(): Boolean {
            val current = instance ?: return false
            if (systemGrantPresent(current) && runCatching { current.serviceInfo }.getOrNull() != null) return true
            instance = null
            return false
        }

        /** Reattach only to a service Android has bound and whose framework IPC still answers. */
        @Synchronized fun reconnectFrameworkBinding(): Boolean {
            val bound = frameworkBinding ?: return false
            if (!systemGrantPresent(bound) || runCatching { bound.serviceInfo }.getOrNull() == null) return false
            instance = bound
            PhoneBridge.notifyCapabilitiesChanged("accessibility_reconnected")
            return true
        }

        @Synchronized internal fun activeOverlayContext(): android.content.Context? =
            instance?.takeIf { runCatching { it.serviceInfo }.getOrNull() != null }

        /** Strictly read-only scan of visible com.android.settings windows for Wireless Debugging pairing code/port. */
        internal fun readSettingsPairingDialog(): WirelessPairingDialog.Fields? =
            instance?.scanSettingsPairingDialog()

        @Synchronized internal fun disconnectClientForAcceptance(context: android.content.Context): Boolean {
            if (!com.dshpocket.BuildConfig.DEBUG || context.packageName != "com.dshoutpost.p1.p6next" || frameworkBinding == null) return false
            instance = null
            BackgroundDisplayController.get(context).requestAccessibilityRepair()
            return true
        }

        data class AccessibilityDiagnostics(
            val enabled: Boolean,
            val connected: Boolean,
            val shortcutOnly: Boolean,
            val diagnostic: String?,
        )

        fun diagnose(context: android.content.Context): AccessibilityDiagnostics {
            val connected = instance != null
            val expected = ComponentName(context.packageName, OutpostAccessibilityService::class.java.name)
            val manager = context.getSystemService(AccessibilityManager::class.java)
            val enabledList = runCatching {
                manager?.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            }.getOrNull()
            val inManagerList = enabledList?.any { info ->
                val idComponent = info.id?.let { ComponentName.unflattenFromString(it) }
                if (idComponent == expected) return@any true
                val service = info.resolveInfo?.serviceInfo ?: return@any false
                service.packageName == context.packageName &&
                    (service.name == expected.className || service.name == expected.shortClassName)
            } == true

            val cr = context.contentResolver
            val globalEnabled = runCatching {
                Settings.Secure.getInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 0) == 1
            }.getOrDefault(false)
            val rawEnabledServices = if (globalEnabled) {
                runCatching {
                    Settings.Secure.getString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
                }.getOrNull()
            } else {
                null
            }
            val inSecureSettings = !rawEnabledServices.isNullOrBlank() && rawEnabledServices.split(':').any { entry ->
                val trimmed = entry.trim()
                trimmed.isNotEmpty() && ComponentName.unflattenFromString(trimmed) == expected
            }
            val anySecureServiceConfigured = !rawEnabledServices.isNullOrBlank()

            val expectedFull = expected.flattenToString()
            val expectedShort = expected.flattenToShortString()
            val shortcutOnly = !connected && !inSecureSettings && !inManagerList &&
                listOf("accessibility_shortcut_target_service", "accessibility_button_targets").any { key ->
                    val raw = runCatching { Settings.Secure.getString(cr, key) }.getOrNull().orEmpty()
                    raw.split(':').any { entry ->
                        val trimmed = entry.trim()
                        trimmed.isNotEmpty() && (
                            ComponentName.unflattenFromString(trimmed) == expected ||
                                trimmed == expectedFull ||
                                trimmed == expectedShort
                            )
                    }
                }

            val uiAutomationConflict = !connected &&
                (inSecureSettings || anySecureServiceConfigured) &&
                enabledList != null &&
                enabledList.isEmpty()

            val enabled = connected || inManagerList || inSecureSettings
            val diagnostic = when {
                connected -> null
                uiAutomationConflict -> "ui_automation_conflict"
                enabled -> "rebind_required"
                shortcutOnly -> "shortcut_only"
                else -> null
            }
            return AccessibilityDiagnostics(
                enabled = enabled,
                connected = connected,
                shortcutOnly = shortcutOnly,
                diagnostic = diagnostic,
            )
        }

        fun isEnabled(context: android.content.Context): Boolean {
            if (instance != null) return true
            return diagnose(context).enabled
        }

        private const val MAX_ELEMENTS = 120
        private const val MAX_DEPTH = 40
        private const val MAX_TEXT = 160
        private const val MAX_TYPE_CHARS = 2000
        private val HINT_PERSONAL_DATA = Regex("[\\w.+%-]+@[\\w.-]+\\.[a-zA-Z]{2,}|\\d(?:[ .()-]*\\d){3,}")
        private val CONTENT_TITLE = Regex("(?:product|article|story|video|content|result|item)[_-](?:title|name|card|row)|(?:title|name)[_-](?:product|article|story|video|content|result|item)", RegexOption.IGNORE_CASE)
        /**
         * P4-0.1 P0-3A: identity of a snapshot for screen-generation binding.
         * Mirrors exactly what [screenJson] shows the model, so "the screen the
         * model saw" and "the screen we compare against" are the same object.
         */
        fun fingerprintOf(s: PhoneSnapshot): String = ScreenGuard.fingerprint(
            s.packageName,
            s.displayId,
            s.locked,
            s.sensitive,
            s.elements.map {
                ScreenGuard.ElementSig(
                    id = it.id,
                    text = it.text,
                    description = it.description,
                    className = it.className,
                    bounds = it.bounds.toShortString(),
                    flags = "${it.clickable}${it.editable}${it.scrollable}${it.enabled}${it.isPassword}${it.textIsHint}${it.browsingContent}",
                    hintText = it.hintText,
                    resourceId = it.resourceId,
                )
            },
        )

        /** Keep layout shifts and changes to a search field out of page visit counts. */
        fun collectionPageFingerprint(s: PhoneSnapshot): String? {
            val content = s.elements.filter { !it.editable && !it.isPassword && (it.text.isNotBlank() || it.description.isNotBlank()) }
            if (content.isEmpty()) return null
            return ScreenGuard.fingerprint(s.packageName, s.displayId, s.locked, s.sensitive, content.map {
                ScreenGuard.ElementSig("", it.text, it.description, it.className, "", "", resourceId = it.resourceId)
            })
        }
    }

    /**
     * True when the live screen no longer matches the last snapshot published to
     * the model. Actions then refuse with STALE_SCREEN instead of re-resolving
     * positional ids against a tree the model never saw.
     */
    private fun isStaleScreen(displayId: Int, elementId: String? = null): Boolean {
        val s = snapshot(displayId)
        val fingerprint = if (s.error == null) fingerprintOf(s) else null
        return if (fingerprint != null && !elementId.isNullOrBlank()) {
            ScreenGuard.isStaleForElement(fingerprint, elementId)
        } else {
            ScreenGuard.staleDecision(s.error != null, fingerprint)
        }
    }

    // P6-next #25: cooperative abort flag for long tool loops, set on stop.
    @Volatile var cancelRequested: Boolean = false

    private val screenCounter = AtomicInteger(0)
    private val capturedDisplaySizes = java.util.concurrent.ConcurrentHashMap<Int, Pair<Int, Int>>()
    @Volatile private var lastMainWindowPackage: String? = null
    private var quickPass: QuickPassAccessibility? = null
    private var capsule: FloatingCapsuleController? = null
    internal fun refreshCapsule() = android.os.Handler(android.os.Looper.getMainLooper()).post { capsule?.onWindowChanged() }

    override fun onServiceConnected() {
        super.onServiceConnected()
        quickPass?.clear()
        quickPass = QuickPassAccessibility(this)
        synchronized(Companion) { frameworkBinding = this; instance = this }
        AgentSettingsStore(applicationContext).setAccessibilityEverAuthorized(true)
        com.dshpocket.agent.background.BackgroundDisplayBinderProvider.syncAccessibilityRepairConfig(applicationContext)
        capsule?.close()
        capsule = FloatingCapsuleController(this).also { it.start() }
        BackgroundDisplayController.onAccessibilityBindingChanged()
        Log.i("DshPhoneA11y", "service connected")
        PhoneBridge.notifyCapabilitiesChanged("accessibility_connected")
    }

    @Volatile internal var windowRevision = 0L
        private set

    @Volatile internal var captureRevision = 0L
        private set

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        when (event?.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED, AccessibilityEvent.TYPE_WINDOWS_CHANGED -> captureRevision++
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED, AccessibilityEvent.TYPE_VIEW_SCROLLED,
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> if (event.packageName != packageName) captureRevision++
        }
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED || event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            windowRevision++
            if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                val pkg = event.packageName?.toString()?.takeIf { it.isNotBlank() }
                if (pkg != null) lastMainWindowPackage = pkg
            }
            val changedContentWindow = event.windowId.takeIf { event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED }
            capsule?.onWindowChanged(changedContentWindow)
        }
        if (event != null) {
            if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
                event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
                event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED) {
                BackgroundDisplayController.activePairingGuide()?.pairingCard?.let { card ->
                    runCatching { scanSettingsPairingDialog() }
                        .getOrNull()
                        ?.let { pair -> card.post { card.applyDetectedPair(pair) } }
                }
            }
            if (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) capsule?.onContentChanged(event.windowId)
            PhoneScreenEvents.signal()
            TeachRureaSession.record(this, event)
        }
        quickPass?.onWindowEvent(event)
        com.dshpocket.agent.background.MainScreenSpillMonitor.onAccessibilityEvent(this, event)
    }

    override fun onInterrupt() {
        quickPass?.clear()
        quickPass = QuickPassAccessibility(this)
        TeachRureaSession.interrupted(this)
    }

    internal fun setDemonstrationEvents(enabled: Boolean) {
        val info = serviceInfo
        val types = AccessibilityEvent.TYPE_VIEW_LONG_CLICKED
        info.eventTypes = if (enabled) info.eventTypes or types else info.eventTypes and types.inv()
        serviceInfo = info
    }

    internal fun isMainScreenLocked(): Boolean =
        getSystemService(KeyguardManager::class.java).isKeyguardLocked ||
            !getSystemService(android.os.PowerManager::class.java).isInteractive

    internal fun mainApplicationPackage(windowId: Int? = null): String? = runCatching {
        if (windowId == null) return mainApplicationRoot()?.packageName?.toString()
        val mainWindows = if (Build.VERSION.SDK_INT >= 30) windowsOnAllDisplays.get(Display.DEFAULT_DISPLAY).orEmpty() else windows
        mainWindows.firstOrNull { it.id == windowId && it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
            ?.root?.packageName?.toString()
    }.getOrNull()

    private fun scanSettingsPairingDialog(): WirelessPairingDialog.Fields? = runCatching {
        val roots = mutableListOf<AccessibilityNodeInfo>()
        val seenWindowIds = HashSet<Int>()
        val defaultWindows = if (Build.VERSION.SDK_INT >= 30) {
            windowsOnAllDisplays.get(Display.DEFAULT_DISPLAY).orEmpty()
        } else {
            windows.orEmpty()
        }
        for (window in defaultWindows) {
            if (window.type != AccessibilityWindowInfo.TYPE_APPLICATION) continue
            val root = window.root ?: continue
            if (root.packageName?.toString() == "com.android.settings" && seenWindowIds.add(window.id)) {
                roots.add(root)
            }
        }
        rootInActiveWindow?.takeIf {
            it.packageName?.toString() == "com.android.settings" && seenWindowIds.add(it.windowId)
        }?.let(roots::add)

        for (root in roots) {
            val lines = mutableListOf<String>()
            var codeById: String? = null
            var endpointById: String? = null
            var remaining = 200
            fun visit(node: AccessibilityNodeInfo) {
                if (--remaining < 0 || node.isPassword || node.isEditable) return
                val text = node.text?.toString()?.trim().orEmpty()
                if (text.isNotEmpty() && node.isVisibleToUser) {
                    lines.add(text)
                    val resId = node.viewIdResourceName.orEmpty()
                    if (resId == "com.android.settings:id/pairing_code" || resId.endsWith(":id/pairing_code")) {
                        codeById = text
                    } else if (resId == "com.android.settings:id/ip_addr" || resId.endsWith(":id/ip_addr")) {
                        endpointById = text
                    }
                }
                for (i in 0 until node.childCount) {
                    if (remaining <= 0) break
                    node.getChild(i)?.let(::visit)
                }
            }
            visit(root)
            val parsed = WirelessPairingDialog.read("com.android.settings", lines, codeById, endpointById)
            if (parsed != null) return@runCatching parsed
        }
        null
    }.getOrNull()

    private fun clearFrameworkBinding() {
        capsule?.close()
        capsule = null
        TeachRureaSession.interrupted(this)
        val foregroundPkg = lastMainWindowPackage ?: mainApplicationPackage()
        if (com.dshpocket.agent.core.AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(
                systemGrantPresent = systemGrantPresent(applicationContext),
                foregroundPackage = foregroundPkg,
            )
        ) {
            AgentSettingsStore(applicationContext).setAccessibilityEverAuthorized(false)
            com.dshpocket.agent.background.BackgroundDisplayBinderProvider.syncAccessibilityRepairConfig(applicationContext)
        }
        synchronized(Companion) {
            if (frameworkBinding !== this) return
            frameworkBinding = null
            instance = null
        }
        com.dshpocket.agent.background.MainScreenSpillMonitor.onMainWindowChange(applicationContext)
        BackgroundDisplayController.onAccessibilityBindingChanged()
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        clearFrameworkBinding()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        clearFrameworkBinding()
        quickPass?.clear()
        quickPass = null
        Log.i("DshPhoneA11y", "service destroyed")
        PhoneBridge.notifyCapabilitiesChanged("accessibility_disconnected")
        super.onDestroy()
    }

    fun snapshot(displayId: Int = Display.DEFAULT_DISPLAY): PhoneSnapshot {
        val id = screenCounter.incrementAndGet()
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard?.isKeyguardLocked == true) {
            return PhoneSnapshot(id, null, emptyList(), true, "screen is locked", true, false, null, displayId)
        }
        val root = rootFor(displayId)
            ?: return PhoneSnapshot(id, null, emptyList(), false, null, false, false, "ACCESSIBILITY_NO_ACTIVE_WINDOW", displayId)
        return snapshotOf(root, id, displayId)
    }

    private fun snapshotOf(root: AccessibilityNodeInfo, id: Int, displayId: Int, forCapsule: Boolean = false): PhoneSnapshot {
        val foreground = root.packageName?.toString()
        if (foreground in AgentSettingsStore(this).blockedPackages()) {
            return PhoneSnapshot(id, foreground, emptyList(), true, "APP_BLOCKED", false, false, null, displayId, windowId = root.windowId)
        }
        val elements = mutableListOf<PhoneElement>()
        var truncated = false
        var pixelsVerified = true
        var visited = 0
        val rootPath = "w" + root.windowId
        fun visit(
            node: AccessibilityNodeInfo?, depth: Int, clickableParent: Boolean = false, path: String = rootPath,
            parentRegion: ChatHeaderContactExtractor.Region = ChatHeaderContactExtractor.Region.UNKNOWN,
        ) {
            if (node == null || ++visited > MAX_ELEMENTS * 4 || elements.size >= MAX_ELEMENTS) {
                truncated = true
                return
            }
            if (depth > MAX_DEPTH) {
                truncated = true
                return
            }
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            val text = node.text?.toString()?.trim().orEmpty()
            val description = node.contentDescription?.toString()?.trim().orEmpty()
            val sensitiveData = Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive
            val region = if (forCapsule) ChatHeaderContactExtractor.region(
                parentRegion, resourceIdOf(node), node.className?.toString().orEmpty(), node.collectionInfo != null, node.isScrollable,
            ) else parentRegion
            if (!com.dshpocket.agent.core.CapsuleCaptureSafety.completeNode(
                    node.windowId == root.windowId && node.packageName?.toString() == foreground,
                    sensitiveData || node.isPassword,
                    maxOf(text.length, description.length, if (Build.VERSION.SDK_INT >= 26) node.hintText?.length ?: 0 else 0), MAX_TEXT)) {
                pixelsVerified = false
            }
            val interesting = text.isNotEmpty() || description.isNotEmpty() ||
                node.isClickable || node.isEditable || node.isScrollable || node.isPassword || sensitiveData
            if (interesting && node.isVisibleToUser && bounds.width() > 0 && bounds.height() > 0) {
                val payment = listOf(text, description, hintTextOf(node), resourceIdOf(node).substringAfterLast('/'))
                    .any(ActionSafetyPolicy::isPaymentText)
                elements += PhoneElement(
                    id = "n${elements.size + 1}",
                    text = if (node.isPassword || sensitiveData) "" else text.take(MAX_TEXT),
                    description = if (node.isPassword || sensitiveData) "" else description.take(MAX_TEXT),
                    className = node.className?.toString()?.take(160).orEmpty(),
                    clickable = node.isClickable,
                    editable = node.isEditable,
                    scrollable = node.isScrollable,
                    enabled = node.isEnabled,
                    isPassword = node.isPassword || sensitiveData,
                    bounds = bounds,
                    hintText = if (sensitiveData) "" else hintTextOf(node),
                    resourceId = resourceIdOf(node),
                    textIsHint = textIsHint(node),
                    browsingContent = isBrowsingContent(node),
                    paymentTarget = payment,
                    actionablePayment = payment && (node.isClickable || clickableParent),
                    path = path,
                    focused = node.isFocused,
                    uniqueId = if (forCapsule && Build.VERSION.SDK_INT >= 33) node.uniqueId else null,
                    chatRegion = region,
                    heading = forCapsule && Build.VERSION.SDK_INT >= 28 && node.isHeading,
                )
            }
            for (index in 0 until node.childCount) {
                if (truncated) break
                val child = node.getChild(index)
                try { visit(child, depth + 1, node.isClickable || clickableParent, path + "/" + index, region) } finally { if (Build.VERSION.SDK_INT < 33) child?.recycle() }
            }
        }
        visit(root, 0)
        val pkg = root.packageName?.toString()
        // R16.2: high-confidence scenes lock the whole screen; ordinary feed
        // wording is masked per node so browsing keeps working.
        val sensitivity = ScreenSensitivity.classify(
            pkg,
            this.packageName,
            PhoneBridge.isSensitivePackage(pkg),
            elements.map {
                ScreenSensitivity.Node(
                    text = it.text,
                    description = it.description,
                    hintText = it.hintText,
                    className = it.className,
                    resourceId = it.resourceId,
                    editable = it.editable,
                    clickable = it.clickable,
                    isPassword = it.isPassword,
                )
            },
        )
        val visibleElements = elements.mapIndexed { index, element ->
            if (index !in sensitivity.maskedIndexes) element else element.copy(
                text = ScreenSensitivity.maskedField(element.text),
                description = ScreenSensitivity.maskedField(element.description),
                hintText = ScreenSensitivity.maskedField(element.hintText),
            )
        }
        return PhoneSnapshot(
            screenId = id,
            packageName = pkg,
            elements = visibleElements,
            windowId = root.windowId,
            sensitive = sensitivity.sensitiveReason != null,
            sensitiveReason = sensitivity.sensitiveReason,
            locked = false,
            truncated = truncated,
            pixelsVerified = pixelsVerified && !truncated,
            error = null,
            displayId = displayId,
        )
    }

    fun tap(
        elementId: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        autonomous: Boolean = false,
        pendingWeChatDocument: (() -> String?)? = null,
        consumeWeChatDocument: ((String) -> Boolean)? = null,
        onTouch: ((Rect) -> Unit)? = null,
        onNavigation: ((PlaybookObservation.Navigated) -> Unit)? = null,
    ): String {
        if (displayId > Display.DEFAULT_DISPLAY) PhoneBridge.markBackgroundAction(this)
        val root = rootFor(displayId) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        if (!autonomous && isStaleScreen(displayId, elementId)) return "STALE_SCREEN"
        var node = findElement(root, elementId) ?: return "STALE_ELEMENT"
        if (!node.isEnabled) return "ELEMENT_DISABLED"
        if (node.isPassword) return "PASSWORD_FIELD_BLOCKED"
        var target = if (node.isClickable) node else clickableAncestor(node)
        fun captureBounds() = Rect().also(node::getBoundsInScreen)
        fun report(result: String, bounds: Rect): String {
            if (result in setOf("OK", "OK_GESTURE", "OK_SHELL")) onTouch?.invoke(bounds)
            return result
        }
        if (autonomous) {
            val initial = autonomousContext(root, displayId, "phone_tap", elementId)
            val ctx = if (initial == null && pendingWeChatDocument == null) {
                // R16.3: a light feed refresh may shift positional ids. Try a
                // bounded, unambiguous relocation of the SAME read-only control,
                // then re-run the full policy on the live node before acting.
                val relocatedId = relocateBrowsingTarget(root, displayId, elementId) ?: return "STALE_SCREEN"
                node = findElement(root, relocatedId) ?: return "STALE_SCREEN"
                if (!node.isEnabled) return "ELEMENT_DISABLED"
                if (node.isPassword) return "PASSWORD_FIELD_BLOCKED"
                target = if (node.isClickable) node else clickableAncestor(node)
                liveContext(root, displayId, "phone_tap") ?: return "STALE_SCREEN"
            } else {
                initial ?: return "STALE_SCREEN"
            }
            if (pendingWeChatDocument != null) {
                val name = pendingWeChatDocument() ?: return "OUTWARD_ACTION_APPROVAL"
                val evidence = weChatConfirmation(root, name) ?: return "OUTWARD_ACTION_APPROVAL"
                val live = ctx.copy(
                    allowWeChatFileTransfer = AgentSettingsStore(this).allowsWeChatFileTransfer(),
                    weChatFileTransfer = evidence,
                ).forNode(node)
                val verdict = ActionSafetyPolicy.evaluate(live)
                if (verdict.code != ActionSafetyPolicy.WECHAT_FILE_TRANSFER_AUTONOMOUS) return verdict.code
                if (cancelRequested) return "CANCELLED"
                if (target != node || !node.refresh() || !node.isEnabled || !node.isClickable ||
                    AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK !in node.actionList
                ) return "OUTWARD_ACTION_APPROVAL"
                val currentRoot = rootFor(displayId)?.takeIf { it.windowId == root.windowId }
                    ?: return "OUTWARD_ACTION_APPROVAL"
                val currentContext = autonomousContext(currentRoot, displayId, "phone_tap", elementId)
                    ?: return "OUTWARD_ACTION_APPROVAL"
                val currentEvidence = weChatConfirmation(currentRoot, name) ?: return "OUTWARD_ACTION_APPROVAL"
                val currentNode = findElement(currentRoot, elementId)?.takeIf { it == node } ?: return "OUTWARD_ACTION_APPROVAL"
                val current = currentContext.copy(
                    allowWeChatFileTransfer = AgentSettingsStore(this).allowsWeChatFileTransfer(),
                    weChatFileTransfer = currentEvidence,
                ).forNode(currentNode)
                if (ActionSafetyPolicy.evaluate(current).code != ActionSafetyPolicy.WECHAT_FILE_TRANSFER_AUTONOMOUS ||
                    cancelRequested || consumeWeChatDocument?.invoke(name) != true
                ) return "OUTWARD_ACTION_APPROVAL"
                val bounds = captureBounds()
                return if (currentNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)) report("OK", bounds) else "OUTWARD_ACTION_APPROVAL"
            }
            autonomousVeto(ctx, node)?.let { return it }
            val restriction = tapActionRestriction(ctx, target ?: node)
            if (restriction != null && restriction.code != "TAP_NEEDS_FALLBACK") return restriction.code
            if (cancelRequested) return "CANCELLED"
            // The policy already verified this exact target; the R16 fallback
            // layers below can never run for an unapproved or risky tap.
            val bounds = captureBounds()
            val observation = tapObservation(onNavigation, node, target) { ctx }
            if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                observation?.let { onNavigation?.invoke(it) }
                return report("OK", bounds)
            }
            val fallback = tapWithFallback(node, displayId)
            if (fallback == "OK_GESTURE" || fallback == "OK_SHELL") {
                observation?.let { onNavigation?.invoke(it) }
            }
            return report(fallback, bounds)
        }
        if (target?.isPassword == true) return "PASSWORD_FIELD_BLOCKED"
        if (tapActionRestriction(paymentContext(root, "phone_tap"), target)?.tier == ActionSafetyPolicy.Tier.HARD_DENY) {
            return "PAYMENT_HARD_DENIED"
        }
        val bounds = captureBounds()
        val observation = tapObservation(onNavigation, node, target) {
            autonomousContext(root, displayId, "phone_tap", elementId)
        }
        if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            observation?.let { onNavigation?.invoke(it) }
            return report("OK", bounds)
        }
        return report(tapWithFallback(node, displayId), bounds)
    }

    fun resolveDisplaySize(displayId: Int): Pair<Int, Int>? {
        val dm = getSystemService(android.hardware.display.DisplayManager::class.java)
        val display = dm?.getDisplay(displayId)
        if (display != null) {
            val metrics = android.util.DisplayMetrics()
            @Suppress("DEPRECATION")
            display.getRealMetrics(metrics)
            if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
                return metrics.widthPixels to metrics.heightPixels
            }
        }
        return capturedDisplaySizes[displayId]
    }

    internal data class GestureBinding(
        val displayId: Int,
        val fingerprint: String? = null,
        val touch: TouchGesture? = null,
        val verdict: ActionSafetyPolicy.Verdict? = null,
        val error: String? = null,
    )

    internal fun gestureBinding(request: PhoneGesture, displayId: Int): GestureBinding {
        fun failed(code: String) = GestureBinding(displayId, error = code)
        if (cancelRequested) return failed("CANCELLED")
        if (!PhoneGesture.displayIsCurrent(displayId, PhoneBridge.currentDisplayId(), PhoneBridge.isBackground())) {
            return failed("BACKGROUND_DISPLAY_LOST")
        }
        val screen = snapshotSummary(displayId) ?: return failed("STALE_SCREEN")
        val ctx = ActionSafetyPolicy.ActionContext("phone_gesture", ToolRisk.PHONE,
            blockedPackages = AgentSettingsStore(this).blockedPackages(),
            screenPackage = screen.packageName, screenSensitive = screen.sensitive,
            screenSensitiveReason = screen.sensitiveReason, sensitiveScreenPackage = PhoneBridge.isSensitivePackage(screen.packageName))
        var verdict = ActionSafetyPolicy.evaluate(ctx)
        if (verdict.tier == ActionSafetyPolicy.Tier.HARD_DENY) return GestureBinding(displayId, verdict = verdict)
        if (screen.error != null || screen.packageName == null) return failed("STALE_SCREEN")
        val fingerprint = fingerprintOf(screen)
        if (ScreenGuard.isStaleForGesture(fingerprint, request.ids)) return failed("STALE_SCREEN")
        if (screen.truncated) return failed("GESTURE_SCREEN_UNVERIFIED")
        val (width, height) = resolveDisplaySize(displayId) ?: return failed("DISPLAY_SIZE_UNAVAILABLE")
        val point = try {
            request.resolve(width, height) { id ->
                screen.elements.firstOrNull { it.id == id && it.enabled }?.bounds?.let {
                    com.dshpocket.agent.core.GesturePoint(it.exactCenterX(), it.exactCenterY())
                }
            }
        } catch (error: IllegalArgumentException) {
            return failed(error.message ?: "INVALID_GESTURE")
        }
        for (element in screen.elements) {
            val bounds = element.bounds
            if (!point.crosses(bounds.left, bounds.top, bounds.right, bounds.bottom)) continue
            val target = ActionSafetyPolicy.evaluate(ctx.copy(targetText = if (element.paymentTarget) "Pay" else element.text, targetDescription = element.description,
                targetHintText = element.hintText, targetResourceId = element.resourceId, targetPassword = element.isPassword))
            if (target.tier == ActionSafetyPolicy.Tier.HARD_DENY) return GestureBinding(displayId, verdict = target)
            if (target.code == "OUTWARD_ACTION_APPROVAL") verdict = target
        }
        return GestureBinding(displayId, fingerprint, point, verdict)
    }

    internal fun dispatchTouchGesture(touch: TouchGesture): String =
        dispatchTouch(touch.start.x, touch.start.y, touch.end.x, touch.end.y, touch.durationMs.toLong(), Display.DEFAULT_DISPLAY)

    private fun tapPointRefusal(live: PhoneSnapshot, x: Float, y: Float): String? {
        if (live.sensitiveReason == "APP_BLOCKED") return "APP_BLOCKED"
        if (live.packageName == packageName) return "SELF_UI_WRITE_DENIED"
        if (ActionSafetyPolicy.isPaymentPackage(live.packageName) || live.elements.any {
                it.paymentTarget && it.bounds.contains(x.toInt(), y.toInt())
            }) return "PAYMENT_HARD_DENIED"
        if (live.locked || live.sensitive || live.truncated) return "SENSITIVE_SCREEN"
        return live.error
    }

    fun tapCoordinates(x: Float, y: Float, displayId: Int = Display.DEFAULT_DISPLAY): String {
        val live = snapshot(displayId)
        tapPointRefusal(live, x, y)?.let { refusal ->
            if (!(displayId > 0 && refusal == "ACCESSIBILITY_NO_ACTIVE_WINDOW")) return refusal
        }
        return dispatchTouch(x, y, x, y, 60, displayId)
    }

    private fun dispatchTouch(x: Float, y: Float, toX: Float, toY: Float, durationMs: Long, displayId: Int): String {
        if (cancelRequested) return "CANCELLED"
        if (displayId < 0) return "BACKGROUND_DISPLAY_LOST"
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard?.isKeyguardLocked == true) return "SCREEN_LOCKED"
        val path = Path().apply {
            moveTo(x, y)
            if (x != toX || y != toY) lineTo(toX, toY)
        }
        val builder = GestureDescription.Builder()
        if (Build.VERSION.SDK_INT >= 30) builder.setDisplayId(displayId)
        else if (displayId != Display.DEFAULT_DISPLAY) return "BACKGROUND_GESTURE_UNAVAILABLE"
        val gesture = builder.addStroke(GestureDescription.StrokeDescription(path, 0, durationMs))
            .build()
        val latch = CountDownLatch(1)
        var status = "GESTURE_FAILED"
        val dispatched = dispatchGesture(
            gesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    status = "OK_GESTURE"
                    latch.countDown()
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    status = "GESTURE_CANCELLED"
                    latch.countDown()
                }
            },
            null,
        )
        if (!dispatched) return "GESTURE_FAILED"
        val deadline = android.os.SystemClock.elapsedRealtime() + durationMs + 1_500L
        while (!latch.await(50, TimeUnit.MILLISECONDS)) {
            if (cancelRequested) return "CANCELLED"
            if (android.os.SystemClock.elapsedRealtime() >= deadline) return "GESTURE_TIMEOUT"
        }
        return status
    }

    fun type(
        elementId: String?,
        text: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        autonomous: Boolean = false,
        onNavigation: ((PlaybookObservation.Navigated) -> Unit)? = null,
    ): String {
        if (displayId > Display.DEFAULT_DISPLAY) PhoneBridge.markBackgroundAction(this)
        if (text.length > MAX_TYPE_CHARS) return "TEXT_TOO_LONG"
        if (cancelRequested) return "CANCELLED"
        if (autonomous && elementId.isNullOrBlank()) return "TYPE_APPROVAL"
        val root = rootFor(displayId) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        if (!autonomous && isStaleScreen(displayId, elementId)) return "STALE_SCREEN"
        var node = (if (elementId.isNullOrBlank()) findFocusedEditable(root) else findElement(root, elementId))
            ?: return if (elementId.isNullOrBlank()) "NO_FOCUSED_EDITABLE" else "STALE_ELEMENT"
        if (autonomous) {
            if (node.isPassword) return "PASSWORD_FIELD_BLOCKED"
            if (!node.isEnabled) return "ELEMENT_DISABLED"
            val ctx = autonomousContext(root, displayId, "phone_type", elementId ?: return "TYPE_APPROVAL") ?: return "STALE_SCREEN"
            autonomousVeto(ctx.copy(arguments = mapOf("text" to text)), node)?.let { return it }
            if (cancelRequested) return "CANCELLED"
            // Write only to the verified node. Focus changes and fallback input can target other fields.
            val observation = if (onNavigation == null) null else searchObservation(node) { ctx }
            val accepted = performSetText(node, text)
            return when {
                accepted && matchText(node, text) == TextMatch.EXACT -> {
                    observation?.let { onNavigation?.invoke(it) }
                    "OK"
                }
                accepted -> "SET_TEXT_UNVERIFIED"
                else -> "TYPE_APPROVAL"
            }
        }
        if (isPaymentTarget(root, node)) return "PAYMENT_HARD_DENIED"
        // P6-next candidate 1: pure gate decides editable path vs guarded custom
        // fallback vs refusal; password/disabled never enter the fallback.
        val subtreeEditable = if (node.isEditable) null else findEditableInSubtree(node)
        val gate = TypeFallbackDecision.gate(
            nodeEditable = node.isEditable,
            subtreeEditable = subtreeEditable != null,
            clickable = node.isClickable,
            password = node.isPassword,
            enabled = node.isEnabled,
        )
        when (gate) {
            TypeFallbackDecision.Gate.REFUSE_PASSWORD -> return "PASSWORD_FIELD_BLOCKED"
            TypeFallbackDecision.Gate.REFUSE_DISABLED -> return "ELEMENT_DISABLED"
            TypeFallbackDecision.Gate.REFUSE_NOT_EDITABLE -> return "ELEMENT_NOT_EDITABLE"
            TypeFallbackDecision.Gate.TRY_CUSTOM_FALLBACK ->
                return customInputFallback(root, node, elementId, text, displayId)
            TypeFallbackDecision.Gate.USE_EDITABLE_PATH -> {
                if (subtreeEditable != null) node = subtreeEditable
            }
        }
        if (node.isPassword) return "PASSWORD_FIELD_BLOCKED"
        if (!node.isEnabled) return "ELEMENT_DISABLED"
        if (isPaymentTarget(root, node)) return "PAYMENT_HARD_DENIED"

        val observation = if (onNavigation == null || elementId == null || subtreeEditable != null) null else {
            searchObservation(node) { autonomousContext(root, displayId, "phone_type", elementId) }
        }
        var actionAccepted = setTextOnNode(node, text)
        val firstAttempt = matchText(node, text)
        if (actionAccepted && firstAttempt == TextMatch.EXACT) {
            observation?.let { onNavigation?.invoke(it) }
            Log.i("DshPhoneA11y", "type display=$displayId element=${elementId ?: "focused"} result=OK")
            return "OK"
        }
        if (firstAttempt == TextMatch.CONTAINS) return unverified(displayId, elementId, "field holds extra text")

        // Some fields (notably a collapsed Contacts SearchView) do not accept
        // setText until an actual click expands/focuses the real input. Click,
        // wait for the new window, then set text on the focused editable node.
        val originalPackage = root.packageName?.toString()
        // P4-0.1 P0-3A: same-package navigation is still a different screen. The
        // window id changes on activity/window switches but not on in-place
        // expansion (e.g. a SearchView), so it separates "the field moved to
        // another window" from "the same field expanded".
        val originalWindowId = root.windowId
        node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        var current = node
        repeat(10) {
            if (cancelRequested) return "CANCELLED"
            Thread.sleep(400)
            val freshRoot = rootFor(displayId) ?: return@repeat
            // The click may have navigated away. Everything below is positional or
            // "first editable in the window", so continuing would type into an
            // unrelated field in another app, and nK means something else entirely
            // in a different tree. Abort before any text is written.
            val freshPackage = freshRoot.packageName?.toString()
            if (originalPackage != null && freshPackage != originalPackage) {
                Log.w(
                    "DshPhoneA11y",
                    "type display=$displayId aborted: window changed $originalPackage -> $freshPackage",
                )
                return "SCREEN_CHANGED_DURING_TYPE"
            }
            if (freshRoot.windowId != originalWindowId) {
                Log.w(
                    "DshPhoneA11y",
                    "type display=$displayId aborted: same package but window changed " +
                        "$originalWindowId -> ${freshRoot.windowId}",
                )
                return "SCREEN_CHANGED_DURING_TYPE"
            }
            val fresh = findFocusedEditable(freshRoot)
                ?: findFirstEditable(freshRoot)
                ?: (elementId?.let { id -> findElement(freshRoot, id)?.let { findEditableInSubtree(it) } })
            if (fresh == null) return@repeat
            if (fresh.isPassword) return "PASSWORD_FIELD_BLOCKED"
            if (isPaymentTarget(freshRoot, fresh)) return "PAYMENT_HARD_DENIED"
            current = fresh
            val ok = setTextOnNode(fresh, text)
            actionAccepted = ok || actionAccepted
            val afterClick = matchText(fresh, text)
            if (ok && afterClick == TextMatch.EXACT) {
                Log.i("DshPhoneA11y", "type display=$displayId result=OK_AFTER_CLICK")
                return "OK"
            }
            if (afterClick == TextMatch.CONTAINS) return unverified(displayId, elementId, "field holds extra text after click")
        }

        if (pasteText(current, text)) {
            Log.i("DshPhoneA11y", "type display=$displayId result=OK_CLIPBOARD")
            return "OK"
        }
        // The shell `input text` path only supports printable ASCII. It types
        // into the focused field on the virtual display without the main IME.
        if (displayId != Display.DEFAULT_DISPLAY && text.all { it.code in 0x20..0x7E }) {
            val shell = PhoneBridge.backgroundText(text)
            if (shell == "OK" && waitForText(current, text)) {
                Log.i("DshPhoneA11y", "type display=$displayId result=OK_SHELL")
                return "OK"
            }
        }
        Log.i(
            "DshPhoneA11y",
            "type display=$displayId element=${elementId ?: "focused"} result=${
                if (actionAccepted) "SET_TEXT_UNVERIFIED" else "SET_TEXT_FAILED"
            }",
        )
        return if (actionAccepted) "SET_TEXT_UNVERIFIED" else "SET_TEXT_FAILED"
    }

    /**
     * ACTION_SET_TEXT replaces the field, so the extra characters were not
     * written by this call. Retrying through click, paste or the shell would risk
     * duplicating or clobbering what the app already put there; report the
     * unverified state and let the model re-snapshot instead.
     */
    private fun unverified(displayId: Int, elementId: String?, detail: String): String {
        Log.w(
            "DshPhoneA11y",
            "type display=$displayId element=${elementId ?: "focused"} result=SET_TEXT_UNVERIFIED ($detail)",
        )
        return "SET_TEXT_UNVERIFIED"
    }

    private fun performSetText(node: AccessibilityNodeInfo, text: String): Boolean {
        val arguments = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
    }

    private fun setTextOnNode(node: AccessibilityNodeInfo, text: String): Boolean {
        node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        var ok = performSetText(node, text)
        if (!ok || !textMatches(node, text)) {
            // Some fields need an actual click before the input connection is
            // ready, even though setText is an accessibility action.
            node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Thread.sleep(120)
            node.refresh()
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            ok = performSetText(node, text) || ok
            Thread.sleep(120)
        }
        node.refresh()
        return ok
    }

    private enum class TextMatch { EXACT, CONTAINS, MISMATCH }

    /**
     * [TextMatch.CONTAINS] means the field holds our text plus something else, so
     * the write cannot be confirmed. Only the two verdict sites in [type] care
     * about the distinction; the internal retry and paste/shell checks below treat
     * CONTAINS as success because ACTION_PASTE and `input text` append by design.
     */
    private fun matchText(node: AccessibilityNodeInfo, text: String): TextMatch {
        runCatching { node.refresh() }
        val current = node.text?.toString().orEmpty()
        return when {
            text.isEmpty() -> if (current.isEmpty()) TextMatch.EXACT else TextMatch.MISMATCH
            current == text -> TextMatch.EXACT
            current.contains(text) -> TextMatch.CONTAINS
            else -> TextMatch.MISMATCH
        }
    }

    private fun textMatches(node: AccessibilityNodeInfo, text: String): Boolean =
        matchText(node, text) != TextMatch.MISMATCH

    private fun waitForText(node: AccessibilityNodeInfo, text: String): Boolean {
        repeat(6) {
            if (cancelRequested) return false
            if (textMatches(node, text)) return true
            Thread.sleep(120)
        }
        return false
    }

    private fun pasteText(node: AccessibilityNodeInfo, text: String): Boolean {
        val clipboard = getSystemService(ClipboardManager::class.java) ?: return false
        return try {
            clipboard.setPrimaryClip(ClipData.newPlainText("dsh-agent-text", text))
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            val pasted = node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
            val matched = pasted && waitForText(node, text)
            matched
        } catch (_: Throwable) {
            false
        } finally {
            // Do not leave potentially sensitive text on the system clipboard.
            runCatching {
                if (Build.VERSION.SDK_INT >= 28) {
                    clipboard.clearPrimaryClip()
                } else {
                    clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
                }
            }
        }
    }

    internal enum class DirectFillOutcome {
        FILLED_AND_COPIED,
        UNVERIFIED,
        BLOCKED_SENSITIVE,
    }

    private fun extractChatContactName(snap: PhoneSnapshot): String? {
        if (snap.error != null || snap.sensitive || snap.locked) return null
        val pkg = snap.packageName ?: return null
        if (pkg == packageName) return null
        val appLabel = runCatching {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
        }.getOrNull()
        val metrics = resources.displayMetrics
        val headerNodes = snap.elements.map { el ->
            ChatHeaderContactExtractor.HeaderNode(
                text = el.text,
                description = el.description,
                className = el.className,
                resourceId = el.resourceId,
                clickable = el.clickable,
                editable = el.editable,
                isPassword = el.isPassword,
                left = el.bounds.left,
                top = el.bounds.top,
                right = el.bounds.right,
                bottom = el.bounds.bottom,
                region = el.chatRegion,
                heading = el.heading,
            )
        }
        return ChatHeaderContactExtractor.extract(
            nodes = headerNodes,
            screenWidth = metrics.widthPixels,
            screenHeight = metrics.heightPixels,
            appLabel = appLabel,
        )
    }

    private fun mainApplicationRoot(): AccessibilityNodeInfo? = runCatching {
        val mainWindows = if (Build.VERSION.SDK_INT >= 30) {
            windowsOnAllDisplays.get(Display.DEFAULT_DISPLAY).orEmpty()
        } else {
            windows
        }
        val active = mainWindows.firstOrNull { it.isActive }
            ?: rootInActiveWindow?.windowId?.let { id -> mainWindows.firstOrNull { it.id == id } }
        val applications = mainWindows.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
        val transient = active?.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD ||
            active?.type == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY
        when {
            active?.type == AccessibilityWindowInfo.TYPE_APPLICATION -> active.root
            active == null || transient -> (applications.firstOrNull { it.isFocused }
                ?: applications.singleOrNull()?.takeIf { transient })?.root
            else -> null
        }
    }.getOrNull()

    internal fun capsuleWindow(): CapsuleWindow? = mainApplicationRoot()?.let(::capsuleWindowOf)

    internal fun capsuleSnapshot(): PhoneSnapshot? {
        if (isMainScreenLocked()) return null
        val root = mainApplicationRoot() ?: return null
        return snapshotOf(root, screenCounter.incrementAndGet(), Display.DEFAULT_DISPLAY, forCapsule = true)
    }

    private fun capsuleWindowOf(root: AccessibilityNodeInfo): CapsuleWindow? =
        root.packageName?.toString()?.takeIf { root.windowId >= 0 }?.let { CapsuleWindow(it, root.windowId) }

    internal fun currentCapsuleSource(expected: CapsuleSource? = null): CapsuleSource? = runCatching {
        val root = mainApplicationRoot() ?: return null
        val window = capsuleWindowOf(root) ?: return null
        if (expected != null && expected.window != window) return CapsuleSource(window)
        if (window.packageName == packageName || isMainScreenLocked() || isProtectedPackageForReply(window.packageName)) return null
        val screen = snapshotOf(root, screenCounter.incrementAndGet(), Display.DEFAULT_DISPLAY, forCapsule = true)
        capsuleSourceOf(screen, expected?.conversation)
    }.getOrNull()

    internal fun capsuleSourceOf(screen: PhoneSnapshot, expected: CapsuleConversation? = null): CapsuleSource? {
        if (screen.error != null || screen.sensitive || screen.locked || screen.windowId < 0) return null
        val pkg = screen.packageName ?: return null
        val window = CapsuleWindow(pkg, screen.windowId)
        val metrics = resources.displayMetrics
        val editor = SafeChatInputPolicy.selectSafeChatInput(capsuleEditableCandidates(screen), metrics.heightPixels)
        if (editor == null && expected == null) return CapsuleSource(window)
        val title = extractChatContactName(screen)
        if (editor == null && title == null) return null
        val contentBottom = editor?.top ?: metrics.heightPixels
        val messageNodes = screen.elements.asSequence()
            .filter { element ->
                !element.editable && !element.isPassword && !element.masked &&
                    element.chatRegion != ChatHeaderContactExtractor.Region.TOOLBAR &&
                    (element.chatRegion == ChatHeaderContactExtractor.Region.CONTENT || element.bounds.top > metrics.heightPixels * 0.22) &&
                    element.bounds.bottom <= contentBottom &&
                    element.text.count(Char::isLetterOrDigit) >= 2
            }
            .take(24)
            .toList()
        val messages = messageNodes.mapTo(mutableSetOf()) { it.text }
        val identifiedMessages = messageNodes.filter {
            it.chatRegion == ChatHeaderContactExtractor.Region.CONTENT && !it.uniqueId.isNullOrBlank()
        }
            .groupBy { requireNotNull(it.uniqueId) }
            .mapNotNull { (id, nodes) -> nodes.singleOrNull()?.let { id to it.text } }
            .toMap()
        return CapsuleSource(window, CapsuleConversation(title, messages, identifiedMessages))
    }

    private fun capsuleEditableCandidates(screen: PhoneSnapshot): List<SafeChatInputPolicy.EditableNodeCandidate> =
        screen.elements.filter { it.editable }.map { element ->
            SafeChatInputPolicy.EditableNodeCandidate(
                id = element.path,
                text = element.text,
                description = element.description,
                hintText = element.hintText,
                className = element.className,
                resourceId = element.resourceId,
                editable = element.editable,
                enabled = element.enabled,
                visible = true,
                focused = element.focused,
                isPassword = element.isPassword,
                masked = element.masked,
                paymentTarget = element.paymentTarget || element.actionablePayment,
                left = element.bounds.left,
                top = element.bounds.top,
                right = element.bounds.right,
                bottom = element.bounds.bottom,
            )
        }

    private fun capsuleNode(root: AccessibilityNodeInfo, path: String): AccessibilityNodeInfo? {
        val parts = path.split('/')
        if (parts.firstOrNull() != "w${root.windowId}") return null
        var node = root
        for (part in parts.drop(1)) node = node.getChild(part.toIntOrNull() ?: return null) ?: return null
        return node
    }

    internal fun capsuleReplyEditor(source: CapsuleSourceGuard): AccessibilityNodeInfo? = runCatching {
        val root = mainApplicationRoot() ?: return null
        if (source.observeWindow(capsuleWindowOf(root)) != CapsuleSourceMatch.SAME) return null
        val screen = snapshotOf(root, screenCounter.incrementAndGet(), Display.DEFAULT_DISPLAY, forCapsule = true)
        if (!source.confirmsConversation(capsuleSourceOf(screen, source.source.conversation))) return null
        val editor = SafeChatInputPolicy.selectSafeChatInput(capsuleEditableCandidates(screen), resources.displayMetrics.heightPixels)
            ?: return null
        capsuleNode(root, editor.id)
    }.getOrNull()

    private fun isProtectedPackageForReply(pkg: String?): Boolean {
        if (pkg.isNullOrBlank() || PhoneBridge.isSensitivePackage(pkg) || AppCatalog.isPaymentRestricted(pkg)) return true
        return runCatching {
            val label = packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
            QuickPassStore.isFinancialAppLabel(label)
        }.getOrDefault(true)
    }

    internal fun fillChatReplySafely(
        text: String,
        source: CapsuleSourceGuard,
        expectedEditor: AccessibilityNodeInfo,
    ): DirectFillOutcome {
        check(!SafeChatInputPolicy.ALLOW_AUTO_SEND) { "Auto-send is strictly forbidden" }
        val cleanText = text.trim()
        if (source.invalidated || cleanText.isEmpty() || cleanText.length > MAX_TYPE_CHARS) {
            return DirectFillOutcome.UNVERIFIED
        }
        val settings = AgentSettingsStore(this)
        var outcome = DirectFillOutcome.UNVERIFIED
        val accepted = source.writeIfCurrent(expectedEditor, readLive = {
            val root = mainApplicationRoot() ?: return@writeIfCurrent null
            if (source.observeWindow(capsuleWindowOf(root)) != CapsuleSourceMatch.SAME) return@writeIfCurrent null
            val pkg = root.packageName?.toString()
            val snap = snapshotOf(root, screenCounter.incrementAndGet(), Display.DEFAULT_DISPLAY, forCapsule = true)
            val windowBlock = SafeChatInputPolicy.evaluateWindow(
                foregroundPackage = pkg,
                ownPackage = packageName,
                appAllowed = settings.capsuleVisible() && settings.overlayDataConsent() && pkg != null && pkg !in settings.blockedPackages(),
                paymentOrSensitivePackage = isProtectedPackageForReply(pkg),
                screenLocked = isMainScreenLocked() || snap.locked,
                windowSensitive = snap.sensitive || snap.elements.any { it.isPassword || it.paymentTarget || it.actionablePayment },
            )
            if (windowBlock != null) {
                outcome = DirectFillOutcome.BLOCKED_SENSITIVE
                return@writeIfCurrent null
            }
            val current = capsuleSourceOf(snap, source.source.conversation) ?: return@writeIfCurrent null
            val selected = SafeChatInputPolicy.selectSafeChatInput(capsuleEditableCandidates(snap), resources.displayMetrics.heightPixels)
                ?: return@writeIfCurrent null
            val targetNode = capsuleNode(root, selected.id) ?: return@writeIfCurrent null
            val stillLive = runCatching { targetNode.refresh() }.getOrDefault(false)
            val targetSensitive = Build.VERSION.SDK_INT >= 34 && targetNode.isAccessibilityDataSensitive
            if (!stillLive || !targetNode.isEditable || !targetNode.isEnabled || !targetNode.isVisibleToUser ||
                targetNode.isPassword || targetSensitive || isPaymentTarget(root, targetNode)
            ) {
                outcome = DirectFillOutcome.BLOCKED_SENSITIVE
                return@writeIfCurrent null
            }
            CapsuleEditor(current, targetNode)
        }, write = { targetNode ->
            !isMainScreenLocked() && settings.capsuleVisible() && settings.overlayDataConsent() &&
                source.source.window.packageName !in settings.blockedPackages() &&
                source.confirmsConversation(currentCapsuleSource(source.source)) && !source.invalidated &&
                performSetText(targetNode, cleanText)
        })
        if (!accepted) return outcome
        runCatching {
            val clipboard = getSystemService(ClipboardManager::class.java)
            clipboard?.setPrimaryClip(ClipData.newPlainText("rurea-reply", cleanText))
        }
        return DirectFillOutcome.FILLED_AND_COPIED
    }

    /**
     * P6-next candidate 1: guarded fallback for clickable non-editable custom
     * input surfaces. Click to focus, abort on any package/window change before
     * writing, then setText / clipboard paste / ASCII shell input, each verified
     * by re-reading the field. Clipboard hygiene and password/disabled guards
     * are unchanged; CONTAINS is UNVERIFIED and never retried.
     */
    private fun customInputFallback(
        root: AccessibilityNodeInfo,
        node: AccessibilityNodeInfo,
        elementId: String?,
        text: String,
        displayId: Int,
    ): String {
        val originalPackage = root.packageName?.toString()
        val originalWindowId = root.windowId
        node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        var current: AccessibilityNodeInfo? = null
        var accepted = false
        repeat(10) {
            if (cancelRequested) return "CANCELLED"
            Thread.sleep(400)
            val freshRoot = rootFor(displayId) ?: return@repeat
            val packageUnchanged = originalPackage == null || freshRoot.packageName?.toString() == originalPackage
            if (TypeFallbackDecision.abort(packageUnchanged && freshRoot.windowId == originalWindowId)) {
                Log.w("DshPhoneA11y", "type display=$displayId custom fallback aborted: window changed")
                return "SCREEN_CHANGED_DURING_TYPE"
            }
            val fresh = findFocusedEditable(freshRoot) ?: findEditableInSubtree(node) ?: node
            if (fresh.isPassword) return "PASSWORD_FIELD_BLOCKED"
            if (isPaymentTarget(freshRoot, fresh)) return "PAYMENT_HARD_DENIED"
            if (!fresh.isEnabled) return "ELEMENT_DISABLED"
            current = fresh
            accepted = setTextOnNode(fresh, text) || accepted
            val m = matchText(fresh, text)
            if (m == TextMatch.EXACT && accepted) {
                Log.i("DshPhoneA11y", "type display=$displayId result=OK_CUSTOM")
                return "OK"
            }
            if (m == TextMatch.CONTAINS) return unverified(displayId, elementId, "custom field holds extra text")
        }
        val target = current ?: node
        if (pasteText(target, text)) {
            Log.i("DshPhoneA11y", "type display=$displayId result=OK_CLIPBOARD_CUSTOM")
            return "OK"
        }
        if (displayId != Display.DEFAULT_DISPLAY && text.all { it.code in 0x20..0x7E }) {
            val shell = PhoneBridge.backgroundText(text)
            if (shell == "OK" && waitForText(target, text)) {
                Log.i("DshPhoneA11y", "type display=$displayId result=OK_SHELL_CUSTOM")
                return "OK"
            }
        }
        val outcome = TypeFallbackDecision.outcome(
            when (matchText(target, text)) {
                TextMatch.EXACT -> TypeFallbackDecision.Match.EXACT
                TextMatch.CONTAINS -> TypeFallbackDecision.Match.CONTAINS
                TextMatch.MISMATCH -> TypeFallbackDecision.Match.MISMATCH
            },
            accepted,
        )
        Log.i("DshPhoneA11y", "type display=$displayId custom fallback result=$outcome")
        return when (outcome) {
            TypeFallbackDecision.Outcome.OK -> "OK"
            TypeFallbackDecision.Outcome.UNVERIFIED -> "SET_TEXT_UNVERIFIED"
            TypeFallbackDecision.Outcome.FAILED -> "SET_TEXT_FAILED"
        }
    }

    fun snapshotSummary(displayId: Int = Display.DEFAULT_DISPLAY): PhoneSnapshot? =
        runCatching { snapshot(displayId) }.getOrNull()

    internal fun weChatConfirmation(displayId: Int, documentName: String): WeChatFileTransfer.Confirmation? =
        rootFor(displayId)?.let { weChatConfirmation(it, documentName) }

    private fun weChatConfirmation(root: AccessibilityNodeInfo, documentName: String): WeChatFileTransfer.Confirmation? {
        if (root.packageName?.toString() != WeChatFileTransfer.PACKAGE) return null
        val window = root.window ?: return null
        if (!window.isActive || window.type != AccessibilityWindowInfo.TYPE_APPLICATION) return null
        val labels = mutableListOf<String>()
        var nodesLeft = MAX_ELEMENTS
        fun collect(node: AccessibilityNodeInfo, depth: Int): Boolean {
            if (--nodesLeft < 0 || depth > MAX_DEPTH) return false
            if (!node.isVisibleToUser) return true
            if (node.packageName?.toString() != WeChatFileTransfer.PACKAGE || node.isCheckable ||
                node.isEditable || node.isPassword || node.isScrollable || node.collectionInfo != null
            ) return false
            val text = node.text?.toString()?.takeIf(String::isNotBlank)
            val description = node.contentDescription?.toString()?.takeIf(String::isNotBlank)
            if (text != null) labels += text
            if (description != null && description != text) labels += description
            if (node.isClickable && text == null && description == null && node.childCount == 0) return false
            for (index in 0 until node.childCount) {
                val child = node.getChild(index) ?: return false
                if (!collect(child, depth + 1)) return false
            }
            return true
        }
        if (!collect(root, 0)) return null
        return WeChatFileTransfer.Confirmation(documentName, labels)
    }

    fun elementInfo(elementId: String, displayId: Int = Display.DEFAULT_DISPLAY): PhoneElement? =
        snapshotSummary(displayId)?.elements?.firstOrNull { it.id == elementId }

    /**
     * P6-next candidate 3: identity of the node an ordinal resolves to RIGHT NOW
     * on a display, using exactly the fields the approval card rendered. Null
     * when the screen/element cannot be read (caller must fail closed).
     */
    fun nodeIdentity(elementId: String, displayId: Int): String? = runCatching {
        val e = elementInfo(elementId, displayId) ?: return null
        val pkg = snapshotSummary(displayId)?.packageName
        ApprovalNodeBinding.identity(
            pkg,
            ScreenGuard.ElementSig(
                id = e.id,
                text = e.text,
                description = e.description,
                className = e.className,
                bounds = e.bounds.toShortString(),
                flags = "${e.clickable}${e.editable}${e.scrollable}${e.enabled}${e.isPassword}",
            ),
        )
    }.getOrNull()

    private fun findEditableInSubtree(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable) return node
        for (index in 0 until node.childCount) {
            findEditableInSubtree(node.getChild(index) ?: continue)?.let { return it }
        }
        return null
    }

    private fun findFirstEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (root.isEditable && root.isVisibleToUser) return root
        for (index in 0 until root.childCount) {
            findFirstEditable(root.getChild(index) ?: continue)?.let { return it }
        }
        return null
    }

    fun scroll(direction: String, displayId: Int = Display.DEFAULT_DISPLAY,
               onSwipe: ((ScrollFallbackPolicy.Swipe) -> Unit)? = null): String {
        if (displayId > Display.DEFAULT_DISPLAY) PhoneBridge.markBackgroundAction(this)
        val root = rootFor(displayId) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        if (isStaleScreen(displayId)) return "STALE_SCREEN"
        val action = when (direction.lowercase()) {
            "up", "backward" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            "down", "forward" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            "left" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
            "right" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
            else -> return "INVALID_DIRECTION"
        }
        val foreground = root.packageName?.toString() ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        if (ActionSafetyPolicy.isPaymentPackage(foreground)) return "PAYMENT_HARD_DENIED"
        if (foreground == packageName) return "SELF_UI_WRITE_DENIED"
        if (foreground in AgentSettingsStore(this).blockedPackages()) return "APP_BLOCKED"
        val scrollable = findScrollable(root)
        var afterSemanticScreen: PhoneSnapshot? = null
        if (scrollable != null) {
            val bounds = Rect().also(scrollable::getBoundsInScreen)
            val beforeScreen = snapshotSummary(displayId) ?: return "SCROLL_FAILED"
            val beforeFingerprint = fingerprintOf(beforeScreen)
            if (scrollable.performAction(action)) {
                Thread.sleep(320L)
                val afterScreen = snapshotSummary(displayId)
                if (afterScreen != null && (beforeFingerprint != fingerprintOf(afterScreen) ||
                    afterScreen.packageName != foreground || afterScreen.windowId != beforeScreen.windowId)) {
                    // Show the direction inside the container only when the semantic scroll changed the screen.
                    ScrollFallbackPolicy.swipe(direction, bounds.width(), bounds.height())?.let { swipe ->
                        onSwipe?.invoke(swipe.copy(fromX = swipe.fromX + bounds.left, fromY = swipe.fromY + bounds.top,
                            toX = swipe.toX + bounds.left, toY = swipe.toY + bounds.top))
                    }
                    return "OK"
                }
                if (cancelRequested) return "CANCELLED"
                if (afterScreen == null || afterScreen.packageName != foreground ||
                    afterScreen.windowId != beforeScreen.windowId ||
                    afterScreen.packageName == packageName ||
                    afterScreen.packageName in AgentSettingsStore(this).blockedPackages() ||
                    rootFor(displayId)?.windowId != beforeScreen.windowId ||
                    !ScrollFallbackPolicy.shouldFallbackAfterSemanticScroll(beforeFingerprint,
                        afterScreen.let(::fingerprintOf), afterScreen.sensitive, afterScreen.elements.any { it.isPassword },
                        ActionSafetyPolicy.isPaymentPackage(foreground))) return "SCROLL_FAILED"
                afterSemanticScreen = afterScreen
            }
        }
        val screen = afterSemanticScreen ?: snapshotSummary(displayId) ?: return "SCROLL_FAILED"
        if (screen.packageName != foreground || screen.error != null || screen.locked || screen.truncated ||
            !ScrollFallbackPolicy.shouldFallback("SCROLL_FAILED", screen.sensitive, screen.elements.any { it.isPassword },
                ActionSafetyPolicy.isPaymentPackage(foreground))) return "SCROLL_FAILED"
        val (width, height) = resolveDisplaySize(displayId) ?: return "SCROLL_FAILED"
        val swipe = ScrollFallbackPolicy.swipe(direction, width, height, ScrollFallbackPolicy.Insets(8, 32, 8, 32)) ?: return "SCROLL_FAILED"
        val dispatched = dispatchTouch(swipe.fromX, swipe.fromY, swipe.toX, swipe.toY, swipe.durationMs, displayId)
        if (dispatched == "OK_GESTURE") {
            onSwipe?.invoke(swipe)
            Thread.sleep(350L)
            return dispatched
        }
        if (displayId <= 0 || dispatched != "GESTURE_FAILED" || cancelRequested) return dispatched
        val fresh = snapshotSummary(displayId) ?: return "SCROLL_FAILED"
        if (fresh.packageName != foreground || fresh.locked || fresh.sensitive || fresh.truncated || fresh.error != null ||
            fresh.elements.any { it.isPassword }) return "SCROLL_FAILED"
        val shell = PhoneBridge.gesture(displayId, TouchGesture(com.dshpocket.agent.core.GesturePoint(swipe.fromX, swipe.fromY),
            com.dshpocket.agent.core.GesturePoint(swipe.toX, swipe.toY), swipe.durationMs.toInt(), false))
        if (shell == "OK" || shell == "OK_GESTURE") {
            onSwipe?.invoke(swipe)
            Thread.sleep(350L)
            return "OK_GESTURE"
        }
        return shell
    }

    fun key(key: String, displayId: Int = Display.DEFAULT_DISPLAY, escape: Boolean = false): String {
        if (displayId > Display.DEFAULT_DISPLAY) PhoneBridge.markBackgroundAction(this)
        // R16.1: Back/Home may leave a sensitive page even when no fresh
        // snapshot was published (the sensitive screen is never shown).
        if (!escape && isStaleScreen(displayId)) return "STALE_SCREEN"
        if (cancelRequested) return "CANCELLED"
        val normalized = key.lowercase()
        if (normalized !in setOf("back", "home", "recents")) return "INVALID_KEY"
        // P6-next candidate 2: home/recents are display-targeted on the virtual
        // display (Shizuku `input -d <id> keyevent 3/187`); never the main screen.
        val injected: Boolean
        if (displayId != Display.DEFAULT_DISPLAY) {
            val background = PhoneBridge.backgroundKey(normalized)
            if (background != "OK") return background
            injected = true
        } else {
            val action = when (normalized) {
                "back" -> GLOBAL_ACTION_BACK
                "home" -> GLOBAL_ACTION_HOME
                else -> GLOBAL_ACTION_RECENTS
            }
            injected = performGlobalAction(action)
        }
        if (!injected) return "KEY_FAILED"
        // Closing the last app leaves an empty display: legitimate, not an error.
        Thread.sleep(300)
        val windowPresent = rootFor(displayId) != null
        return when (KeyOutcomeDecision.decision(injected, windowPresent)) {
            KeyOutcomeDecision.Outcome.OK -> "OK"
            KeyOutcomeDecision.Outcome.OK_DISPLAY_EMPTY -> "OK_DISPLAY_EMPTY"
            KeyOutcomeDecision.Outcome.ERROR -> "KEY_FAILED"
        }
    }

    /**
     * rootInActiveWindow only follows the default display. Background tools
     * must select the application window on the requested virtual display.
     */
    internal fun unobscuredBounds(display: Int, windowId: Int, windowOnlyCapture: Boolean = Build.VERSION.SDK_INT >= 34): Rect? {
        val activeRoot = rootFor(display)?.takeIf { it.windowId == windowId } ?: return null
        val bounds = Rect().also(activeRoot::getBoundsInScreen)
        if (bounds.isEmpty) return null
        // Window-only capture cannot include pixels from an IME, notification, or another app.
        if (windowOnlyCapture) return bounds
        val windows = windowsOnAllDisplays.get(display) ?: return null
        val target = windows.firstOrNull { it.id == windowId && it.type == AccessibilityWindowInfo.TYPE_APPLICATION } ?: return null
        if (!bounds.intersect(Rect().also(target::getBoundsInScreen))) return null
        for (other in windows.filter { it.layer > target.layer }) {
            val overlap = Rect().also(other::getBoundsInScreen)
            if (!overlap.intersect(bounds)) continue
            // System bars may cover app-edge pixels in edge-to-edge apps. Crop those strips.
            if (other.type != AccessibilityWindowInfo.TYPE_SYSTEM) return null
            when {
                overlap.width() == bounds.width() && overlap.top == bounds.top -> bounds.top = overlap.bottom
                overlap.width() == bounds.width() && overlap.bottom == bounds.bottom -> bounds.bottom = overlap.top
                else -> return null
            }
        }
        return bounds.takeUnless { it.isEmpty }
    }

    internal fun visibleMainAppPackages(): Set<String>? = runCatching {
        val apps = windowsOnAllDisplays.get(Display.DEFAULT_DISPLAY)?.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
        if (apps.isNullOrEmpty()) return null
        apps.map { it.root?.packageName?.toString() ?: return null }.toSet()
    }.getOrNull()

    private fun rootFor(displayId: Int): AccessibilityNodeInfo? {
        if (displayId == Display.DEFAULT_DISPLAY) return rootInActiveWindow
        val all = try {
            windowsOnAllDisplays
        } catch (error: Throwable) {
            Log.w("DshPhoneA11y", "windowsOnAllDisplays failed", error)
            return null
        }
        val windows = all.get(displayId).orEmpty()
        val root = windows.asSequence()
            .sortedByDescending { it.layer }
            .firstNotNullOfOrNull { window ->
                if (window.type == AccessibilityWindowInfo.TYPE_APPLICATION) window.root else null
            }
        Log.i("DshPhoneA11y", "rootFor display=$displayId displays=${all.size()} windows=${windows.size} root=${root != null}")
        return root
    }

    /**
     * Resolves a positional id back to a node. The walk must mirror [snapshot]
     * exactly, caps included: ids only mean something within the traversal that
     * produced them, so an id past the snapshot's limit would otherwise resolve
     * to a node the model was never shown and act on it blind.
     */
    private fun findElement(root: AccessibilityNodeInfo, elementId: String): AccessibilityNodeInfo? {
        var current = 0
        fun visit(node: AccessibilityNodeInfo?, depth: Int): AccessibilityNodeInfo? {
            if (node == null || current >= MAX_ELEMENTS) return null
            if (depth > MAX_DEPTH) return null
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            val text = node.text?.toString()?.trim().orEmpty()
            val description = node.contentDescription?.toString()?.trim().orEmpty()
            val interesting = text.isNotEmpty() || description.isNotEmpty() ||
                node.isClickable || node.isEditable || node.isScrollable || node.isPassword
            if (interesting && node.isVisibleToUser && bounds.width() > 0 && bounds.height() > 0) {
                current += 1
                if ("n$current" == elementId) return node
            }
            for (index in 0 until node.childCount) {
                visit(node.getChild(index), depth + 1)?.let { return it }
            }
            return null
        }
        return visit(root, 0)
    }

    /**
     * R27.9.8 本机系统助手：按 **resource-id** 查节点（可跨 display）。
     *
     * 与位置型 `findElement` 的区别：系统助手窗口的节点顺序会随动画和异步加载
     * 漂移，位置 id 在两次快照之间不保证指向同一个控件，所以这里按
     * `viewIdResourceName` 全名（如 `com.miui.voiceassist:id/lyt_card`）匹配。
     *
     * [resourceId] 同时接受全名与去掉包名前缀的短名（`lyt_card`）。
     */
    private fun findByResourceId(root: AccessibilityNodeInfo, resourceId: String): AccessibilityNodeInfo? {
        val wanted = resourceId.trim()
        if (wanted.isEmpty()) return null
        val short = wanted.substringAfterLast('/')
        var found: AccessibilityNodeInfo? = null
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || found != null || depth > MAX_DEPTH) return
            val name = node.viewIdResourceName?.trim().orEmpty()
            if (!node.isPassword && name.isNotEmpty() && (name == wanted || name.substringAfterLast('/') == short)) {
                found = node
                return
            }
            for (index in 0 until node.childCount) visit(node.getChild(index), depth + 1)
        }
        visit(root, 0)
        return found
    }

    private fun findAllByResourceId(root: AccessibilityNodeInfo, resourceId: String): List<AccessibilityNodeInfo> {
        val wanted = resourceId.trim()
        if (wanted.isEmpty()) return emptyList()
        val short = wanted.substringAfterLast('/')
        val matches = mutableListOf<AccessibilityNodeInfo>()
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > MAX_DEPTH) return
            val name = node.viewIdResourceName?.trim().orEmpty()
            if (!node.isPassword && name.isNotEmpty() && (name == wanted || name.substringAfterLast('/') == short)) {
                matches += node
                // 文本采集会遍历整棵子树，嵌套的同名节点不能遮住同卡的其他正文。
                return
            }
            for (index in 0 until node.childCount) visit(node.getChild(index), depth + 1)
        }
        visit(root, 0)
        return matches
    }

    /**
     * R27.9.8.2 系统助手专用窗口查找：不限于 TYPE_APPLICATION，按 layer 从高到低遍历
     * 目标 [displayId] 上的所有窗口类型（覆盖小米超级小爱等悬浮层 / TYPE_SYSTEM / 应用窗），
     * 排除自身 Rurea 窗口；当 [packages] 非空时严格锁定目标包名最高层窗口，避免误读底层普通 App。
     */
    private fun assistantRootFor(
        displayId: Int,
        packages: Collection<String> = emptyList(),
    ): AccessibilityNodeInfo? {
        val windowList = try {
            if (Build.VERSION.SDK_INT >= 30) {
                windowsOnAllDisplays.get(displayId).orEmpty()
            } else if (displayId == Display.DEFAULT_DISPLAY) {
                windows.orEmpty()
            } else {
                emptyList()
            }
        } catch (error: Throwable) {
            Log.w("DshPhoneA11y", "assistantRootFor failed display=$displayId", error)
            emptyList()
        }
        val selfPkg = this.packageName
        val allowed = packages.asSequence().map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        val roots = windowList.asSequence()
            .sortedByDescending { it.layer }
            .mapNotNull { it.root }
            .filter { it.packageName?.toString() != selfPkg }
            .toList()
        if (allowed.isNotEmpty()) {
            val matched = roots.filter { it.packageName?.toString() in allowed }
            val chosen = matched.firstOrNull { it.childCount > 0 } ?: matched.firstOrNull()
            if (chosen != null) return chosen
            if (displayId == Display.DEFAULT_DISPLAY) {
                val active = rootInActiveWindow
                if (active?.packageName?.toString() in allowed) return active
            }
            return null
        }
        return roots.firstOrNull { it.childCount > 0 }
            ?: roots.firstOrNull()
            ?: if (displayId == Display.DEFAULT_DISPLAY) {
                rootInActiveWindow?.takeIf { it.packageName?.toString() != selfPkg }
            } else {
                null
            }
    }

    /** 小爱 7.13 的正文位于默认被无障碍树省略的子节点中。只在助手调用期间展开，返回是否改变了标志。 */
    internal fun setAssistantCardNodesIncluded(include: Boolean): Boolean {
        val info = serviceInfo ?: return false
        val flag = AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
        if ((info.flags and flag != 0) == include) return false
        info.flags = if (include) info.flags or flag else info.flags and flag.inv()
        serviceInfo = info
        return true
    }

    /** 读取某个 resource-id 节点的可见文本（含子节点文本），多张卡片时优先最新可见一张，找不到返回 null。 */
    fun resourceText(
        resourceId: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        packages: Collection<String> = emptyList(),
    ): String? {
        val root = assistantRootFor(displayId, packages) ?: return null
        val matches = findAllByResourceId(root, resourceId)
        if (matches.isEmpty()) return null
        fun collectText(node: AccessibilityNodeInfo): String? {
            val parts = linkedSetOf<String>()
            fun collect(current: AccessibilityNodeInfo?, depth: Int) {
                if (current == null || depth > MAX_DEPTH) return
                if (current.isPassword) return
                // 问题回显可能被截断，加载文案也会轮换。按节点排除两者，避免靠猜测文案判断正文。
                when (current.viewIdResourceName) {
                    "com.miui.voiceassist:id/template_query_text",
                    "com.miui.voiceassist:id/loading_text_view",
                    "com.miui.voiceassist:id/loading_text" -> return
                }
                current.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { parts += it }
                current.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { parts += it }
                for (index in 0 until current.childCount) collect(current.getChild(index), depth + 1)
            }
            collect(node, 0)
            return parts.joinToString("\n").takeIf { it.isNotBlank() }
        }
        // 新卡还没文字时继续等，不能退回到上一轮的卡片。
        val latest = matches.lastOrNull { it.isVisibleToUser } ?: matches.last()
        return collectText(latest)
    }

    /** 某个 resource-id 节点当前是否存在且可见 —— 用于判断系统助手悬浮窗是否真的拉起。 */
    fun hasResource(
        resourceId: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        packages: Collection<String> = emptyList(),
    ): Boolean {
        val root = assistantRootFor(displayId, packages) ?: return false
        return findByResourceId(root, resourceId)?.isVisibleToUser == true
    }

    /** 点击某个 resource-id 节点。支持 clickableAncestor 与 dispatchTouch 兜底，确保自定义 View 可点中。 */
    fun tapResource(
        resourceId: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        packages: Collection<String> = emptyList(),
    ): String {
        if (displayId > Display.DEFAULT_DISPLAY) PhoneBridge.markBackgroundAction(this)
        val root = assistantRootFor(displayId, packages) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        val node = findByResourceId(root, resourceId) ?: return "RESOURCE_NOT_FOUND"
        if (!node.isVisibleToUser) return "RESOURCE_NOT_VISIBLE"
        if (node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "OK"
        val ancestor = clickableAncestor(node)
        if (ancestor != null && ancestor.isVisibleToUser && ancestor.isEnabled && !ancestor.isPassword &&
            ancestor.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        ) {
            return "OK"
        }
        val bounds = Rect().also(node::getBoundsInScreen)
        if (bounds.width() > 0 && bounds.height() > 0) {
            val touched = dispatchTouch(
                bounds.exactCenterX(),
                bounds.exactCenterY(),
                bounds.exactCenterX(),
                bounds.exactCenterY(),
                60,
                displayId,
            )
            if (touched == "OK_GESTURE") return "OK"
        }
        return "TAP_FAILED"
    }

    /** 对某个 resource-id 节点执行 ACTION_SET_TEXT。返回与 [type] 相同的回执约定。 */
    fun setTextResource(
        resourceId: String,
        text: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        packages: Collection<String> = emptyList(),
    ): String {
        if (text.length > MAX_TYPE_CHARS) return "TEXT_TOO_LONG"
        val root = assistantRootFor(displayId, packages) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        val node = findByResourceId(root, resourceId) ?: return "RESOURCE_NOT_FOUND"
        if (!node.isEditable) return "ELEMENT_NOT_EDITABLE"
        return if (setTextOnNode(node, text)) "OK" else "SET_TEXT_FAILED"
    }

    /**
     * 在指定窗口中查找可见、可编辑、非密码的输入框（优先已聚焦、EditText 类型与底部区域）。
     */
    private fun findAssistantEditText(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val candidates = mutableListOf<AccessibilityNodeInfo>()
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > MAX_DEPTH) return
            if (node.isVisibleToUser && node.isEnabled && node.isEditable && !node.isPassword) {
                candidates += node
            }
            for (index in 0 until node.childCount) visit(node.getChild(index), depth + 1)
        }
        visit(root, 0)
        if (candidates.isEmpty()) return null
        return candidates.sortedWith(
            compareByDescending<AccessibilityNodeInfo> { it.isFocused }
                .thenByDescending { it.className?.toString().orEmpty().contains("EditText") }
                .thenByDescending { Rect().also(it::getBoundsInScreen).bottom },
        ).first()
    }

    /** 目标 [displayId] 的系统助手窗口中是否已展开可见、可编辑、非密码的输入框。 */
    fun hasActiveEditText(
        displayId: Int = Display.DEFAULT_DISPLAY,
        packages: Collection<String> = emptyList(),
    ): Boolean {
        val root = assistantRootFor(displayId, packages) ?: return false
        return findAssistantEditText(root) != null
    }

    /**
     * R27.9.8.1 系统助手纯文字输入：优先尝试 [inputId] 本身是否可编辑，
     * 否则在目标 [displayId] 窗口内查找可见、可编辑、非密码的 EditText
     * （优先已聚焦或位于底部区域）并执行 ACTION_SET_TEXT。
     */
    fun setTextInActiveEditText(
        text: String,
        displayId: Int = Display.DEFAULT_DISPLAY,
        inputId: String? = null,
        packages: Collection<String> = emptyList(),
    ): String {
        if (text.length > MAX_TYPE_CHARS) return "TEXT_TOO_LONG"
        val root = assistantRootFor(displayId, packages) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        val direct = inputId?.takeIf { it.isNotBlank() }
            ?.let { findByResourceId(root, it) }
            ?.takeIf { it.isVisibleToUser && it.isEnabled && it.isEditable && !it.isPassword }
        val target = direct ?: findAssistantEditText(root) ?: return "EDIT_TEXT_NOT_FOUND"
        if (target.isPassword) return "PASSWORD_FIELD_BLOCKED"
        if (isPaymentTarget(root, target)) return "PAYMENT_HARD_DENIED"
        return if (setTextOnNode(target, text)) "OK" else "SET_TEXT_FAILED"
    }

    /**
     * 在指定 [displayId] 的系统助手窗口中查找「发送」按钮：
     * 优先 content-desc / text 精确或包含「发送」，其次 resource-id 含 `send`；
     * 排除可编辑输入框自身，避免误点包含用户文本的 EditText。
     */
    private fun findAssistantSendButton(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        data class Candidate(val priority: Int, val bounds: Rect, val clickable: AccessibilityNodeInfo)
        val candidates = mutableListOf<Candidate>()
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > MAX_DEPTH) return
            if (node.isVisibleToUser && node.isEnabled && !node.isPassword && !node.isEditable) {
                val label = node.text?.toString()?.trim().orEmpty()
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                val shortId = node.viewIdResourceName?.substringAfterLast('/')?.lowercase().orEmpty()
                val priority = when {
                    label == "发送" || desc == "发送" -> 3
                    label.contains("发送") || desc.contains("发送") -> 2
                    shortId.contains("send") -> 1
                    else -> 0
                }
                if (priority > 0) {
                    val clickable = if (node.isClickable) node else clickableAncestor(node)
                    if (clickable != null && clickable.isVisibleToUser && clickable.isEnabled &&
                        !clickable.isPassword && !clickable.isEditable
                    ) {
                        val bounds = Rect().also(clickable::getBoundsInScreen)
                        candidates += Candidate(priority, bounds, clickable)
                    }
                }
            }
            for (index in 0 until node.childCount) visit(node.getChild(index), depth + 1)
        }
        visit(root, 0)
        return candidates.sortedWith(
            compareByDescending<Candidate> { it.priority }
                .thenByDescending { it.bounds.bottom }
                .thenByDescending { it.bounds.right },
        ).firstOrNull()?.clickable
    }

    /**
     * R27.9.8.1 系统助手指令提交：优先在目标 [displayId] 窗口内点击「发送」按钮
     * （匹配 content-desc / text 含「发送」或 resource-id 含 `send`），
     * 若无独立发送按钮则对当前 EditText 执行 ACTION_IME_ENTER（API 30+）兜底。
     */
    fun submitAssistantInput(
        displayId: Int = Display.DEFAULT_DISPLAY,
        packages: Collection<String> = emptyList(),
    ): String {
        if (displayId > Display.DEFAULT_DISPLAY) PhoneBridge.markBackgroundAction(this)
        var root = assistantRootFor(displayId, packages) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
        var sendButton = findAssistantSendButton(root)
        if (sendButton == null) {
            // 填字后语音键切「发送」键可能有短暂重绘窗口，稍等一次再查。
            runCatching { Thread.sleep(200L) }
            root = assistantRootFor(displayId, packages) ?: return "ACCESSIBILITY_NO_ACTIVE_WINDOW"
            sendButton = findAssistantSendButton(root)
        }
        if (sendButton != null) {
            if (isPaymentTarget(root, sendButton)) return "PAYMENT_HARD_DENIED"
            if (sendButton.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "OK"
            val bounds = Rect().also(sendButton::getBoundsInScreen)
            if (bounds.width() > 0 && bounds.height() > 0 &&
                dispatchTouch(bounds.exactCenterX(), bounds.exactCenterY(),
                    bounds.exactCenterX(), bounds.exactCenterY(), 60, displayId) == "OK_GESTURE"
            ) {
                return "OK"
            }
        }
        val edit = findAssistantEditText(root) ?: return "SEND_BUTTON_NOT_FOUND"
        if (isPaymentTarget(root, edit)) return "PAYMENT_HARD_DENIED"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            edit.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        ) {
            return "OK"
        }
        return "SEND_FAILED"
    }

    private fun autonomousContext(root: AccessibilityNodeInfo, displayId: Int, toolName: String, elementId: String): ActionSafetyPolicy.ActionContext? {
        if (getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true) return null
        val screen = snapshotOf(root, 0, displayId)
        if (ScreenGuard.isStaleForElement(fingerprintOf(screen), elementId)) return null
        return liveContextOf(screen, toolName)
    }

    /**
     * R16.3: context for a relocated browsing target. The relocation itself
     * verified package + identity + bounded shift, so the published-fingerprint
     * check is replaced by a fresh full-policy evaluation on the live screen.
     */
    private fun liveContext(root: AccessibilityNodeInfo, displayId: Int, toolName: String): ActionSafetyPolicy.ActionContext? {
        if (getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true) return null
        val screen = snapshotOf(root, 0, displayId)
        if (screen.error != null || screen.locked) return null
        return liveContextOf(screen, toolName)
    }

    private fun liveContextOf(screen: PhoneSnapshot, toolName: String): ActionSafetyPolicy.ActionContext {
        return ActionSafetyPolicy.ActionContext(
            toolName = toolName,
            risk = ToolRisk.PHONE,
            screenPackage = screen.packageName,
            screenSensitiveReason = screen.sensitiveReason,
            approvalMode = AgentSettingsStore(this).approvalMode(),
            screenSensitive = screen.sensitive,
            sensitiveScreenPackage = PhoneBridge.isSensitivePackage(screen.packageName),
            blockedPackages = AgentSettingsStore(this).blockedPackages(),
            screenVerified = !screen.truncated,
            selfScreen = screen.packageName == this.packageName,
        )
    }

    private fun relocateBrowsingTarget(root: AccessibilityNodeInfo, displayId: Int, elementId: String): String? {
        val published = PhoneBridge.publishedSnapshot() ?: return null
        if (published.displayId != displayId || published.windowId != root.windowId || published.sensitive || published.locked ||
            ScreenGuard.isStaleForElement(fingerprintOf(published), elementId)) return null
        val live = snapshotOf(root, 0, displayId)
        if (live.error != null || live.locked || live.sensitive) return null
        fun convert(elements: List<PhoneElement>) = elements.map {
            ElementRelocator.Element(
                id = it.id,
                text = it.text,
                description = it.description,
                className = it.className,
                resourceId = it.resourceId,
                editable = it.editable,
                password = it.isPassword,
                centerX = it.bounds.exactCenterX().toInt(),
                centerY = it.bounds.exactCenterY().toInt(),
            )
        }
        return ElementRelocator.relocate(
            published.packageName, live.packageName,
            convert(published.elements), convert(live.elements), elementId,
        )
    }

    /**
     * R16.3 three-layer tap: accessibility coordinate tap, then the built-in
     * shell host on a virtual display. Only called after the safety policy
     * verified the exact target; payment/password/self protections ran first.
     */
    private fun tapWithFallback(node: AccessibilityNodeInfo, displayId: Int): String {
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (bounds.width() <= 0 || bounds.height() <= 0) return "ELEMENT_HAS_NO_BOUNDS"
        val x = bounds.exactCenterX()
        val y = bounds.exactCenterY()
        val context = paymentContext(node, "phone_tap")
        val identity = context.forNode(node)
        fun recheck(): String? {
            val live = snapshot(displayId)
            tapPointRefusal(live, x, y)?.let { return it }
            if (!node.refresh() || !node.isVisibleToUser || !node.isEnabled || live.windowId != node.windowId ||
                context.forNode(node) != identity || Rect().also(node::getBoundsInScreen) != bounds) return "STALE_SCREEN"
            return null
        }
        recheck()?.let { return it }
        val gestureResult = dispatchTouch(x, y, x, y, 60, displayId)
        return when (TapFallbackDecision.afterGesture(gestureResult, displayId)) {
            TapFallbackDecision.Next.DONE -> "OK_GESTURE"
            TapFallbackDecision.Next.SHELL -> {
                recheck()?.let { return it }
                val shell = PhoneBridge.backgroundTap(displayId, x.toInt(), y.toInt())
                if (TapFallbackDecision.afterShell(shell == "OK") == TapFallbackDecision.Next.DONE) "OK_SHELL" else shell
            }
            else -> gestureResult
        }
    }

    private fun ActionSafetyPolicy.ActionContext.forNode(node: AccessibilityNodeInfo) = copy(
        targetResolved = node.isVisibleToUser && node.packageName?.toString() == screenPackage,
        targetText = if (node.isPassword) "" else node.text?.toString(),
        targetDescription = if (node.isPassword) "" else node.contentDescription?.toString(),
        targetClassName = node.className?.toString(),
        targetHintText = hintTextOf(node),
        targetResourceId = resourceIdOf(node),
        targetClickable = node.isClickable,
        targetEditable = node.isEditable,
        targetPassword = node.isPassword,
        targetTextIsHint = textIsHint(node),
        targetBrowsingContent = isBrowsingContent(node),
        targetCheckable = node.isCheckable,
    )

    private fun explorationRoot(displayId: Int): AccessibilityNodeInfo? {
        if (displayId <= 0 || getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true) return null
        val top = runCatching { windowsOnAllDisplays.get(displayId).orEmpty().maxByOrNull { it.layer } }.getOrNull()
        return top?.takeIf { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }?.root
    }

    internal fun explorationScreen(displayId: Int): PhoneSnapshot? {
        val root = explorationRoot(displayId) ?: return null
        val screen = snapshotOf(root, screenCounter.incrementAndGet(), displayId)
        val containerId = findScrollable(root)?.viewIdResourceName.orEmpty()
        // The scroll container stays stable as list items enter or leave the viewport.
        return screen.copy(explorePageKey = listOf(screen.packageName, root.className, containerId).joinToString("/"))
    }

    internal fun exploreNavigation(
        displayId: Int,
        packageName: String,
        call: com.dshpocket.agent.core.ToolCall,
        published: PhoneSnapshot?,
        cancelled: () -> Boolean,
    ): String {
        val denied = ActionSafetyPolicy.EXPLORE_WRITE_DENIED
        val root = explorationRoot(displayId) ?: return denied
        val screen = snapshotOf(root, 0, displayId)
        val context = ActionSafetyPolicy.ActionContext(
            toolName = call.name, risk = ToolRisk.PHONE, arguments = call.arguments,
            screenPackage = screen.packageName, screenSensitive = screen.sensitive,
            screenSensitiveReason = screen.sensitiveReason, explorePackage = packageName, screenVerified = true,
            blockedPackages = AgentSettingsStore(this).blockedPackages(),
        )
        if (packageName in context.blockedPackages) return "APP_BLOCKED"
        if (published?.displayId != displayId || fingerprintOf(published) != fingerprintOf(screen)) return "STALE_SCREEN"
        if (call.name == "phone_scroll") {
            val decision = ActionSafetyPolicy.evaluate(context)
            if (decision.tier != ActionSafetyPolicy.Tier.AUTONOMOUS) return decision.code
            val node = findScrollable(root)?.takeIf { it.isEnabled && it.isVisibleToUser && it.packageName?.toString() == packageName }
                ?: return "NO_SCROLLABLE"
            val action = when (call.arguments["direction"]) {
                "up" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                "down" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                "left" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
                "right" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
                else -> return denied
            }
            if (cancelled() || explorationRoot(displayId)?.windowId != root.windowId) return denied
            return if (node.performAction(action)) "OK" else "SCROLL_FAILED"
        }
        if (call.name != "phone_tap") return denied
        val id = call.arguments["element"] as? String ?: return denied
        val label = findElement(root, id) ?: return denied
        val target = (label.takeIf { it.isClickable } ?: clickableAncestor(label)) ?: return denied
        if (!target.isEnabled || !target.isVisibleToUser || target.packageName?.toString() != packageName ||
            AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK !in target.actionList
        ) return denied
        val decision = ActionSafetyPolicy.evaluate(context.forNode(label).copy(targetClickable = true))
        if (decision.tier != ActionSafetyPolicy.Tier.AUTONOMOUS) return decision.code
        var remaining = MAX_ELEMENTS
        fun safeSubtree(node: AccessibilityNodeInfo, depth: Int): Boolean {
            if (--remaining < 0 || depth > MAX_DEPTH) return false
            if (!node.isVisibleToUser) return true
            if (node.isCheckable || node.isEditable || node.isPassword || node.packageName?.toString() != packageName ||
                ActionSafetyPolicy.exploreTargetHasWriteSignal(context.forNode(node))
            ) return false
            return (0 until node.childCount).all { index ->
                node.getChild(index)?.let { safeSubtree(it, depth + 1) } == true
            }
        }
        if (!safeSubtree(target, 0) || cancelled() || explorationRoot(displayId)?.windowId != root.windowId) return denied
        return if (target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) "OK" else "EXPLORE_TAP_FAILED"
    }

    private fun tapObservation(
        onNavigation: ((PlaybookObservation.Navigated) -> Unit)?,
        node: AccessibilityNodeInfo,
        target: AccessibilityNodeInfo?,
        context: () -> ActionSafetyPolicy.ActionContext?,
    ): PlaybookObservation.Navigated? = runCatching {
        if (onNavigation == null || target == null || node.isEditable || node.isCheckable) return@runCatching null
        val hint = PlaybookRunTracker.tapHint(node.text?.toString(), node.contentDescription?.toString())
            ?: return@runCatching null
        val ctx = context()?.copy(approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED) ?: return@runCatching null
        val pkg = ctx.screenPackage ?: return@runCatching null
        val label = ctx.forNode(node).copy(targetBrowsingContent = true)
        if (ActionSafetyPolicy.evaluate(label).tier != ActionSafetyPolicy.Tier.AUTONOMOUS ||
            tapActionRestriction(ctx, target) != null
        ) return@runCatching null
        PlaybookObservation.Navigated(pkg, hint)
    }.getOrNull()

    private fun searchObservation(
        node: AccessibilityNodeInfo,
        context: () -> ActionSafetyPolicy.ActionContext?,
    ): PlaybookObservation.Navigated? = runCatching {
        // A fixed sample tests the field's semantics independently of the user's input.
        val ctx = context()?.copy(
            approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED,
            arguments = mapOf("text" to "search"),
        ) ?: return@runCatching null
        val pkg = ctx.screenPackage ?: return@runCatching null
        if (ActionSafetyPolicy.evaluate(ctx.forNode(node)).tier != ActionSafetyPolicy.Tier.AUTONOMOUS) return@runCatching null
        PlaybookObservation.Navigated(pkg, PlaybookRunTracker.Hint.SEARCH_FIELD)
    }.getOrNull()

    private fun paymentContext(root: AccessibilityNodeInfo, toolName: String) = ActionSafetyPolicy.ActionContext(
        toolName = toolName,
        risk = ToolRisk.PHONE,
        screenPackage = root.packageName?.toString(),
    )

    private fun isPaymentTarget(root: AccessibilityNodeInfo, node: AccessibilityNodeInfo): Boolean =
        ActionSafetyPolicy.evaluate(paymentContext(root, "phone_type").forNode(node)).tier == ActionSafetyPolicy.Tier.HARD_DENY

    private fun autonomousVeto(ctx: ActionSafetyPolicy.ActionContext, node: AccessibilityNodeInfo): String? {
        val verdict = ActionSafetyPolicy.evaluate(ctx.forNode(node))
        return verdict.code.takeUnless { verdict.tier == ActionSafetyPolicy.Tier.AUTONOMOUS }
    }

    internal fun tapActionRestriction(ctx: ActionSafetyPolicy.ActionContext, elementId: String, displayId: Int): ActionSafetyPolicy.Verdict? {
        val root = rootFor(displayId)
        val node = root?.let { findElement(it, elementId) }
        return tapActionRestriction(ctx, node?.let { if (it.isClickable) it else clickableAncestor(it) ?: it })
    }

    private fun tapActionRestriction(ctx: ActionSafetyPolicy.ActionContext, target: AccessibilityNodeInfo?): ActionSafetyPolicy.Verdict? {
        val approval = ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, "TAP_APPROVAL", "tap needs a verified accessibility click target")
        if (target == null || !target.isEnabled || !target.isVisibleToUser || target.packageName?.toString() != ctx.screenPackage) {
            return approval
        }
        // A text label can be a child of the real click target. Check the action
        // owner and its visible labels, including labels outside the snapshot cap.
        var remaining = MAX_ELEMENTS
        var restriction: ActionSafetyPolicy.Verdict? = null
        fun inspect(node: AccessibilityNodeInfo, depth: Int): ActionSafetyPolicy.Verdict? {
            if (--remaining < 0 || depth > MAX_DEPTH) return approval
            if (!node.isVisibleToUser) return null
            val verdict = ActionSafetyPolicy.evaluate(ctx.forNode(node))
            if (verdict.tier == ActionSafetyPolicy.Tier.HARD_DENY) return verdict
            if (verdict.code == "OUTWARD_ACTION_APPROVAL") restriction = verdict
            if (node.isPassword || node.isCheckable || (node.isEditable && verdict.tier != ActionSafetyPolicy.Tier.AUTONOMOUS)) {
                restriction = restriction ?: approval
            }
            for (index in 0 until node.childCount) {
                val child = node.getChild(index) ?: continue
                inspect(child, depth + 1)?.let { return it }
            }
            return null
        }
        // R16.3: a verified target without ACTION_CLICK may use the coordinate
        // fallback layers; this is a capability gap, not a risk finding.
        return inspect(target, 0) ?: restriction ?: ActionSafetyPolicy.Verdict(
            ActionSafetyPolicy.Tier.REQUIRE_APPROVAL,
            "TAP_NEEDS_FALLBACK",
            "verified target lacks ACTION_CLICK; coordinate fallback may run after policy checks",
        ).takeUnless {
            AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK in target.actionList
        }
    }

    private fun clickableAncestor(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var parent = node.parent
        var depth = 0
        while (parent != null && depth < 8) {
            if (parent.isClickable) return parent
            parent = parent.parent
            depth += 1
        }
        return null
    }

    private fun findFocusedEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        fun visit(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.isEditable && node.isFocused) return node
            for (index in 0 until node.childCount) {
                visit(node.getChild(index))?.let { return it }
            }
            return null
        }
        return visit(root)
    }

    private fun findScrollable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        fun visit(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.isScrollable) return node
            for (index in 0 until node.childCount) {
                visit(node.getChild(index))?.let { return it }
            }
            return null
        }
        return visit(root)
    }

    private fun hintTextOf(node: AccessibilityNodeInfo): String {
        if (node.isPassword || Build.VERSION.SDK_INT < 26) return ""
        val hint = node.hintText?.toString()?.trim().orEmpty()
        return HINT_PERSONAL_DATA.replace(hint, "[已隐藏]").take(MAX_TEXT)
    }

    private fun resourceIdOf(node: AccessibilityNodeInfo): String =
        if (node.isPassword) "" else node.viewIdResourceName?.substringAfterLast('/')?.take(MAX_TEXT).orEmpty()

    private fun textIsHint(node: AccessibilityNodeInfo): Boolean =
        !node.isPassword && Build.VERSION.SDK_INT >= 26 && node.isShowingHintText

    private fun isBrowsingContent(node: AccessibilityNodeInfo): Boolean =
        !node.isEditable && !node.isCheckable &&
            (CONTENT_TITLE.containsMatchIn(resourceIdOf(node)) ||
                (node.className?.toString() == "android.widget.TextView" && node.collectionItemInfo != null))

    fun captureDisplayJpeg(
        displayId: Int,
        maxSidePx: Int = 1280,
        timeoutMs: Long = 3_500L,
    ): Result<Pair<ByteArray, Pair<Int, Int>>> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return Result.failure(IllegalStateException("SCREENSHOT_UNSUPPORTED: requires Android 11+ (API 30)"))
        }
        return captureDisplayJpegApi30(displayId, maxSidePx, timeoutMs)
    }

    /** Capture exactly the application window whose accessibility tree the capsule checked. */
    internal fun captureCapsuleWindow(windowId: Int): ByteArray? {
        if (Build.VERSION.SDK_INT < 34 || windowId < 0) return null
        return captureDisplayJpegApi30(Display.DEFAULT_DISPLAY, 1280, 3000, windowId).getOrNull()?.first
    }

    internal fun captureOcrWindow(displayId: Int, windowId: Int): Pair<ByteArray, Rect>? {
        if (Build.VERSION.SDK_INT < 34) return null
        val root = rootFor(displayId)?.takeIf { it.windowId == windowId } ?: return null
        val bounds = Rect().also(root::getBoundsInScreen)
        val shot = captureDisplayJpegApi30(displayId, 1600, 2500, windowId).getOrElse {
            Log.d("RureaOcr", "Window capture unavailable: " + it.message?.substringBefore(':'))
            return null
        }
        return shot.first to bounds
    }

    @TargetApi(Build.VERSION_CODES.R)
    private fun captureDisplayJpegApi30(
        displayId: Int,
        maxSidePx: Int,
        timeoutMs: Long,
        windowId: Int? = null,
    ): Result<Pair<ByteArray, Pair<Int, Int>>> {
        val latch = CountDownLatch(1)
        var outcome: Result<Pair<ByteArray, Pair<Int, Int>>> =
            Result.failure(IllegalStateException("SCREENSHOT_TIMEOUT"))
        try {
            val callback = object : TakeScreenshotCallback {
                    override fun onSuccess(screenshot: ScreenshotResult) {
                        var hardwareBitmap: Bitmap? = null
                        var software: Bitmap? = null
                        var scaled: Bitmap? = null
                        try {
                            hardwareBitmap = Bitmap.wrapHardwareBuffer(
                                screenshot.hardwareBuffer,
                                screenshot.colorSpace,
                            )
                            if (hardwareBitmap == null) {
                                outcome = Result.failure(IllegalStateException("SCREENSHOT_WRAP_FAILED"))
                                return
                            }
                            software = hardwareBitmap.copy(Bitmap.Config.ARGB_8888, false)
                            if (software == null) {
                                outcome = Result.failure(IllegalStateException("SCREENSHOT_COPY_FAILED"))
                                return
                            }
                            if (windowId == null) capturedDisplaySizes[displayId] = software.width to software.height
                            val maxDim = maxOf(software.width, software.height).coerceAtLeast(1)
                            scaled = if (maxDim > maxSidePx) {
                                val ratio = maxSidePx.toFloat() / maxDim.toFloat()
                                val sw = (software.width * ratio).toInt().coerceAtLeast(1)
                                val sh = (software.height * ratio).toInt().coerceAtLeast(1)
                                Bitmap.createScaledBitmap(software, sw, sh, true)
                            } else {
                                software
                            }
                            val out = ByteArrayOutputStream()
                            val compressed = scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
                            outcome = if (compressed) {
                                Result.success(out.toByteArray() to (scaled.width to scaled.height))
                            } else {
                                Result.failure(IllegalStateException("SCREENSHOT_COMPRESS_FAILED"))
                            }
                        } catch (t: Throwable) {
                            outcome = Result.failure(t)
                        } finally {
                            if (scaled != null && scaled !== software) scaled.recycle()
                            software?.recycle()
                            hardwareBitmap?.recycle()
                            runCatching { screenshot.hardwareBuffer.close() }
                            latch.countDown()
                        }
                    }

                    override fun onFailure(errorCode: Int) {
                        val reason = when (errorCode) {
                            ERROR_TAKE_SCREENSHOT_SECURE_WINDOW ->
                                "SECURE_WINDOW: target app blocks screenshots"
                            ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT ->
                                "SCREENSHOT_RATE_LIMITED: wait 1s before retrying"
                            ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS ->
                                "SCREENSHOT_NO_ACCESSIBILITY_ACCESS"
                            else -> "SCREENSHOT_FAILED(code=$errorCode)"
                        }
                        outcome = Result.failure(IllegalStateException(reason))
                        latch.countDown()
                    }
                }
            if (windowId == null) takeScreenshot(displayId, { it.run() }, callback)
            else if (Build.VERSION.SDK_INT >= 34) takeScreenshotOfWindow(windowId, { it.run() }, callback)
            else return Result.failure(IllegalStateException("WINDOW_CAPTURE_UNSUPPORTED"))
            if (!latch.await(timeoutMs.coerceAtLeast(500L), TimeUnit.MILLISECONDS)) {
                return Result.failure(IllegalStateException("SCREENSHOT_TIMEOUT"))
            }
        } catch (t: Throwable) {
            return Result.failure(t)
        }
        return outcome
    }

}
