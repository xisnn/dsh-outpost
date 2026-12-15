package com.dshpocket.agent

import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.dshpocket.agent.core.*
import java.util.concurrent.ConcurrentHashMap

internal class QuickPassAccessibility(private val service: OutpostAccessibilityService) {
    private val store = AndroidQuickPass.store(service)
    private val access = AgentSettingsStore(service)
    private val engine = QuickPassEngine()
    private val thread = HandlerThread("QuickPass").apply { start() }
    private val handler = Handler(thread.looper)
    private val queued = mutableMapOf<Int, Window>()
    private val foreground = ConcurrentHashMap<Int, Foreground>()
    private val watches = mutableMapOf<Int, Pair<Window, Long?>>()
    private val pending = mutableMapOf<Int, Attempt>()
    private data class Departure(val pkg: String, val epoch: Long, val id: String, val window: Int, val generation: Long, val since: Long,
        val config: QuickPassConfig, val task: AndroidQuickPass.Task?)
    private val departures = ConcurrentHashMap<Int, Departure>()
    private val legacyChecks = mutableMapOf<Int, Window>()
    @Volatile private var closed = false

    private data class Foreground(val pkg: String, val epoch: Long)
    private data class Window(val pkg: String, val id: Int, val task: AndroidQuickPass.Task?)
    private data class Attempt(val window: Window, val display: Int, val config: QuickPassConfig, val epoch: Long?,
        val generation: Long, val target: QuickPassNode, val match: QuickPassEngine.Match, val appName: String,
        var acted: Boolean, var gestures: Int = 0, var exhausted: Boolean = false, var reviewQueued: Boolean = false, var extraChecks: Int = 2)

    @Synchronized fun onWindowEvent(event: AccessibilityEvent?) {
        if (closed || event == null) return
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED || event.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
            val source = event.source ?: return
            try {
                val pkg = event.packageName?.toString() ?: return
                val candidate = departures.entries.firstOrNull { (_, d) -> d.pkg == pkg && d.window == event.windowId } ?: return
                val display = candidate.key
                val d = candidate.value
                if (source.packageName?.toString() != pkg || source.windowId != d.window || source.viewIdResourceName == d.id ||
                    !SplashSkipPolicy.confirmsDeparture(d.epoch == epoch(display), event.eventTime - d.since)) return
                handler.post {
                    if (!departures.remove(display, d) || epoch(display) != d.epoch || !store.config().enabled) return@post
                    val w = Window(pkg, d.window, d.task)
                    if (store.config() !== d.config || !allowed(w, d.config, display)) return@post
                    val live = findRoot(d.window, display)?.second ?: return@post
                    try {
                        val revision = service.captureRevision
                        guarded(w, d.config, display, revision) {
                            if (live.packageName?.toString() != pkg || epoch(display) != d.epoch) return@guarded false
                            store.splashMemory.confirm(pkg, d.id, pkg, true, d.generation)
                            true
                        }
                    } finally { live.recycle() }
                }
            } finally { source.recycle() }
            return
        }
        if ((event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
                event.eventType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)) return
        val pkg = event.packageName?.toString() ?: return
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            val display = if (Build.VERSION.SDK_INT >= 33) event.displayId else Display.DEFAULT_DISPLAY
            if (isApplicationWindow(display, event.windowId)) noteForeground(display, pkg)
        }
        val window = Window(pkg, event.windowId, AndroidQuickPass.task)
        val config = store.config()
        if (!config.enabled || window.id < 0 || !allowed(window, config) || (queued.size >= 8 && window.id !in queued)) return
        if (queued.put(window.id, window) != null) return
        handler.postDelayed({
            // Take the newest event. Events during a provider query can schedule their own trailing scan.
            val latest = synchronized(this) { queued.remove(window.id) }
            if (latest != null) scan(latest)
        }, 50)
    }

    fun clear() {
        closed = true
        handler.removeCallbacksAndMessages(null)
        thread.quitSafely()
    }

    private fun allowed(w: Window, c: QuickPassConfig, display: Int? = null): Boolean = !closed &&
        SplashSkipPolicy.allowsWindow(c, w.pkg, w.task?.displayId, display, AndroidQuickPass.task === w.task, w.task?.packageName,
            w.pkg == service.packageName || PhoneBridge.isSensitivePackage(w.pkg), w.pkg in access.blockedPackages(), PhoneBridge.isDeviceLocked(service))

    @Synchronized private fun noteForeground(display: Int, pkg: String): Long {
        val key = if (Build.VERSION.SDK_INT >= 33) display else Display.DEFAULT_DISPLAY
        val previous = foreground[key]
        if (previous?.pkg == pkg) return previous.epoch
        val visit = Foreground(pkg, (previous?.epoch ?: 0) + 1)
        departures.remove(key)
        foreground[key] = visit
        return visit.epoch
    }

    private fun epoch(display: Int) = foreground[if (Build.VERSION.SDK_INT >= 33) display else Display.DEFAULT_DISPLAY]?.epoch

    private fun watch(w: Window, display: Int) {
        val visit = w to epoch(display)
        if (watches[display] == visit) return
        watches[display] = visit
        val until = SystemClock.uptimeMillis() + 8_500
        val poll = object : Runnable {
            override fun run() {
                if (closed || watches[display] !== visit || epoch(display) != visit.second || SystemClock.uptimeMillis() > until || !allowed(w, store.config(), display)) return
                scan(w, poll = true)
                handler.postDelayed(this, 440)
            }
        }
        handler.postDelayed(poll, 440)
    }

    private fun probe(root: AccessibilityNodeInfo, w: Window, c: QuickPassConfig, remembered: List<String>, poll: Boolean, held: Attempt?): Boolean {
        fun found(result: List<AccessibilityNodeInfo>): Boolean = try {
            result.any { it.isVisibleToUser && it.packageName?.toString() == w.pkg && it.windowId == w.id &&
                (held == null || !sameTarget(held.target, snapshot(it, null))) }
        } finally { result.forEach { it.recycle() } }
        fun id(value: String) = found(root.findAccessibilityNodeInfosByViewId(value))
        fun text(value: String) = found(root.findAccessibilityNodeInfosByText(value))
        if ("generic_skip" !in c.disabledTemplates && (SplashSkipPolicy.queryIds(w.pkg, remembered).any(::id) || SplashSkipPolicy.texts.any(::text))) return true
        if (poll) return false
        if ("generic_update_later" !in c.disabledTemplates && QuickPassEngine.updateLabels.any(::text)) return true
        if ("generic_youth_notice" !in c.disabledTemplates && QuickPassEngine.youthLabels.any(::text)) return true
        return c.customRules.any { it.enabled && (it.packageName == null || it.packageName == w.pkg) &&
            (it.text?.let(::text) == true || it.resourceId?.let(::id) == true) }
    }

    // Some providers expose labels/IDs on nodes without implementing indexed queries.
    // Coalesce misses from real events; idle startup polls never schedule a tree walk.
    private fun checkUnindexedRules(w: Window, display: Int) {
        if (legacyChecks[display] == w) return
        legacyChecks[display] = w
        handler.postDelayed({
            if (legacyChecks[display] === w) {
                legacyChecks.remove(display)
                scan(w, unindexed = true)
            }
        }, 650)
    }

    private fun scan(w: Window, poll: Boolean = false, verify: Attempt? = null, unindexed: Boolean = false) {
        val c = store.config()
        if (!allowed(w, c)) return
        var root: AccessibilityNodeInfo? = null
        val nodes = ArrayList<AccessibilityNodeInfo>()
        try {
            val (display, active) = findRoot(if (verify == null) w.id else null,
                verify?.display ?: w.task?.displayId?.takeIf { c.scope == QuickPassScope.TASK_ONLY }) ?: return
            root = active
            if (active.packageName?.toString() != w.pkg) {
                if (verify != null) pending.remove(display)
                return
            }
            if (!allowed(w, c, display)) return
            val prior = pending[display]
            if (prior != null && (prior.window.pkg != w.pkg || prior.epoch != epoch(display) || prior.config !== c ||
                    prior.window.task !== w.task || prior.generation != store.splashMemory.generation)) pending.remove(display)
            if (verify != null && pending[display] !== verify) return
            if (!poll && verify == null) watch(w, display)
            val attempt = pending[display]
            if (verify == null && attempt != null && !attempt.exhausted) return
            val generation = store.splashMemory.generation
            val remembered = store.splashMemory.ids(w.pkg)
            val held = attempt?.takeIf { it.exhausted }
            if (!unindexed && verify == null && !probe(active, w, c, remembered, poll, held)) {
                if (!poll) checkUnindexedRules(w, display)
                return
            }
            legacyChecks.remove(display)
            val revision = service.captureRevision
            val snapshots = ArrayList<QuickPassNode>()
            if (!collect(active, w.pkg, active.windowId, null, nodes, snapshots)) return
            if (held != null && snapshots.none { sameTarget(held.target, it) }) pending.remove(display)
            val values = if (held == null) snapshots else snapshots.map { if (sameTarget(held.target, it)) it.copy(enabled = false) else it }
            val screen = QuickPassScreen(w.pkg, display, values, rememberedIds = remembered)
            if (verify != null) {
                review(verify, active, screen, nodes, revision)
                return
            }
            val match = engine.match(c, screen, w.task?.displayId, SystemClock.uptimeMillis()) ?: return
            if (w.pkg in PhoneBridge.collectionInfrastructurePackages(service)) return
            val appName = readAppName(w.pkg) ?: return
            if (QuickPassStore.isFinancialAppLabel(appName)) return
            val target = snapshots[match.targetIndex]
            var initialEpoch: Long? = null
            var submitted = false
            val permitted = guarded(w, c, display, revision) {
                if (generation != store.splashMemory.generation) return@guarded false
                val click = nodes[match.clickIndex]
                if (!stillMatches(nodes[match.targetIndex], target, w.pkg, w.id) ||
                    !stillMatches(click, snapshots[match.clickIndex], w.pkg, w.id)) return@guarded false
                // The active root can arrive before the first state-change notification on cold launch.
                initialEpoch = noteForeground(display, w.pkg)
                submitted = snapshots[match.clickIndex].clickable && click.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                true
            }
            if (!permitted) return
            if (match.source == null) {
                if (submitted) record(screen, match, appName)
            } else {
                val next = Attempt(w, display, c, initialEpoch, generation, target, match, appName, submitted)
                pending[display] = next
                Log.d("RureaQuickPass", "splash query=" + match.source + " action=" + submitted)
                scheduleReview(next)
            }
        } catch (_: RuntimeException) {
            // A provider can invalidate its window at any point. Discard incomplete observations.
        } finally {
            nodes.drop(1).forEach { it.recycle() }
            root?.recycle()
        }
    }

    private fun sameTarget(before: QuickPassNode, after: QuickPassNode): Boolean = if (before.resourceId.isNotEmpty())
        before.resourceId == after.resourceId else before.bounds == after.bounds && listOf(after.text, after.description).any(SplashSkipPolicy::skipLabel)


    private fun scheduleReview(attempt: Attempt) {
        attempt.reviewQueued = true
        handler.postDelayed({
            attempt.reviewQueued = false
            if (pending[attempt.display] === attempt) {
                scan(attempt.window, verify = attempt)
                if (pending[attempt.display] === attempt && !attempt.reviewQueued && !attempt.exhausted) {
                    if (attempt.extraChecks-- > 0 && epoch(attempt.display) == attempt.epoch) scheduleReview(attempt)
                    else attempt.exhausted = true
                }
            }
        }, 140)
    }

    private fun guarded(w: Window, c: QuickPassConfig, display: Int, revision: Long, action: () -> Boolean) = synchronized(store) {
        store.config() === c && allowed(w, c, display) && AndroidQuickPass.clickIfCurrent(w.task, c.scope == QuickPassScope.TASK_ONLY) {
            access.ifAppAccessible(w.pkg) { !closed && !PhoneBridge.isDeviceLocked(service) && service.captureRevision == revision && action() }
        }
    }

    private fun record(screen: QuickPassScreen, match: QuickPassEngine.Match, appName: String) {
        engine.recordClick(screen, match, SystemClock.uptimeMillis())
        val time = System.currentTimeMillis()
        store.record(AndroidQuickPass.day(time), QuickPassTrigger(time, screen.packageName, appName, match.rule.id, match.rule.name, match.text))
        AndroidQuickPass.changed()
    }

    private fun review(a: Attempt, root: AccessibilityNodeInfo, screen: QuickPassScreen, nodes: List<AccessibilityNodeInfo>, revision: Long) {
        val id = a.target.resourceId
        val frame = screen.nodes.first().bounds ?: return
        val present = screen.nodes.any { if (id.isNotEmpty()) it.resourceId == id else
            it.bounds == a.target.bounds && SplashSkipPolicy.source(screen.packageName, it, emptyList(), frame) != null }
        val match = if (present && !a.exhausted) engine.match(a.config, screen, a.window.task?.displayId, SystemClock.uptimeMillis()) else null
        val target = match?.let { screen.nodes[it.targetIndex] }
        val bounds = target?.bounds
        val same = root.windowId == a.window.id && match?.source != null && target?.resourceId == id && bounds == a.target.bounds
        when (SplashSkipPolicy.followUp(a.epoch == epoch(a.display), present, same, bounds?.badgeIn(frame) == true, a.gestures)) {
            SplashSkipPolicy.FollowUp.FINISH -> {
                if (!a.acted || a.exhausted || screen.nodes.any(QuickPassEngine::sensitiveNode)) {
                    pending.remove(a.display)
                    return
                }
                val verified = guarded(a.window, a.config, a.display, revision) {
                    if (epoch(a.display) != a.epoch) return@guarded false
                    a.epoch?.let { departures[a.display] = Departure(a.window.pkg, it, id, root.windowId, a.generation, SystemClock.uptimeMillis(), a.config, a.window.task) }
                    record(screen, a.match, a.appName)
                    true
                }
                if (verified) {
                    pending.remove(a.display)
                    Log.d("RureaQuickPass", "splash departure verified in app")
                }
            }
            SplashSkipPolicy.FollowUp.GESTURE -> {
                if (match == null || target == null || bounds == null || !SplashSkipPolicy.clearGesturePoint(screen, match.targetIndex, bounds) ||
                    !pointInTopWindow(a.display, a.window.id, bounds)) return
                guarded(a.window, a.config, a.display, revision) {
                    if (epoch(a.display) != a.epoch || a.generation != store.splashMemory.generation ||
                        !stillMatches(nodes[match.targetIndex], target, a.window.pkg, a.window.id)) return@guarded false
                    a.gestures++
                    val builder = GestureDescription.Builder()
                    if (Build.VERSION.SDK_INT >= 30) builder.setDisplayId(a.display) else if (a.display != Display.DEFAULT_DISPLAY) return@guarded false
                    val point = Path().apply { moveTo(bounds.centerX.toFloat(), bounds.centerY.toFloat()) }
                    builder.addStroke(GestureDescription.StrokeDescription(point, 0, 32))
                    val sent = service.dispatchGesture(builder.build(), null, handler)
                    a.acted = a.acted || sent
                    Log.d("RureaQuickPass", "splash gesture=" + a.gestures + " submitted=" + sent)
                    scheduleReview(a)
                    sent
                }
            }
            SplashSkipPolicy.FollowUp.STOP -> a.exhausted = true
        }
    }


    private fun isApplicationWindow(display: Int, windowId: Int): Boolean {
        if (windowId < 0) return true
        val windows = if (Build.VERSION.SDK_INT >= 30) service.windowsOnAllDisplays[display].orEmpty() else service.windows
        val window = windows.firstOrNull { it.id == windowId }
        return window == null || window.type == AccessibilityWindowInfo.TYPE_APPLICATION
    }

    private fun pointInTopWindow(display: Int, id: Int, bounds: SplashBounds): Boolean {
        val windows = if (Build.VERSION.SDK_INT >= 30) service.windowsOnAllDisplays[display].orEmpty() else service.windows
        val rect = Rect()
        for (window in windows) {
            window.getBoundsInScreen(rect)
            if (rect.contains(bounds.centerX, bounds.centerY)) return window.id == id
        }
        return false
    }

    private fun findRoot(windowId: Int?, taskDisplay: Int?): Pair<Int, AccessibilityNodeInfo>? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            if (taskDisplay != null && taskDisplay != Display.DEFAULT_DISPLAY) return null
            return findWindowRoot(service.windows, Display.DEFAULT_DISPLAY, windowId)
        }
        val displays = service.windowsOnAllDisplays
        for (index in 0 until displays.size()) {
            val display = displays.keyAt(index)
            val windows = displays.valueAt(index)
            if (taskDisplay == null || display == taskDisplay) {
                // Window lists may be shared by the framework. Root nodes are owned by this scan.
                findWindowRoot(windows, display, windowId)?.let { return it }
            }
        }
        return null
    }

    private fun findWindowRoot(windows: List<AccessibilityWindowInfo>, displayId: Int, windowId: Int?): Pair<Int, AccessibilityNodeInfo>? {
        val top = windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION } ?: return null
        if ((windowId != null && top.id != windowId) || (displayId == Display.DEFAULT_DISPLAY && !top.isActive && !top.isFocused)) return null
        return top.root?.let { displayId to it }
    }

    private fun collect(
        node: AccessibilityNodeInfo,
        pkg: String,
        windowId: Int,
        parent: Int?,
        nodes: MutableList<AccessibilityNodeInfo>,
        snapshots: MutableList<QuickPassNode>,
        depth: Int = 0,
    ): Boolean {
        if (nodes.size >= 240 || depth >= 48 || node.packageName?.toString() != pkg || node.windowId != windowId ||
            node.isPassword || (Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive)) return false
        val value = snapshot(node, parent)
        if (value.text.length > 1_024 || value.description.length > 1_024 || value.hint.length > 1_024) return false
        val index = nodes.size
        nodes.add(node)
        snapshots.add(value)
        for (childIndex in 0 until node.childCount) {
            val child = node.getChild(childIndex) ?: return false
            val size = nodes.size
            try {
                if (child.isVisibleToUser && !collect(child, pkg, windowId, index, nodes, snapshots, depth + 1)) return false
            } finally {
                if (nodes.size == size) child.recycle()
            }
        }
        return true
    }

    private fun snapshot(node: AccessibilityNodeInfo, parent: Int?) = QuickPassNode(
        parent = parent,
        text = node.text?.toString().orEmpty(),
        description = node.contentDescription?.toString().orEmpty(),
        hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString().orEmpty() else "",
        resourceId = node.viewIdResourceName.orEmpty(),
        clickable = node.isClickable && node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK },
        enabled = node.isEnabled && node.isVisibleToUser,
        password = node.isPassword || (Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive),
        editable = node.isEditable,
        checkable = node.isCheckable,
        bounds = Rect().apply(node::getBoundsInScreen).let { SplashBounds(it.left, it.top, it.right, it.bottom) },
    )

    private fun stillMatches(node: AccessibilityNodeInfo, value: QuickPassNode, pkg: String, windowId: Int) =
        node.refresh() && node.packageName?.toString() == pkg && node.windowId == windowId && snapshot(node, value.parent) == value

    @Suppress("DEPRECATION")
    private fun readAppName(pkg: String): String? = runCatching {
        val manager = service.packageManager
        manager.getApplicationLabel(manager.getApplicationInfo(pkg, 0)).toString()
    }.getOrNull()?.takeIf(String::isNotBlank)


}
