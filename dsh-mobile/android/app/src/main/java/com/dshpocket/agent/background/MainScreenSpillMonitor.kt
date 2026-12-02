package com.dshpocket.agent.background

import android.accounts.AccountManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import com.dshpocket.agent.BackgroundAudioController
import com.dshpocket.agent.OutpostAccessibilityService
import com.dshpocket.agent.PhoneBridge
import com.dshpocket.agent.core.DisplayDialogGuard
import com.dshpocket.agent.core.MainScreenSpillPolicy
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * R17.2 lightweight spill loop. Checks only inside the short action window
 * after a secondary-display action (no heavy polling); binder queries run on
 * a single worker so the accessibility thread never blocks.
 *
 * PULL_BACK arrivals are moved back to the virtual display. System pickers,
 * security/install/permission dialogs, authenticators and password windows
 * are LEAVE_FOR_USER and are never touched. During a HANDED_OVER takeover
 * nothing is pulled back and the main-screen app is never treated as lost.
 */
object MainScreenSpillMonitor {
    private const val TAG = "DshSpillMonitor"
    private const val DEBOUNCE_MS = 250L
    private const val TAP_MEMORY_MS = 6_000L
    private const val MAX_TAPS = 12

    private val worker = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "dsh-spill-monitor").apply { isDaemon = true }
    }

    @Volatile
    private var lastCheckAt = 0L

    @Volatile
    private var lastDecision: JSONObject? = null

    /** Small ring of recent verdicts so slow pollers never miss a transition. */
    private val recentDecisions = ArrayDeque<JSONObject>()
    private val decisionLock = Any()

    @Volatile
    private var systemDialogOnBackground: JSONObject? = null

    private val audioCheckQueued = java.util.concurrent.atomic.AtomicBoolean(false)
    private val userTaps = ArrayDeque<MainScreenSpillPolicy.Tap>()
    private val tapLock = Any()

    @Volatile
    private var homePackageCache: String? = null

    fun onAccessibilityEvent(context: Context, event: AccessibilityEvent?) {
        if (event == null) return
        val app = context.applicationContext
        val eventDisplay = if (Build.VERSION.SDK_INT >= 33) event.displayId else -1
        when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_CLICKED,
            AccessibilityEvent.TYPE_VIEW_LONG_CLICKED,
            AccessibilityEvent.TYPE_TOUCH_INTERACTION_START,
            -> {
                // Only real main-screen user taps count; agent-injected taps
                // on the virtual display must never suppress a pull-back.
                if (eventDisplay == 0) {
                    val tap = MainScreenSpillPolicy.Tap(
                        SystemClock.elapsedRealtime(),
                        event.packageName?.toString(),
                    )
                    synchronized(tapLock) {
                        userTaps.addLast(tap)
                        while (userTaps.size > MAX_TAPS) userTaps.removeFirst()
                    }
                }
            }
        }
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            event.eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED
        ) return
        if (eventDisplay <= 0) onMainWindowChange(app)
        maybeDetectSystemDialogOnBackground(app, event)
        val window = PhoneBridge.spillWindow() ?: return
        val now = SystemClock.elapsedRealtime()
        if (now - lastCheckAt < DEBOUNCE_MS) return
        lastCheckAt = now
        worker.execute { check(app, window, now) }
    }

    fun onMainWindowChange(app: Context) {
        if (!BackgroundAudioController.trackingMutedApps || !audioCheckQueued.compareAndSet(false, true)) return
        worker.execute {
            audioCheckQueued.set(false)
            try { BackgroundAudioController.restoreVisible(app) }
            catch (error: Exception) { Log.w(TAG, "Audio ledger unavailable", error) }
        }
    }

    /** Recent spill verdicts and background-dialog detections, for UI/acceptance. */
    fun status(): JSONObject = JSONObject()
        .put("lastDecision", lastDecision ?: JSONObject.NULL)
        .put("recentDecisions", org.json.JSONArray().apply {
            synchronized(decisionLock) { recentDecisions.forEach { put(it) } }
        })
        .put("systemDialogOnBackground", systemDialogOnBackground ?: JSONObject.NULL)

    fun reset() {
        lastDecision = null
        systemDialogOnBackground = null
        synchronized(tapLock) { userTaps.clear() }
        synchronized(decisionLock) { recentDecisions.clear() }
    }

    private fun maybeDetectSystemDialogOnBackground(app: Context, event: AccessibilityEvent) {
        val displayId = PhoneBridge.runDisplayId()
        if (displayId <= 0) return
        val pkg = event.packageName?.toString() ?: return
        if (!DisplayDialogGuard.isSystemSecurityPackage(pkg)) return
        worker.execute {
            val controller = BackgroundDisplayController.get(app)
            if (PhoneBridge.runDisplayId() != displayId || PhoneBridge.takeoverHandedOver()) return@execute
            val top = controller.topTaskId(displayId)
            val topPkg = if (top > 0) controller.packageOfTask(top) else null
            if (DisplayDialogGuard.onVirtualDisplayWindow(topPkg, displayId) == DisplayDialogGuard.WindowVerdict.YIELD_TO_MAIN) {
                systemDialogOnBackground = JSONObject()
                    .put("package", topPkg)
                    .put("taskId", top)
                    .put("displayId", displayId)
                    .put("at", System.currentTimeMillis())
                Log.w(TAG, "system security dialog on background display: " + topPkg)
                PhoneBridge.notifyCapabilitiesChanged("system_dialog_on_background")
            }
        }
    }

    private fun check(app: Context, window: PhoneBridge.SpillWindow, nowElapsed: Long) {
        try {
            val controller = BackgroundDisplayController.get(app)
            val top = controller.topTaskId(0)
            if (top <= 0 || top == window.topBefore) return
            val pkg = controller.packageOfTask(top)
            val arrival = MainScreenSpillPolicy.Arrival(
                taskId = top,
                packageName = pkg,
                at = nowElapsed,
                nowDisplay = 0,
            )
            val kind = classify(app, pkg)
            val taps = synchronized(tapLock) {
                userTaps.filter { it.at >= window.sinceElapsed - TAP_MEMORY_MS }.toList()
            }
            val verdict = MainScreenSpillPolicy.decide(
                arrival,
                MainScreenSpillPolicy.ActionWindow(
                    since = window.sinceElapsed,
                    topBefore = window.topBefore,
                    handedOver = PhoneBridge.takeoverHandedOver(),
                    selfPackages = setOf(app.packageName, "com.dshpocket", "com.dshoutpost.p1.rurea"),
                    homePackages = homePackages(app),
                    userTaps = taps,
                ),
                kind,
            )
            val record = JSONObject()
                .put("verdict", verdict.name)
                .put("taskId", top)
                .put("package", pkg ?: JSONObject.NULL)
                .put("at", System.currentTimeMillis())
            when (verdict) {
                MainScreenSpillPolicy.Verdict.PULL_BACK -> {
                    if (controller.topTaskId(0) != top || controller.displayOfTask(top) != 0 ||
                        PhoneBridge.spillWindow() != window || synchronized(tapLock) { userTaps.any { it.at >= nowElapsed } }) return
                    val result = controller.moveTaskToDisplay(top, window.displayId)
                    record.put("moveResult", result)
                    record.put("displayAfter", controller.displayOfTask(top))
                    Log.i(TAG, "spill pull back task=" + top + " pkg=" + pkg + " -> " + result)
                }
                MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER ->
                    Log.i(TAG, "spill leave for user task=" + top + " pkg=" + pkg)
                MainScreenSpillPolicy.Verdict.IGNORE -> return
            }
            lastDecision = record
            synchronized(decisionLock) {
                recentDecisions.addLast(record)
                while (recentDecisions.size > 8) recentDecisions.removeFirst()
            }
        } catch (error: Throwable) {
            Log.w(TAG, "spill check failed", error)
        }
    }

    private fun classify(app: Context, pkg: String?): MainScreenSpillPolicy.WindowKind {
        if (pkg == null) return MainScreenSpillPolicy.WindowKind()
        val security = DisplayDialogGuard.isSystemSecurityPackage(pkg)
        val picker = MainScreenSpillPolicy.isSystemPickerPackage(pkg)
        val authenticator = runCatching {
            AccountManager.get(app).authenticatorTypes.any { it.packageName == pkg } &&
                app.packageManager.getLaunchIntentForPackage(pkg) == null
        }.getOrDefault(false)
        val password = if (security || picker || authenticator) {
            false
        } else {
            runCatching {
                OutpostAccessibilityService.instance?.snapshotSummary(0)?.sensitiveReason == "password field"
            }.getOrDefault(false)
        }
        return MainScreenSpillPolicy.WindowKind(
            systemSecurityDialog = security,
            systemPicker = picker,
            authenticator = authenticator,
            passwordField = password,
        )
    }

    private fun homePackages(app: Context): Set<String> {
        homePackageCache?.let { return setOf(it) }
        val resolved = runCatching {
            app.packageManager.resolveActivity(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME),
                android.content.pm.PackageManager.MATCH_DEFAULT_ONLY,
            )?.activityInfo?.packageName
        }.getOrNull()
        val defaults = setOf("com.android.launcher", "com.android.launcher3", "com.miui.home", "com.bbk.launcher2")
        return if (resolved != null) {
            homePackageCache = resolved
            defaults + resolved
        } else {
            defaults
        }
    }
}
