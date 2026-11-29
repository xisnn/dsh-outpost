package com.dshpocket.agent

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.dshpocket.agent.core.QuickPassEngine
import com.dshpocket.agent.core.QuickPassNode
import com.dshpocket.agent.core.QuickPassScope
import com.dshpocket.agent.core.QuickPassScreen
import com.dshpocket.agent.core.QuickPassStore
import com.dshpocket.agent.core.QuickPassTrigger

internal class QuickPassAccessibility(private val service: OutpostAccessibilityService) {
    private val store = AndroidQuickPass.store(service)
    private val engine = QuickPassEngine()
    private val handler = Handler(Looper.getMainLooper())
    private val lastScan = LinkedHashMap<Int, Long>()
    private val scheduled = HashSet<Int>()

    fun onWindowEvent(event: AccessibilityEvent?) {
        if (event == null || (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
                event.eventType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)) return
        val config = store.config()
        if (!config.enabled) return
        val task = AndroidQuickPass.task
        if (config.scope == QuickPassScope.TASK_ONLY && task == null) return
        val pkg = event.packageName?.toString() ?: return
        val windowId = event.windowId
        if (windowId < 0 || !config.allows(pkg, task?.displayId) || PhoneBridge.isSensitivePackage(pkg) ||
            (config.scope == QuickPassScope.TASK_ONLY && task?.packageName != null && task.packageName != pkg)) return
        val now = SystemClock.uptimeMillis()
        val after = (lastScan[windowId] ?: -EVENT_INTERVAL_MS) + EVENT_INTERVAL_MS
        if (now >= after) {
            if (windowId !in scheduled) scan(pkg, windowId, task)
        } else if (scheduled.size < 4 && scheduled.add(windowId)) {
            handler.postAtTime({
                scheduled.remove(windowId)
                scan(pkg, windowId, task)
            }, after)
        }
    }

    fun clear() {
        handler.removeCallbacksAndMessages(null)
        lastScan.clear()
        scheduled.clear()
    }

    private fun scan(pkg: String, windowId: Int, task: AndroidQuickPass.Task?) {
        val config = store.config()
        val taskOnly = config.scope == QuickPassScope.TASK_ONLY
        if (!config.allows(pkg, task?.displayId) || (taskOnly && AndroidQuickPass.task !== task) ||
            PhoneBridge.isDeviceLocked(service)) return
        val now = SystemClock.uptimeMillis()
        lastScan.remove(windowId)
        lastScan[windowId] = now
        if (lastScan.size > 32) lastScan.remove(lastScan.keys.first())

        val (displayId, root) = runCatching { findRoot(windowId, if (taskOnly) task?.displayId else null) }.getOrNull() ?: return
        try {
            if (root.packageName?.toString() != pkg || root.windowId != windowId || !config.allows(pkg, task?.displayId, displayId)) return
            val nodes = ArrayList<AccessibilityNodeInfo>()
            val snapshots = ArrayList<QuickPassNode>()
            try {
                if (!collect(root, pkg, windowId, null, nodes, snapshots)) return
                val screen = QuickPassScreen(pkg, displayId, snapshots)
                val match = engine.match(config, screen, task?.displayId, now) ?: return
                val appName = readAppName(pkg)
                if (QuickPassStore.isFinancialAppLabel(appName)) return
                val target = nodes[match.targetIndex]
                val click = nodes[match.clickIndex]
                if (!stillMatches(target, snapshots[match.targetIndex], pkg, windowId) ||
                    (click !== target && !stillMatches(click, snapshots[match.clickIndex], pkg, windowId))) return

                val clicked = synchronized(store) {
                    store.config() === config && AndroidQuickPass.clickIfCurrent(task, taskOnly) {
                        !PhoneBridge.isDeviceLocked(service) && click.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    }
                }
                if (!clicked) return
                engine.recordClick(screen, match, SystemClock.uptimeMillis())
                val time = System.currentTimeMillis()
                store.record(AndroidQuickPass.day(time), QuickPassTrigger(time, pkg, appName, match.rule.id, match.rule.name, match.text))
                AndroidQuickPass.changed()
            } finally {
                nodes.drop(1).forEach { it.recycle() }
            }
        } catch (_: RuntimeException) {
            // An accessibility provider can invalidate its tree while sending events.
        } finally {
            root.recycle()
        }
    }

    private fun findRoot(windowId: Int, taskDisplay: Int?): Pair<Int, AccessibilityNodeInfo>? {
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

    private fun findWindowRoot(windows: List<AccessibilityWindowInfo>, displayId: Int, windowId: Int): Pair<Int, AccessibilityNodeInfo>? {
        val top = windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION } ?: return null
        if (top.id != windowId || (displayId == Display.DEFAULT_DISPLAY && !top.isActive && !top.isFocused)) return null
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
    )

    private fun stillMatches(node: AccessibilityNodeInfo, value: QuickPassNode, pkg: String, windowId: Int) =
        node.refresh() && node.packageName?.toString() == pkg && node.windowId == windowId && snapshot(node, value.parent) == value

    @Suppress("DEPRECATION")
    private fun readAppName(pkg: String): String = runCatching {
        val manager = service.packageManager
        manager.getApplicationLabel(manager.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    private companion object {
        const val EVENT_INTERVAL_MS = 180L
    }
}
