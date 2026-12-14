package com.dshpocket.agent

import android.app.AppOpsManager
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Display
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.AppShortcutPolicy
import com.dshpocket.agent.core.AppAccessPolicy
import com.dshpocket.agent.core.MainScreenSpillPolicy
import com.dshpocket.agent.core.ScreenGuard
import com.dshpocket.agent.core.PhoneGesture
import com.dshpocket.agent.core.TouchGesture
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArraySet

data class PhoneApp(
    val label: String,
    val packageName: String,
)

data class PhoneScreenshotResult(
    val jpegBytes: ByteArray? = null,
    val width: Int = 0,
    val height: Int = 0,
    val displayId: Int = Display.DEFAULT_DISPLAY,
    val error: String? = null,
    val displayWidth: Int = 0,
    val displayHeight: Int = 0,
)

/**
 * Thin synchronization layer between the pure tool code and the accessibility
 * service. All operations return a model-readable string; exceptions are turned
 * into explicit error strings so the agent loop cannot mistake a failure for a
 * successful phone action.
 */
object PhoneBridge {
    internal const val DEFAULT_APP_LIST_LIMIT = 100

    @Volatile
    private var activeDisplayId: Int = Display.DEFAULT_DISPLAY

    @Volatile
    private var backgroundLauncher: ((String) -> String)? = null

    @Volatile
    private var backgroundKeyHandler: ((String) -> String)? = null

    @Volatile
    private var backgroundTextHandler: ((String) -> String)? = null

    @Volatile
    private var backgroundGestureHandler: ((Int, TouchGesture) -> String)? = null

    @Volatile
    private var backgroundShareHandler: ((Int, String, String, String, String) -> String)? = null

    @Volatile
    private var backgroundTapHandler: ((Int, Int, Int) -> String)? = null

    @Volatile
    private var runActive = false

    @Volatile
    private var runBackground = false

    @Volatile private var selectedMain = false
    fun runSelectedMain() = runActive && selectedMain

    @Volatile
    private var lastShotDisplayId = -1

    @Volatile
    private var lastShotImageWidth = 0

    @Volatile
    private var lastShotImageHeight = 0

    @Volatile
    private var lastShotAtMs = 0L

    // ---- R17.1 takeover & R17.2 spill window state ----

    @Volatile
    private var takeoverHandedOver = false

    @Volatile
    private var lastBackgroundActionAt = 0L

    @Volatile
    private var mainTopBeforeAction = -1

    /** True while the target app is intentionally on the main display in the user's hands. */
    fun takeoverHandedOver(): Boolean = takeoverHandedOver

    fun setTakeoverHandedOver(active: Boolean) {
        takeoverHandedOver = active
        if (active) clearSpillWindow()
    }

    data class SpillWindow(val sinceElapsed: Long, val topBefore: Int, val displayId: Int)

    /**
     * R17.2: mark a secondary-display action and capture the main-screen top
     * task so a spill check can tell new arrivals from what was already there.
     */
    fun markBackgroundAction(context: Context) {
        if (!runUsesBackground()) return
        mainTopBeforeAction = BackgroundDisplayController.get(context).topTaskId(Display.DEFAULT_DISPLAY)
        lastBackgroundActionAt = SystemClock.elapsedRealtime()
    }

    /** The open action window for spill checks, or null outside it / during takeover. */
    fun spillWindow(nowElapsed: Long = SystemClock.elapsedRealtime()): SpillWindow? {
        if (!runUsesBackground() || takeoverHandedOver) return null
        val since = lastBackgroundActionAt
        if (since <= 0L || nowElapsed - since > MainScreenSpillPolicy.DEFAULT_WINDOW_MS) return null
        val id = activeDisplayId
        if (id <= Display.DEFAULT_DISPLAY) return null
        return SpillWindow(since, mainTopBeforeAction, id)
    }

    fun clearSpillWindow() {
        lastBackgroundActionAt = 0L
        mainTopBeforeAction = -1
    }

    private fun clearLastShot() {
        lastShotDisplayId = -1
        lastShotImageWidth = 0
        lastShotImageHeight = 0
        lastShotAtMs = 0L
    }

    /**
     * Bind one Agent Run to the display it is expected to use. A queued task
     * keeps the expectation captured when it was enqueued, so a display lost
     * between tasks pauses the Run instead of silently running on the main
     * screen.
     */
    @Synchronized fun beginRun(backgroundExpected: Boolean = hasBackgroundDisplay()) {
        selectedMain = false
        runActive = true
        runBackground = backgroundExpected
    }

    fun hasBackgroundDisplay(): Boolean = activeDisplayId != Display.DEFAULT_DISPLAY

    @Synchronized fun bindRunToBackground(): Boolean {
        if (!runActive || selectedMain) return false
        runBackground = true
        return true
    }

    @Synchronized fun endRun() {
        runActive = false
        runBackground = false
        takeoverHandedOver = false
        clearSpillWindow()
        ScreenGuard.reset()
        PhoneTreeReceipts.reset()
        lastPublished = null
        clearLastShot()
    }

    fun runUsesBackground(): Boolean = runActive && runBackground

    /** R17 degrade: continue this run on the main display after pausing the secondary. */
    @Synchronized fun switchRunToMain() {
        selectedMain = true
        runBackground = false
        clearSpillWindow()
    }

    fun runDisplayId(): Int = if (runUsesBackground()) backgroundTarget(activeDisplayId) else Display.DEFAULT_DISPLAY

    fun runBackgroundLost(): Boolean = runUsesBackground() && activeDisplayId == Display.DEFAULT_DISPLAY

    fun shareDisplayId(): Int = if (runSelectedMain()) Display.DEFAULT_DISPLAY else activeDisplayId.let { id -> if (runUsesBackground()) backgroundTarget(id) else id }

    private fun backgroundTarget(id: Int) = if (id > Display.DEFAULT_DISPLAY) id else -1

    /**
     * Virtual display key injection supports back/home/recents via Shizuku
     * `input -d <displayId> keyevent`, keeping actions scoped to the target
     * display. Any key outside the supported set is refused before approval.
     */
    fun isUnsupportedBackgroundKey(key: String?, displayId: Int): Boolean {
        val normalized = key?.lowercase() ?: return false
        // P6-next candidate 2: back/home/recents are all display-targeted now;
        // only keys outside the supported set remain unsupported on secondary.
        return displayId > 0 && displayId != Display.DEFAULT_DISPLAY &&
            normalized !in setOf("back", "home", "recents")
    }

    fun isCancelled(): Boolean =
        OutpostAccessibilityService.instance?.cancelRequested == true

    private fun cancelledSnapshot(): PhoneSnapshot = PhoneSnapshot(
        screenId = 0,
        packageName = null,
        elements = emptyList(),
        sensitive = false,
        sensitiveReason = null,
        locked = false,
        truncated = false,
        error = "CANCELLED",
        displayId = currentDisplayId(),
    )

    fun currentDisplayId(): Int =
        if (runActive) {
            if (runBackground) {
                // Fail closed if the display vanished between the tool's
                // snapshot guard and its action. -1 cannot resolve to a window
                // or key target, so tap/type/scroll/key never fall back to the
                // main display mid-run.
                backgroundTarget(activeDisplayId)
            } else {
                Display.DEFAULT_DISPLAY
            }
        } else {
            activeDisplayId
        }

    fun isBackground(): Boolean =
        runUsesBackground() || currentDisplayId() != Display.DEFAULT_DISPLAY

    fun setBackgroundDisplay(
        displayId: Int,
        launcher: (String) -> String,
        keyHandler: (String) -> String,
        textHandler: (String) -> String,
        gestureHandler: (Int, TouchGesture) -> String,
        shareHandler: ((Int, String, String, String, String) -> String)? = null,
        tapHandler: ((Int, Int, Int) -> String)? = null,
    ) {
        activeDisplayId = displayId
        backgroundLauncher = launcher
        backgroundKeyHandler = keyHandler
        backgroundTextHandler = textHandler
        backgroundGestureHandler = gestureHandler
        backgroundShareHandler = shareHandler
        backgroundTapHandler = tapHandler
    }

    fun clearBackgroundDisplay() {
        activeDisplayId = Display.DEFAULT_DISPLAY
        backgroundLauncher = null
        backgroundKeyHandler = null
        backgroundTextHandler = null
        backgroundGestureHandler = null
        backgroundShareHandler = null
        backgroundTapHandler = null
        clearLastShot()
    }

    internal fun backgroundShare(
        displayId: Int,
        targetPackage: String,
        action: String,
        uri: String,
        mime: String,
    ): String {
        val service = OutpostAccessibilityService.instance ?: return "ACCESSIBILITY_NOT_CONNECTED"
        if (targetPackage in AgentSettingsStore(service).blockedPackages()) return AppAccessPolicy.blockedMessage(targetPackage)
        if (isCancelled()) return "CANCELLED"
        if (displayId <= Display.DEFAULT_DISPLAY || displayId != activeDisplayId) return "BACKGROUND_DISPLAY_LOST"
        return backgroundShareHandler?.invoke(displayId, targetPackage, action, uri, mime)
            ?: "SHARE_BACKGROUND_DISPLAY_UNAVAILABLE"
    }

    fun backgroundKey(key: String): String =
        backgroundKeyHandler?.invoke(key) ?: "BACKGROUND_KEY_UNAVAILABLE"

    /**
     * R16.3 third tap layer: the built-in shell host injects a light tap at
     * already-verified coordinates on the virtual display. Never available on
     * the main display, and never callable for an unverified target.
     */
    internal fun backgroundTap(displayId: Int, x: Int, y: Int): String {
        if (isCancelled()) return "CANCELLED"
        if (displayId <= Display.DEFAULT_DISPLAY || displayId != activeDisplayId) return "BACKGROUND_DISPLAY_LOST"
        return backgroundTapHandler?.invoke(displayId, x, y) ?: "BACKGROUND_TAP_UNAVAILABLE"
    }

    fun backgroundText(text: String): String =
        backgroundTextHandler?.invoke(text) ?: "BACKGROUND_TEXT_UNAVAILABLE"

    internal fun gesture(displayId: Int, touch: TouchGesture): String {
        if (isCancelled()) return "CANCELLED"
        if (!PhoneGesture.displayIsCurrent(displayId, currentDisplayId(), isBackground())) return "BACKGROUND_DISPLAY_LOST"
        return if (displayId > 0) backgroundGestureHandler?.invoke(displayId, touch) ?: "BACKGROUND_DISPLAY_LOST"
        else OutpostAccessibilityService.instance?.dispatchTouchGesture(touch) ?: "ACCESSIBILITY_NOT_CONNECTED"
    }

    private val SENSITIVE_PACKAGES = setOf(
        "com.android.settings",
        "com.vivo.appfilter",
        "com.google.android.settings",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.android.vending",
    )

    fun isSensitivePackage(packageName: String?): Boolean =
        packageName != null && SENSITIVE_PACKAGES.any {
            packageName == it || packageName.startsWith("$it.")
        }

    private val capabilityListeners = CopyOnWriteArraySet<(String) -> Unit>()

    fun addCapabilityListener(listener: (String) -> Unit) {
        capabilityListeners.add(listener)
    }

    fun removeCapabilityListener(listener: (String) -> Unit) {
        capabilityListeners.remove(listener)
    }

    fun notifyCapabilitiesChanged(reason: String) {
        for (listener in capabilityListeners) {
            runCatching { listener(reason) }
        }
    }

    fun isConnected(): Boolean = OutpostAccessibilityService.instance != null


    fun awaitConnected(timeoutMs: Long): Boolean {
        if (isConnected()) return true
        val deadline = SystemClock.elapsedRealtime() + timeoutMs
        while (SystemClock.elapsedRealtime() < deadline) {
            Thread.sleep(50)
            if (isConnected()) return true
        }
        return isConnected()
    }

    fun isEnabled(context: Context): Boolean = OutpostAccessibilityService.isEnabled(context)

    /**
     * Some emulator/ROM combinations report Settings.canDrawOverlays=false
     * even though the appop is explicitly allowed. Use the app-op as the
     * fallback so the overlay controller and the settings UI agree.
     */
    @Suppress("DEPRECATION")
    fun canDrawOverlays(context: Context): Boolean {
        if (Settings.canDrawOverlays(context)) return true
        return try {
            val appOps = context.getSystemService(AppOpsManager::class.java) ?: return false
            val mode = if (Build.VERSION.SDK_INT >= 29) {
                appOps.unsafeCheckOpNoThrow(
                    AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW,
                    Process.myUid(),
                    context.packageName,
                )
            } else {
                appOps.checkOpNoThrow(
                    AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW,
                    Process.myUid(),
                    context.packageName,
                )
            }
            mode == AppOpsManager.MODE_ALLOWED
        } catch (_: Exception) {
            false
        }
    }

    fun snapshot(): PhoneSnapshot {
        val displayId = currentDisplayId()
        Log.i("DshPhoneBridge", "snapshot display=$displayId background=${isBackground()} connected=${isConnected()}")
        if (runActive && runBackground && activeDisplayId == Display.DEFAULT_DISPLAY) {
            return PhoneSnapshot(
                screenId = 0,
                packageName = null,
                elements = emptyList(),
                sensitive = false,
                sensitiveReason = null,
                locked = false,
                truncated = false,
                error = "BACKGROUND_DISPLAY_LOST",
            )
        }
        val service = OutpostAccessibilityService.instance
            ?: return PhoneSnapshot(
                screenId = 0,
                packageName = null,
                elements = emptyList(),
                sensitive = false,
                sensitiveReason = null,
                locked = false,
                truncated = false,
                error = "ACCESSIBILITY_NOT_CONNECTED",
            )
        return try {
            service.snapshot(displayId)
        } catch (error: Exception) {
            PhoneSnapshot(
                screenId = 0,
                packageName = null,
                elements = emptyList(),
                sensitive = false,
                sensitiveReason = null,
                locked = false,
                truncated = false,
                error = "ACCESSIBILITY_ERROR: ${error.message}",
            )
        }
    }

    private fun sleepCancellable(delayMs: Long): Boolean {
        var remaining = delayMs
        while (remaining > 0L) {
            if (isCancelled()) return false
            val slice = remaining.coerceAtMost(50L)
            try {
                Thread.sleep(slice)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return false
            }
            remaining -= slice
        }
        return !isCancelled()
    }

    /**
     * phone_open must not return the previous screen just because the launch
     * command succeeded. Wait briefly for the requested package to become the
     * active window; callers can turn a timeout into a model-visible error.
     */
    fun waitForPackage(
        packageName: String,
        attempts: Int = 20,
        delayMs: Long = 250,
        previousFingerprint: String? = null,
        ownPackage: String? = null,
        previousBlocked: String? = null,
    ): PhoneSnapshot {
        if (isCancelled()) return cancelledSnapshot()
        var last = snapshot()
        repeat(attempts.coerceAtLeast(0)) {
            if (isCancelled()) return cancelledSnapshot()
            // During launch Android can still publish the previous blocked window for a few frames.
            val leavingBlocked = last.sensitiveReason == "APP_BLOCKED" && AppAccessPolicy.awaitingDeparture(previousBlocked, last.packageName, packageName)
            if (last.locked || (!leavingBlocked && last.sensitive && (last.packageName != ownPackage || last.elements.any { it.isPassword })) ||
                last.packageName?.let(AppCatalog::isPaymentRestricted) == true
            ) return last
            if (last.error == null && last.packageName == packageName &&
                (previousFingerprint == null || OutpostAccessibilityService.fingerprintOf(last) != previousFingerprint)
            ) return last
            if (!sleepCancellable(delayMs)) return cancelledSnapshot()
            last = snapshot()
        }
        return last
    }

    /**
     * Windows go through a short no-active-window state after app transitions.
     * Retry a few times rather than turning that transition into a model-visible
     * failure or (worse) a wrong package.
     */
    fun stableSnapshot(attempts: Int = 6, delayMs: Long = 350): PhoneSnapshot {
        if (isCancelled()) return cancelledSnapshot()
        var last = snapshot()
        repeat((attempts - 1).coerceAtLeast(0)) {
            if (isCancelled()) return cancelledSnapshot()
            if (last.locked || (last.error == null && last.packageName != null)) return last
            if (!sleepCancellable(delayMs)) return cancelledSnapshot()
            last = snapshot()
        }
        return last
    }

    @Volatile
    private var lastPublished: PhoneSnapshot? = null

    /** The last snapshot whose element IDs were shown to the model (R16 relocation). */
    fun publishedSnapshot(): PhoneSnapshot? = lastPublished

    /** Bind later actions to the snapshot whose element IDs were shown to the model. */
    fun publishScreen(snapshot: PhoneSnapshot, markedIds: Set<String>? = null) {
        lastPublished = snapshot
        ScreenGuard.publish(OutpostAccessibilityService.fingerprintOf(snapshot), markedIds)
    }

    fun screenJson(snapshot: PhoneSnapshot): String {
        if (ActionSafetyPolicy.isPaymentPackage(snapshot.packageName)) {
            return JSONObject().put("error", "PAYMENT_HARD_DENIED").toString()
        }
        publishScreen(snapshot)
        val root = JSONObject()
            .put("screenId", snapshot.screenId)
            .put("windowId", snapshot.windowId)
            .put("displayId", snapshot.displayId)
            .put("package", snapshot.packageName ?: JSONObject.NULL)
            .put("sensitive", snapshot.sensitive)
            .put("reason", snapshot.sensitiveReason ?: JSONObject.NULL)
            .put("locked", snapshot.locked)
            .put("truncated", snapshot.truncated)
            .put("error", snapshot.error ?: JSONObject.NULL)
        if (!snapshot.sensitive && snapshot.error == null) {
            val elements = JSONArray()
            for (element in snapshot.elements) {
                elements.put(
                    JSONObject()
                        .put("id", element.id)
                        .put("path", element.path.ifEmpty { "w" + snapshot.windowId + "/" + element.id })
                        .put("masked", element.masked)
                        .put("text", element.text)
                        .put("description", element.description)
                        .put("hintText", element.hintText)
                        .put("resourceId", element.resourceId)
                        .put("class", element.className)
                        .put("clickable", element.clickable)
                        .put("editable", element.editable)
                        .put("scrollable", element.scrollable)
                        .put("enabled", element.enabled)
                        .put("password", element.isPassword)
                        .put(
                            "bounds",
                            JSONArray(
                                listOf(
                                    element.bounds.left,
                                    element.bounds.top,
                                    element.bounds.right,
                                    element.bounds.bottom,
                                ),
                            ),
                        ),
                )
            }
            root.put("elements", elements)
        }
        return root.toString()
    }

    fun launchableApps(context: Context, limit: Int = DEFAULT_APP_LIST_LIMIT): List<PhoneApp> {
        val manager = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = try {
            manager.queryIntentActivities(intent, PackageManager.MATCH_ALL)
        } catch (_: Exception) {
            emptyList()
        }
        return resolved.asSequence()
            .mapNotNull { info ->
                val pkg = info.activityInfo?.packageName ?: return@mapNotNull null
                if (pkg == context.packageName) return@mapNotNull null
                val label = try {
                    info.loadLabel(manager).toString()
                } catch (_: Exception) {
                    pkg
                }
                PhoneApp(label.take(80), pkg)
            }
            .distinctBy { it.packageName }
            .sortedBy { it.label.lowercase() }
            .take(limit)
            .toList()
    }

    fun openApp(context: Context, packageName: String): String {
        if (packageName in AgentSettingsStore(context).blockedPackages()) return AppAccessPolicy.blockedMessage(packageName)
        if (packageName.isBlank()) return "INVALID_PACKAGE"
        if (packageName == context.packageName) return "OWN_APP_NOT_ALLOWED"
        if (isBackground()) {
            return backgroundLauncher?.invoke(packageName)
                ?: "BACKGROUND_DISPLAY_UNAVAILABLE"
        }
        val intent = try {
            context.packageManager.getLaunchIntentForPackage(packageName)
        } catch (_: Exception) {
            null
        } ?: return "APP_NOT_LAUNCHABLE"
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(intent)
            "OK"
        } catch (error: Exception) {
            "OPEN_FAILED: ${error.message}"
        }
    }

    internal data class InstalledTarget(val app: AppCatalog.InstalledApp, val thirdParty: Boolean)

    /** Exclude UI infrastructure, including the installed launcher, without excluding preloaded apps. */
    internal fun collectionInfrastructurePackages(context: Context): Set<String> = buildSet {
        add(context.packageName)
        addAll(listOf(
            "android", "com.android.systemui", "com.android.settings", "com.android.permissioncontroller",
            "com.google.android.permissioncontroller", "com.android.packageinstaller", "com.google.android.packageinstaller",
        ))
        val manager = context.packageManager
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        for (intent in listOf(home, Intent(Settings.ACTION_SETTINGS), Intent("android.intent.action.MANAGE_PERMISSIONS"))) {
            runCatching { manager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY) }
                .getOrNull()?.activityInfo?.packageName?.let(::add)
        }
        Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
            ?.substringBefore('/')?.let(::add)
    }

    @Suppress("DEPRECATION")
    internal fun installedTarget(context: Context, packageName: String): InstalledTarget? = runCatching {
        val manager = context.packageManager
        val info = manager.getPackageInfo(packageName, 0)
        val application = requireNotNull(info.applicationInfo)
        if (!application.enabled || packageName == context.packageName) return@runCatching null
        // Learning must not use arbitrary app labels as navigation prose.
        val label = AppCatalog.builtinEntries[packageName]?.label ?: packageName
        InstalledTarget(AppCatalog.InstalledApp(packageName, label, info.versionName),
            thirdParty = application.flags and ApplicationInfo.FLAG_SYSTEM == 0,
        )
    }.getOrNull()

    fun isDeviceLocked(context: Context): Boolean =
        context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false

    @Suppress("DEPRECATION")
    fun openShortcut(context: Context, shortcut: AppShortcutPolicy.Validated, displayId: Int): String {
        val packageName = shortcut.packageName
        val validatedUri = shortcut.uri
        if (AppCatalog.isPaymentRestricted(packageName)) return "PAYMENT_HARD_DENIED"
        if (packageName in AgentSettingsStore(context).blockedPackages()) return AppAccessPolicy.blockedMessage(packageName)
        if (isSensitivePackage(packageName) || packageName == context.packageName) return "SHORTCUT_SENSITIVE_PACKAGE"
        if (!AppShortcutPolicy.isShellSafe(packageName, validatedUri)) return "SHORTCUT_REJECTED"
        if (isCancelled()) return "CANCELLED"
        if (isDeviceLocked(context)) return "SCREEN_LOCKED"
        if (displayId < 0 || currentDisplayId() != displayId) return "BACKGROUND_DISPLAY_LOST"
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(validatedUri))
            .setPackage(packageName)
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = runCatching {
            context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo
        }.getOrNull()
        if (activity?.packageName != packageName || !activity.exported || !activity.enabled) return "SHORTCUT_UNRESOLVED"
        if (isCancelled()) return "CANCELLED"
        if (isDeviceLocked(context)) return "SCREEN_LOCKED"
        if (currentDisplayId() != displayId) return "BACKGROUND_DISPLAY_LOST"
        if (displayId > Display.DEFAULT_DISPLAY) {
            return BackgroundDisplayController.get(context).openShortcut(packageName, validatedUri, displayId)
        }
        return try {
            context.startActivity(intent)
            "OK"
        } catch (_: Exception) {
            "SHORTCUT_UNRESOLVED"
        }
    }

    fun resolveDisplayDimensions(context: Context, displayId: Int): Pair<Int, Int>? {
        if (displayId > 0 && displayId != Display.DEFAULT_DISPLAY) {
            BackgroundDisplayController.get(context).currentDisplaySize(displayId)?.let { return it }
        }
        return OutpostAccessibilityService.instance?.resolveDisplaySize(displayId)
    }

    fun recentScreenshotDimensions(displayId: Int, nowMs: Long = System.currentTimeMillis()): Pair<Int, Int>? {
        if (lastShotDisplayId != displayId) return null
        if (lastShotImageWidth <= 0 || lastShotImageHeight <= 0) return null
        if ((nowMs - lastShotAtMs) !in 0L..300_000L) return null
        return lastShotImageWidth to lastShotImageHeight
    }

    internal fun rememberShot(displayId: Int, size: Pair<Int, Int>) {
        lastShotDisplayId = displayId
        lastShotImageWidth = size.first
        lastShotImageHeight = size.second
        lastShotAtMs = System.currentTimeMillis()
    }

    fun captureScreenshot(context: Context, recordCoordinates: Boolean = true): PhoneScreenshotResult {
        if (runActive && runBackground && activeDisplayId == Display.DEFAULT_DISPLAY) {
            return PhoneScreenshotResult(error = "BACKGROUND_DISPLAY_LOST")
        }
        val displayId = currentDisplayId()
        if (displayId < 0) {
            return PhoneScreenshotResult(error = "BACKGROUND_DISPLAY_LOST")
        }
        val service = OutpostAccessibilityService.instance
            ?: return PhoneScreenshotResult(displayId = displayId, error = "ACCESSIBILITY_NOT_CONNECTED")
        if (displayId > 0 && displayId != Display.DEFAULT_DISPLAY) {
            val controllerShot = BackgroundDisplayController.get(context).captureScreenshotJpeg(displayId)
            if (controllerShot != null) {
                val imgDims = controllerShot.second
                val dispDims = resolveDisplayDimensions(context, displayId) ?: imgDims
                if (recordCoordinates) rememberShot(displayId, imgDims)
                return PhoneScreenshotResult(
                    jpegBytes = controllerShot.first,
                    width = imgDims.first,
                    height = imgDims.second,
                    displayId = displayId,
                    displayWidth = dispDims.first,
                    displayHeight = dispDims.second,
                )
            }
        }
        val a11yShot = service.captureDisplayJpeg(displayId)
        return a11yShot.fold(
            onSuccess = { (bytes, dims) ->
                val dispDims = resolveDisplayDimensions(context, displayId) ?: dims
                if (recordCoordinates) rememberShot(displayId, dims)
                PhoneScreenshotResult(
                    jpegBytes = bytes,
                    width = dims.first,
                    height = dims.second,
                    displayId = displayId,
                    displayWidth = dispDims.first,
                    displayHeight = dispDims.second,
                )
            },
            onFailure = { error ->
                PhoneScreenshotResult(
                    displayId = displayId,
                    error = error.message ?: "SCREENSHOT_FAILED",
                )
            },
        )
    }
}
