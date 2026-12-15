package com.dshpocket.agent

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.ClipData
import android.content.ClipboardManager
import android.content.res.ColorStateList
import android.graphics.BitmapFactory
import android.graphics.Typeface
import android.graphics.drawable.RippleDrawable
import android.widget.FrameLayout
import android.widget.ImageView
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.dshpocket.agent.core.ArcAction
import com.dshpocket.agent.core.ArcQuickConfig
import com.dshpocket.agent.core.CapsuleEdge
import com.dshpocket.agent.core.CapsuleOptics
import com.dshpocket.agent.core.CapsuleSignal
import com.dshpocket.agent.core.CapsuleTransition
import com.dshpocket.agent.core.CapsuleTap
import com.dshpocket.agent.core.FloatingCapsulePolicy
import com.dshpocket.agent.core.FloatingCapsuleState
import java.util.concurrent.Executors
import com.dshpocket.agent.core.CaptureTray
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.CapsuleSource
import com.dshpocket.agent.core.CapsuleSourceGuard
import com.dshpocket.agent.core.CapsuleSourceMatch
import com.dshpocket.agent.core.CapsuleCaptureSafety
import com.dshpocket.agent.core.CapsuleGesture
import com.dshpocket.agent.core.CapsuleGesture.Companion.Zone
import android.net.Uri
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

internal class FloatingCapsuleController(private val service: OutpostAccessibilityService) {
    private val ui = AccessibilityOverlayUi(service)
    private val settings = AgentSettingsStore(service)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val voice = VoiceRecognition(service)
    private val peopleStore = AgentPeopleStore(service)
    private val replyService = FloatingReplyService(service)
    private val quickCardService = FloatingQuickCardService(service)
    private val quickCardOverlay = FloatingQuickCardOverlay(service, ui, quickCardService) { if (!closed) update() }
    private val replyOverlay = FloatingReplyOverlay(
        service = service,
        ui = ui,
        replyService = replyService,
        peopleStore = peopleStore,
        onAdopted = { candidate, factSummary, detectedName, usedScreens, source, editor, recordObservation ->
            worker.execute {
                val fillOutcome = runCatching { service.fillChatReplySafely(candidate.text, source, editor) }
                    .getOrDefault(OutpostAccessibilityService.DirectFillOutcome.UNVERIFIED)
                val filled = fillOutcome == OutpostAccessibilityService.DirectFillOutcome.FILLED_AND_COPIED
                if (filled) {
                    runCatching(recordObservation)
                    if (!factSummary.isNullOrBlank()) runCatching {
                        peopleStore.recordFact(
                            personId = null,
                            contactName = detectedName,
                            fact = factSummary,
                        )
                    }
                }
                main.post { finishAdoption(source, usedScreens, filled) }
            }
        },
        onCopy = { text ->
            val clipboard = service.getSystemService(ClipboardManager::class.java) ?: return@FloatingReplyOverlay
            clipboard.setPrimaryClip(ClipData.newPlainText("rurea-reply", text))
            explain("已复制到剪贴板，粘贴即可发送", 2800, ui.accent)
        },
        onDismissed = {
            if (!closed) update()
        },
    )
    private var pillWindow: FrameLayout? = null
    private var pillLayout: WindowManager.LayoutParams? = null
    private var panelWindow: FrameLayout? = null
    private var panelLayout: WindowManager.LayoutParams? = null
    private var notice: View? = null
    private var pillView: FrameLayout? = null
    private var pillGlyphView: TextView? = null
    private var pillBadgeView: TextView? = null
    private var panelView: View? = null
    private var progress = 0f
    private var animator: ValueAnimator? = null
    private var dock = CapsuleEdge.RIGHT
    private var offsetY = ui.dp(180)
    private var lastTap: Long? = null
    private var tapPackage: String? = null
    private var expanded = false
    private var dragging = false
    private var arc: ArcQuickDial? = null
    private var arcTouch = false
    private var arcSource: String? = null
    private var arcConfig: ArcQuickConfig? = null
    private var usingVoice = false
    private var pendingCaptures = 0
    private var closed = false
    private var launchUntil = 0L
    private var pillPositionSignature: List<Any?> = emptyList()
    private var pillVisualSignature: List<Any?> = emptyList()
    private var panelSignature: List<Any?> = emptyList()
    private val size = ui.dp(48)
    private val slop = ViewConfiguration.get(service).scaledTouchSlop
    private val tray = CaptureTray(service.cacheDir.resolve("capsule-tray"))
    private val gesture = CapsuleGesture(slop)
    private var generation = 0L
    private var dispatching = false
    private var startY = 0f
    private var voiceAt = 0L
    private var zone = Zone.DRAFT
    private val hold = Runnable {
        if (!closed && !expanded && pillWindow != null && gesture.hold(SystemClock.uptimeMillis())) {
            clearTap()
            startVoice(requireNotNull(pillView), startY)
        }
    }
    private val screenWidth get() = service.resources.displayMetrics.widthPixels
    private val screenHeight get() = service.resources.displayMetrics.heightPixels

    private val singleTap = Runnable { expand() }
    private val dismissNotice = Runnable { removeNotice() }
    private var contentCheckScheduled = false
    private val inspectCardContent = Runnable {
        contentCheckScheduled = false
        val source = activeCardSource()
        if (!closed && source != null) {
            val current = service.currentCapsuleSource(source.source)
            replyOverlay.inspectSource(current)
            quickCardOverlay.inspectSource(current)
        }
    }
    private val poll = object : Runnable {
        override fun run() {
            update()
            if (!closed) main.postDelayed(this, 350)
        }
    }

    fun start() { main.post(poll) }

    fun close() {
        closed = true
        // Staging completions must still release private copies after teardown.
        main.removeCallbacks(poll)
        main.removeCallbacks(inspectCardContent)
        replyOverlay.close()
        replyService.close()
        quickCardOverlay.close()
        quickCardService.close()
        discardTray()
        worker.shutdown()
        hide()
    }

    fun onWindowChanged(changedContentWindow: Int? = null) {
        if (closed) return
        val window = service.capsuleWindow()
        replyOverlay.inspectWindow(window)
        quickCardOverlay.inspectWindow(window)
        val source = activeCardSource()?.source
        if (source != null) {
            if (source.conversation != null && window == source.window && changedContentWindow == window.id) {
                main.removeCallbacks(inspectCardContent)
                inspectCardContent.run()
            } else {
                scheduleCardContentCheck()
            }
        }
        if (tapPackage != null && window?.packageName != tapPackage) clearTap()
        main.removeCallbacks(poll)
        main.post(poll)
    }

    fun onContentChanged(windowId: Int) {
        val source = activeCardSource()?.source ?: return
        if (source.window.id == windowId && source.conversation != null) scheduleCardContentCheck()
    }

    private fun activeCardSource() = replyOverlay.activeSource ?: quickCardOverlay.activeSource

    private fun finishAdoption(
        source: CapsuleSourceGuard,
        usedScreens: List<CollectedScreen>,
        filled: Boolean,
    ) {
        if (closed) return
        if (filled) usedScreens.forEach(tray::remove)
        if (replyOverlay.activeSource !== source) return
        if (filled) {
            replyOverlay.dismiss(notify = false)
            explain("已填入输入框（已同步复制）", 2800, ui.accent)
            update()
        } else if (source.invalidated) {
            replyOverlay.dismiss()
        } else {
            replyOverlay.adoptionUnverified()
        }
    }

    private fun scheduleCardContentCheck() {
        if (contentCheckScheduled) return
        contentCheckScheduled = true
        main.postDelayed(inspectCardContent, 80)
    }

    private fun state(pkg: String? = service.mainApplicationPackage()) = FloatingCapsuleState(
        settings.capsuleVisible(), pkg, service.packageName, service.isMainScreenLocked(), edge = dock,
    )

    private fun update() {
        if (closed) return
        if (!settings.capsuleVisible()) {
            if (pillWindow != null || panelWindow != null || tray.items.isNotEmpty() || activeCardSource() != null) {
                discardTray()
                hide()
            }
            return
        }
        if (activeCardSource() != null) {
            val window = service.capsuleWindow()
            replyOverlay.inspectWindow(window)
            quickCardOverlay.inspectWindow(window)
            if (activeCardSource() != null) {
                if (window != null && (replyOverlay.sourceUnavailable || quickCardOverlay.sourceUnavailable)) {
                    scheduleCardContentCheck()
                }
                return
            }
        }
        val state = state()
        if (!FloatingCapsulePolicy.visible(state)) {
            if (replyOverlay.isShowing) replyOverlay.dismiss(notify = false)
            if (pillWindow != null || panelWindow != null) hide()
            return
        }
        if (replyOverlay.isShowing || quickCardOverlay.isShowing) return
        val config = settings.arcQuickConfig()
        if (arcTouch || arc != null) {
            if (arcSource == state.foregroundPackage && arcConfig == config && config.enabled) return
            dismissArc()
        }
        if (usingVoice || gesture.phase != CapsuleGesture.Phase.IDLE || dragging || SystemClock.uptimeMillis() < launchUntil) return
        val runtime = AgentRuntime.get(service).overlaySnapshot()
        val running = runtime.optBoolean("active")
        val learning = runtime.optBoolean("learning")
        val approval = !runtime.isNull("pendingApproval")
        val takeover = !runtime.isNull("pendingHandoff")
        val signal = FloatingCapsulePolicy.signal(state.copy(running = running, approvalPending = approval, takeoverPending = takeover))
        val step = runtime.optInt("step")
        val side = if (dock == CapsuleEdge.LEFT) Gravity.LEFT else Gravity.RIGHT
        val pillTop = offsetY.coerceIn(0, (screenHeight - ui.dp(100)).coerceAtLeast(0))

        // Decoupled dual-window architecture:
        // 1) pillWindow stays fixed at size x size and y = pillTop; expand/collapse never resizes,
        //    repositions, or rebuilds pillWindow, guaranteeing 0px jump on every transition.
        if (!syncPillWindow(side, pillTop, signal)) return

        // 2) panelWindow is added and removed independently while expanded or animating.
        val hasPanel = expanded || progress > 0f
        if (!hasPanel) {
            if (panelWindow != null) removePanelWindow()
            drawFrame()
            return
        }
        syncPanelWindow(side, pillTop, config.enabled, signal, running, learning, approval, takeover, step)
        drawFrame()
    }

    private fun syncPillWindow(side: Int, pillTop: Int, signal: CapsuleSignal): Boolean {
        val nextVisual = listOf(signal, tray.items.size, ui.paper, ui.accent, ui.amber, ui.line)
        val nextPosition = listOf(dock, pillTop, screenWidth, screenHeight)
        if (pillWindow == null) {
            val host = FrameLayout(service)
            val createdPill = createPillView()
            // The capsule owns a single circular touch target. Quick actions remain available from the expanded panel.
            host.addView(createdPill, FrameLayout.LayoutParams(size, size, Gravity.TOP or Gravity.LEFT))
            pillView = createdPill
            updatePillAppearance(signal)
            applyPillFrame()
            val params = ui.params(size, Gravity.TOP or side).apply {
                height = size
                x = 0
                y = pillTop
                if (expanded) flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            }
            try {
                ui.windows.addView(host, params)
                pillWindow = host
                pillLayout = params
                pillVisualSignature = nextVisual
                pillPositionSignature = nextPosition
            } catch (_: Exception) {
                removeWindows()
                return false
            }
            return true
        }
        if (pillVisualSignature != nextVisual) {
            updatePillAppearance(signal)
            pillVisualSignature = nextVisual
        }
        val host = pillWindow ?: return false
        val lp = pillLayout ?: return false
        val positionChanged = pillPositionSignature != nextPosition
        val shouldIgnoreTouch = expanded
        val currentlyIgnoring = (lp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) != 0
        if (positionChanged || shouldIgnoreTouch != currentlyIgnoring) {
            if (positionChanged) {
                lp.width = size
                lp.height = size
                lp.gravity = Gravity.TOP or side
                lp.x = 0
                lp.y = pillTop
            }
            lp.flags = if (shouldIgnoreTouch) {
                lp.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            } else {
                lp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            }
            try {
                ui.windows.updateViewLayout(host, lp)
                pillPositionSignature = nextPosition
            } catch (_: Exception) {
                removeWindows()
                return false
            }
        }
        return true
    }

    private fun syncPillTouchability() {
        val host = pillWindow ?: return
        val lp = pillLayout ?: return
        val shouldIgnoreTouch = expanded
        val currentlyIgnoring = (lp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) != 0
        if (shouldIgnoreTouch == currentlyIgnoring) return
        lp.flags = if (shouldIgnoreTouch) {
            lp.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        } else {
            lp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
        }
        runCatching { ui.windows.updateViewLayout(host, lp) }
    }

    private fun syncPanelWindow(
        side: Int,
        pillTop: Int,
        arcEnabled: Boolean,
        signal: CapsuleSignal,
        running: Boolean,
        learning: Boolean,
        approval: Boolean,
        takeover: Boolean,
        step: Int,
    ) {
        val nextPanel = listOf(
            dock, pillTop, arcEnabled, signal, step, approval, takeover, learning,
            tray.items, ui.paper, ui.accent, ui.amber, ui.line, screenWidth, screenHeight,
        )
        val existingHost = panelWindow
        val existingLp = panelLayout
        if (existingHost != null && existingLp != null && panelSignature == nextPanel) {
            val shouldIgnoreTouch = !expanded
            val currentlyIgnoring = (existingLp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) != 0
            if (shouldIgnoreTouch != currentlyIgnoring) {
                existingLp.flags = if (shouldIgnoreTouch) {
                    existingLp.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                } else {
                    existingLp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
                }
                runCatching { ui.windows.updateViewLayout(existingHost, existingLp) }
            }
            return
        }
        val host = existingHost ?: object : FrameLayout(service) {
            override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                if (event.actionMasked == MotionEvent.ACTION_OUTSIDE && expanded) {
                    setExpanded(false)
                    return true
                }
                return super.dispatchTouchEvent(event)
            }
        }
        val width = ui.dp(244).coerceAtMost(screenWidth)
        val panel = card(running, learning, approval, takeover, step)
        panel.measure(
            View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(screenHeight, View.MeasureSpec.AT_MOST),
        )
        val top = minOf(pillTop, (screenHeight - panel.measuredHeight - ui.dp(48)).coerceAtLeast(0))
        panel.pivotX = CapsuleTransition.pivotX(width, dock)
        panel.pivotY = CapsuleTransition.pivotY(pillTop, top, size)
        host.removeAllViews()
        panelView = panel
        host.addView(panel, FrameLayout.LayoutParams(width, FrameLayout.LayoutParams.WRAP_CONTENT))
        applyPanelFrame()
        val params = ui.params(width, Gravity.TOP or side).apply {
            y = top
            flags = flags or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
            if (!expanded) flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        try {
            if (existingHost == null) ui.windows.addView(host, params) else ui.windows.updateViewLayout(host, params)
            panelWindow = host
            panelLayout = params
            panelSignature = nextPanel
        } catch (_: Exception) {
            removePanelWindow()
            expanded = false
            progress = 0f
            syncPillTouchability()
        }
    }

    private fun applyPanelFrame() {
        val remaining = 1f - progress
        panelView?.apply {
            alpha = progress
            scaleX = 1f - (1f - CapsuleTransition.MIN_SCALE) * remaining
            scaleY = scaleX
            translationX = ui.dp(6) * remaining * (if (dock == CapsuleEdge.LEFT) -1 else 1)
            importantForAccessibility = if (expanded) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
    }

    private fun applyPillFrame() {
        val remaining = 1f - progress
        pillView?.apply {
            alpha = .91f * remaining
            visibility = if (expanded && remaining <= 0f) View.INVISIBLE else View.VISIBLE
            isClickable = !expanded
            importantForAccessibility = if (expanded) View.IMPORTANT_FOR_ACCESSIBILITY_NO else View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
    }

    private fun drawFrame() {
        applyPanelFrame()
        applyPillFrame()
    }

    private fun setExpanded(open: Boolean) {
        if (open == expanded) return
        clearTap()
        animator?.removeAllListeners()
        animator?.cancel()
        animator = null
        expanded = open
        val target = if (open) 1f else 0f
        val durationMs = CapsuleTransition.duration(progress, open, animationsEnabled(service))
        if (durationMs == 0L) {
            progress = target
            update()
            return
        }
        update()
        if (pillWindow == null || (open && panelWindow == null)) return
        animator = ValueAnimator.ofFloat(progress, target).apply {
            duration = durationMs
            interpolator = continuityCurve
            addUpdateListener { progress = it.animatedValue as Float; drawFrame() }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) { animator = null; update() }
            })
            start()
        }
    }

    private fun dismissArc() {
        arc?.let { view ->
            view.animate().cancel()
            runCatching { ui.windows.removeViewImmediate(view) }
        }
        arc = null
        arcTouch = false
        arcSource = null
        arcConfig = null
    }

    private fun finishArc(action: ArcAction?) {
        val source = arcSource
        val config = arcConfig
        dismissArc()
        if (closed || dispatching || action == null || config != settings.arcQuickConfig() ||
            source != service.mainApplicationPackage() || !FloatingCapsulePolicy.visible(state())) return
        when (action) {
            ArcAction.CAPTURE -> captureScreen()
            ArcAction.VOICE -> open("arc_voice")
            ArcAction.MINI_APPS -> open("mini_apps")
            ArcAction.TASK -> open("attention")
        }
    }

    private fun showArc(handle: View, pinned: Boolean) {
        val config = settings.arcQuickConfig()
        if (closed || dispatching || !config.enabled || !FloatingCapsulePolicy.visible(state())) return
        val pos = IntArray(2).also(handle::getLocationOnScreen)
        val dial = ArcQuickDial(service, ui, dock, pos[0] + handle.width / 2f, pos[1] + handle.height / 2f, config.slots, ::finishArc)
        val params = ui.params(-1, Gravity.TOP or Gravity.LEFT).apply {
            height = WindowManager.LayoutParams.MATCH_PARENT
            if (!pinned) flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        runCatching { ui.windows.addView(dial, params) }.onSuccess {
            arc = dial
            arcConfig = config
            arcSource = service.mainApplicationPackage()
            if (animationsEnabled(service)) {
                dial.alpha = 0f
                dial.animate().alpha(1f).setDuration(100).start()
            }
        }.onFailure { dismissArc() }
    }

    private fun updatePillAppearance(signal: CapsuleSignal) {
        val pill = pillView ?: return
        val color = if (signal == CapsuleSignal.ATTENTION) ui.amber else ui.accent
        val pillOptics = CapsuleOptics.compute(
            heightDp = 48,
            kind = CapsuleOptics.LayoutKind.LEADING_CIRCLE,
            leadingSizeDp = 18,
        )
        val badgeRadius = (pillOptics.leadingInnerRadiusDp ?: 9f).toInt().coerceAtLeast(1)
        pill.background = ui.rounded(radius = 24, border = if (signal == CapsuleSignal.ATTENTION) ui.amber else ui.line)
        pillGlyphView?.apply {
            text = if (signal == CapsuleSignal.IDLE) "◉" else "●"
            setTextColor(color)
        }
        val count = tray.items.size
        pill.contentDescription = if (count == 0) "Rurea 悬浮胶囊" else "Rurea 悬浮胶囊 · 已收集 $count 项"
        pillBadgeView?.apply {
            if (count > 0) {
                text = count.toString()
                background = ui.rounded(ui.accent, badgeRadius, ui.accent)
                setTextColor(ui.paper)
                visibility = View.VISIBLE
            } else {
                visibility = View.GONE
            }
        }
    }

    private fun createPillView(): FrameLayout = FrameLayout(service).apply {
        val glyph = ui.label("◉", 21f).apply {
            gravity = Gravity.CENTER
            includeFontPadding = false
        }
        addView(glyph, FrameLayout.LayoutParams(-1, -1))
        val badge = ui.label("", 11f).apply {
            gravity = Gravity.CENTER
            includeFontPadding = false
            visibility = View.GONE
        }
        addView(badge, FrameLayout.LayoutParams(ui.dp(18), ui.dp(18), Gravity.TOP or Gravity.END))
        pillGlyphView = glyph
        pillBadgeView = badge
        isFocusable = true
        // A drag that begins on the docked pill must remain with this touch target at the screen edge.
        if (Build.VERSION.SDK_INT >= 29) systemGestureExclusionRects = listOf(android.graphics.Rect(0, 0, size, size))
        setOnClickListener { expand() }
        setOnTouchListener(object : View.OnTouchListener {
            var top = 0
            override fun onTouch(view: View, event: MotionEvent): Boolean {
                if (expanded) return false
                if (dispatching) return true
                if (panelWindow != null || panelView != null) {
                    if (event.actionMasked == MotionEvent.ACTION_UP) expand()
                    return true
                }
                val lp = this@FloatingCapsuleController.pillLayout ?: return false
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        if (usingVoice) return true
                        main.removeCallbacks(singleTap)
                        startY = event.rawY
                        top = lp.y
                        gesture.down(event.eventTime, event.rawX, startY)
                        main.postAtTime(hold, event.eventTime + CapsuleGesture.HOLD_MS)
                    }
                    MotionEvent.ACTION_MOVE -> {
                        gesture.move(event.rawX, event.rawY)
                        when (gesture.phase) {
                            CapsuleGesture.Phase.DRAG -> {
                                dragging = true
                                clearTap()
                                main.removeCallbacks(hold)
                                lp.gravity = Gravity.TOP or Gravity.LEFT
                                lp.x = (event.rawX.toInt() - size / 2).coerceIn(0, (screenWidth - size).coerceAtLeast(0))
                                lp.y = (top + event.rawY.toInt() - startY.toInt()).coerceIn(0, (screenHeight - ui.dp(100)).coerceAtLeast(0))
                                pillWindow?.let { host -> runCatching { ui.windows.updateViewLayout(host, lp) } }
                            }
                            CapsuleGesture.Phase.VOICE -> moveVoice(view, event.rawY)
                            else -> Unit
                        }
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        main.removeCallbacks(hold)
                        val cancel = event.actionMasked == MotionEvent.ACTION_CANCEL
                        when (gesture.release()) {
                            CapsuleGesture.Phase.DRAG -> {
                                dragging = false
                                dock = FloatingCapsulePolicy.dock(lp.x + size / 2f, screenWidth)
                                offsetY = lp.y
                                pillPositionSignature = emptyList()
                                update()
                            }
                            CapsuleGesture.Phase.VOICE -> finishVoice(view, event.rawY, cancel)
                            CapsuleGesture.Phase.PRESSED -> if (cancel) clearTap() else tap(event.eventTime)
                            else -> Unit
                        }
                    }
                }
                return true
            }
        })
    }

    private fun tap(now: Long) {
        when (FloatingCapsulePolicy.tap(lastTap, now)) {
            CapsuleTap.WAIT -> {
                lastTap = now
                tapPackage = service.mainApplicationPackage()
                main.postDelayed(singleTap, FloatingCapsulePolicy.DOUBLE_TAP_MS + 1)
            }
            CapsuleTap.CAPTURE -> {
                val same = tapPackage == service.mainApplicationPackage()
                clearTap()
                if (same) captureScreen() else explain("前台应用已切换，请重试")
            }
            CapsuleTap.EXPAND -> expand()
            CapsuleTap.IGNORE -> main.postAtTime(singleTap, (lastTap ?: now) + FloatingCapsulePolicy.DOUBLE_TAP_MS + 1)
        }
    }

    private fun expand() = setExpanded(true)

    private fun card(running: Boolean, learning: Boolean, approval: Boolean, takeover: Boolean, step: Int) = ScrollView(service).apply {
        background = ui.rounded()
        elevation = ui.dp(5).toFloat()
        val content = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ui.dp(12), ui.dp(8), ui.dp(12), ui.dp(10))
        }
        addView(content)
        val header = LinearLayout(service).apply { gravity = Gravity.CENTER_VERTICAL }
        val status = when {
            approval -> "有一步等待审批"
            takeover -> "任务等待你接管"
            running -> "任务进行中 · 第 $step 步"
            learning -> "正在学习示范"
            else -> "可以安排新任务"
        }
        val heading = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            addView(ui.label("Rurea", 16f).apply { setTypeface(typeface, Typeface.BOLD) })
            addView(ui.label(status, 12f).apply { setTextColor(if (approval || takeover) ui.amber else ui.ink) })
        }
        header.addView(heading, LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(ui.button("收起") { setExpanded(!expanded) }.apply {
            contentDescription = "Rurea  ·  收起"
            setTextColor(ui.accent)
        })
        content.addView(header)
        fun addAction(button: TextView, destructive: Boolean = false) {
            val color = if (destructive) ui.danger else ui.accent
            val fill = (color and 0x00ffffff) or 0x18000000
            button.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            button.setTextColor(color)
            button.background = RippleDrawable(ColorStateList.valueOf((color and 0x00ffffff) or 0x32000000),
                ui.rounded(fill, 12, android.graphics.Color.TRANSPARENT), null)
            content.addView(button, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(4) })
        }
        if (tray.items.isNotEmpty()) {
            val basket = LinearLayout(service).apply { gravity = Gravity.CENTER_VERTICAL }
            basket.addView(ui.label("已收集 "+tray.items.size+" 项"), LinearLayout.LayoutParams(0, -2, 1f))
            basket.addView(ui.button("清空") { if (!dispatching) { discardTray(); update() } }.apply { setTextColor(ui.danger) })
            content.addView(basket)
            for (item in tray.items) {
                val row = LinearLayout(service).apply { gravity = Gravity.CENTER_VERTICAL }
                val title = item.summary.lineSequence().first()
                val preview = ImageView(service).apply {
                    scaleType = ImageView.ScaleType.FIT_CENTER
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                }
                row.addView(preview, LinearLayout.LayoutParams(ui.dp(36), ui.dp(48)).apply {
                    marginEnd = ui.dp(6)
                })
                worker.execute {
                    val thumbnail = BitmapFactory.decodeFile(item.image.path, BitmapFactory.Options().apply { inSampleSize = 8 })
                    main.post {
                        if (preview.isAttachedToWindow) preview.setImageBitmap(thumbnail)
                    }
                }
                row.addView(ui.label(item.label+" · "+title, 12f).apply {
                    maxLines = 2
                    ellipsize = android.text.TextUtils.TruncateAt.END
                }, LinearLayout.LayoutParams(0, -2, 1f))
                row.addView(ui.button("×") { if (!dispatching) { tray.remove(item); update() } }.apply {
                    setTextColor(ui.danger)
                    contentDescription = "移除 "+item.label+" · "+title
                })
                content.addView(row)
            }
            val actions = listOf("总结要点", "提炼待办", "帮我拟回复")
            for (pair in actions.chunked(2)) {
                val row = LinearLayout(service)
                for (label in pair) row.addView(ui.button(label) {
                    when (label) {
                        "帮我拟回复" -> openFloatingReply()
                        "总结要点" -> openQuickCard(com.dshpocket.agent.core.FloatingQuickCardKind.SUMMARY)
                        "提炼待办" -> openQuickCard(com.dshpocket.agent.core.FloatingQuickCardKind.TODO)
                    }
                }.apply { setTextColor(ui.accent); textSize = 13f }, LinearLayout.LayoutParams(0, -2, 1f))
                content.addView(row)
            }
        }
        if (approval || takeover) addAction(ui.button(if (approval) "查看审批" else "打开接管入口") { open("attention") })
        addAction(ui.button(if (running) "快捷插话" else "写条消息") {
            if (tray.items.isNotEmpty()) dispatch("", draft = true) else open("compose")
        })
        addAction(voiceButton())
        if (running) addAction(ui.button("停止当前任务") { worker.execute { AgentRuntime.get(service).stop() } }, true)
        if (!running && !learning) addAction(ui.button("教 Rurea") { open("teach") })
        content.addView(View(service).apply { setBackgroundColor(ui.line) },
            LinearLayout.LayoutParams(-1, ui.dp(1)).apply { topMargin = ui.dp(8) })
        addAction(ui.button("关闭悬浮胶囊") {
            if (settings.setCapsuleEnabled(false)) { discardTray(); hide() } else explain("设置保存失败，请重试")
        }, true)
    }

    private fun voiceButton() = ui.button("按住说话") {
        if (tray.items.isNotEmpty()) dispatch("", draft = true) else open("compose")
    }.apply {
        setOnTouchListener { view, event ->
            if (!dispatching) when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    parent?.requestDisallowInterceptTouchEvent(true)
                    startVoice(view, event.rawY)
                }
                MotionEvent.ACTION_MOVE -> moveVoice(view, event.rawY)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    parent?.requestDisallowInterceptTouchEvent(false)
                    finishVoice(view, event.rawY, event.actionMasked == MotionEvent.ACTION_CANCEL)
                }
            }
            true
        }
    }

    private fun startVoice(view: View, y: Float) {
        generation++ // A capture still being verified is outside this spoken batch.
        startY = y
        voiceAt = SystemClock.uptimeMillis()
        zone = Zone.DRAFT
        usingVoice = true
        view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        voiceHint()
        voice.start({}, { reason ->
            main.post {
                if (closed) return@post
                usingVoice = false
                if (reason == VoiceRecognitionRouter.INSTALL_MESSAGE) {
                    explain("未检测到可用语音识别，正在打开语音设置…", 3500, ui.amber)
                    open("voice_settings", keepNotice = true)
                } else if (reason.contains("麦克风权限")) {
                    explain("需要麦克风权限，正在打开 Rurea 授权…", 3500, ui.amber)
                    if (tray.items.isNotEmpty()) dispatch("", draft = true, keepNotice = true)
                    else open("voice_permission", keepNotice = true)
                } else {
                    explain(reason, 3500, ui.amber)
                }
            }
        }, { message -> explain(message, 1800, ui.accent) })
    }

    private fun voiceHint() {
        val count = tray.items.size
        val action = when (zone) {
            Zone.DRAFT -> "正在聆听 · 上滑发送"
            Zone.SEND -> "松手发送"
            Zone.CANCEL -> "松手取消"
        }
        explain(action + (if (count > 0 && zone != Zone.CANCEL) " · 将附带收集篮 $count 项" else ""),
            0, if (zone == Zone.CANCEL) ui.amber else ui.accent)
    }

    private fun moveVoice(view: View, y: Float) {
        val next = CapsuleGesture.zone((startY - y) / service.resources.displayMetrics.density)
        if (!usingVoice || next == zone) return
        zone = next
        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        voiceHint()
    }

    private fun finishVoice(view: View, y: Float, cancelled: Boolean) {
        if (!usingVoice) return
        moveVoice(view, y)
        val duration = SystemClock.uptimeMillis() - voiceAt
        val target = zone
        removeNotice()
        if (cancelled || target == Zone.CANCEL) {
            usingVoice = false
            voice.cancel()
            explain("已取消语音输入", 1600, ui.amber)
            return
        }
        if (duration < 400) {
            usingVoice = false
            voice.cancel()
            explain("请按住「按住说话」不松手说话，松开后自动识别", 2400, ui.accent)
            return
        }
        explain("正在识别语音…", 0, ui.accent)
        voice.stop { transcript ->
            usingVoice = false
            removeNotice()
            if (pillWindow != null && !closed) {
                when (CapsuleGesture.outcome(target, duration, transcript)) {
                    Zone.CANCEL -> {
                        val hint = if (tray.items.isNotEmpty()) {
                            "未识别到语音，可点「写条消息」带 ${tray.items.size} 张图继续输入"
                        } else {
                            "没有听清，请再按住说一次，或点「写条消息」输入"
                        }
                        explain(hint, 3600, ui.amber)
                    }
                    Zone.DRAFT -> dispatch(transcript, true)
                    Zone.SEND -> dispatch(transcript, false)
                }
            }
        }
    }

    private fun PhoneSnapshot.forbidsPixels(): Boolean {
        // Accessibility trees are routinely truncated on long feeds and can
        // change while a video, clock or badge is animating. Those are not
        // privacy signals. Keep the hard privacy boundaries here: a password
        // or masked field, an explicitly classified payment target, a locked
        // or sensitive window, and a failed snapshot. Search bars and ordinary
        // editable fields are safe to capture when the surrounding window is
        // safe.
        val hardSensitiveNode = elements.any { element ->
            element.isPassword || element.masked || element.paymentTarget || element.actionablePayment
        }
        return !CapsuleCaptureSafety.allowsDynamicPixels(
            sdk = Build.VERSION.SDK_INT,
            window = windowId,
            snapshotAvailable = error == null,
            sensitive = sensitive,
            locked = locked,
            hardSensitiveNode = hardSensitiveNode,
        )
    }

    private fun protectedPackage(pkg: String?): Boolean {
        if (pkg == null || PhoneBridge.isSensitivePackage(pkg) || com.dshpocket.agent.core.AppCatalog.isPaymentRestricted(pkg)) return true
        val pm = service.packageManager
        return runCatching { com.dshpocket.agent.core.QuickPassStore.isFinancialAppLabel(
            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()) }.getOrDefault(true)
    }

    private data class ScreenCapture(val summary: String, val jpeg: ByteArray, val origin: CapsuleSource?)

    private fun captureScreen() {
        if (dispatching) return
        if (tray.full) { explain("收集篮已满（6/6），单击胶囊处理或删掉一项"); return }
        val before = state()
        val pkg = before.foregroundPackage
        val blocked = FloatingCapsulePolicy.captureBlock(before, pkg !in settings.blockedPackages(), protectedPackage(pkg), true, Build.VERSION.SDK_INT)
        if (blocked != null || pkg == null) { explainCaptureBlock(blocked); return }
        if (pendingCaptures + tray.items.size >= CaptureTray.LIMIT) { explain("请等本屏校验完成"); return }
        pendingCaptures++
        val ticket = generation
        worker.execute {
            var reason = FloatingCapsulePolicy.CaptureBlock.UNVERIFIED
            val capture = runCatching {
                val screen = service.capsuleSnapshot() ?: return@runCatching null
                if (screen.sensitive || screen.locked) reason = FloatingCapsulePolicy.CaptureBlock.SENSITIVE
                if (screen.packageName != pkg || screen.forbidsPixels()) return@runCatching null
                val revision = service.windowRevision
                val origin = service.capsuleSourceOf(screen)
                val jpeg = service.captureCapsuleWindow(screen.windowId) ?: return@runCatching null
                val after = service.capsuleSnapshot() ?: return@runCatching null
                if (after.sensitive || after.locked) reason = FloatingCapsulePolicy.CaptureBlock.SENSITIVE
                // A live page may update between the two snapshots. Bind the
                // image to the same foreground package and accessibility
                // window, then re-check privacy state. Requiring an identical
                // accessibility fingerprint rejected normal feeds for harmless
                // clock, playback and badge updates.
                val verified = !after.forbidsPixels() && after.packageName == pkg && after.windowId == screen.windowId &&
                    service.mainApplicationPackage(screen.windowId) == pkg
                if (!verified) return@runCatching null
                val nodes = screen.elements.filter { !it.editable }
                val summary = (nodes.asSequence().map { it.text } + nodes.asSequence().map { it.description })
                    .map(String::trim).filter(String::isNotBlank).distinct().take(20).joinToString("\n").take(4000)
                // Pure image/video pages still produce a useful, safe tray
                // item. The source app label is shown beside this fallback.
                val verifiedOrigin = origin?.takeIf {
                    val current = service.capsuleSourceOf(after, it.conversation)
                    service.windowRevision == revision && CapsuleSourceGuard(it).observe(current) == CapsuleSourceMatch.SAME
                }
                ScreenCapture(summary.ifBlank { "图片内容" }, jpeg, verifiedOrigin)
            }.getOrNull()
            main.post {
                pendingCaptures--
                if (closed || ticket != generation) return@post
                val latest = FloatingCapsulePolicy.captureBlock(state(), pkg !in settings.blockedPackages(), protectedPackage(pkg),
                    service.mainApplicationPackage() == pkg, Build.VERSION.SDK_INT)
                if (capture == null || latest != null) explainCaptureBlock(latest ?: reason)
                else {
                    val label = runCatching { service.packageManager.getApplicationLabel(service.packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
                    runCatching { tray.add(pkg, label, capture.summary, capture.jpeg, capture.origin) }.onSuccess {
                        pillView?.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                        explain("已收第 "+tray.items.size+" 屏 · 单击胶囊处理", 1200, ui.accent)
                    }.onFailure { explain("无法保存本屏，请重试") }
                }
                update()
            }
        }
    }

    private fun openFloatingReply() {
        if (dispatching || closed) return
        if (pendingCaptures > 0) { explain("正在校验屏幕，完成后即可处理"); return }
        if (!settings.overlayDataConsent()) { explain("请先在 Rurea 中确认发送数据说明"); return }
        val batch = tray.items
        if (batch.isEmpty()) return
        val source = service.currentCapsuleSource()?.let(::CapsuleSourceGuard)
        if (source == null) {
            explain("无法确认当前页面，无法拟回复")
            return
        }
        val capturedHere = batch.all { screen ->
            screen.origin?.let { CapsuleSourceGuard(it).observe(source.source) == CapsuleSourceMatch.SAME } == true
        }
        val canAdopt = capturedHere && batch.all { screen ->
            screen.origin?.let { CapsuleSourceGuard(it).confirmsConversation(source.source) } == true
        }
        val editor = if (canAdopt) service.capsuleReplyEditor(source) else null
        val detectedContact = source.source.conversation?.title.takeIf { capturedHere }
        expanded = false
        removeWindows()
        replyOverlay.open(batch, source, editor, detectedContact)
    }

    private fun discardTray() {
        generation++
        RureaOverlayInbox.cancel()
        tray.clear()
    }

    private fun openQuickCard(kind: com.dshpocket.agent.core.FloatingQuickCardKind) {
        if (dispatching || closed || pendingCaptures > 0) return
        if (!settings.overlayDataConsent()) { explain("请先在 Rurea 中确认发送数据说明"); return }
        val batch = tray.items
        if (batch.isEmpty()) return
        val source = service.currentCapsuleSource()?.let(::CapsuleSourceGuard)
        if (source == null) {
            explain("无法确认当前页面，无法整理")
            return
        }
        expanded = false
        removeWindows()
        quickCardOverlay.open(kind, batch, source)
    }

    private fun dispatch(text: String, draft: Boolean, keepNotice: Boolean = false) {
        if (dispatching || closed) return
        if (pendingCaptures > 0) { explain("正在校验屏幕，完成后即可处理"); return }
        if (!draft && !settings.overlayDataConsent()) { explain("请先在 Rurea 中确认发送数据说明"); return }
        val batch = tray.items
        val ticket = generation
        val runtime = AgentRuntime.get(service)
        dispatching = true
        worker.execute {
            val staged = runCatching {
                val items = JSONArray()
                for ((i, screen) in batch.withIndex()) items.put(JSONObject()
                    .put("name", "屏幕 "+(i+1)+" · "+screen.label+".jpg").put("uri", Uri.fromFile(screen.image))
                    .put("kind", "image").put("mime", "image/jpeg"))
                if (batch.isEmpty()) JSONArray() else runtime.stageAttachments(items.toString(), batch)
            }
            main.post {
                val attachments = staged.getOrNull()
                fun complete(accepted: Boolean) {
                    if (accepted) batch.forEach(tray::remove)
                    else if (attachments != null) {
                        for (i in 0 until attachments.length()) runtime.removeStagedAttachment(attachments.getJSONObject(i).getString("id"))
                    }
                    dispatching = false
                    if (!closed) update()
                }
                if (closed || ticket != generation || !settings.capsuleVisible()) { complete(false); return@post }
                if (attachments == null || batch.any { it.source in settings.blockedPackages() }) {
                    complete(false); explain("无法交付素材，请检查应用访问及附件状态"); return@post
                }
                if (draft) {
                    launchUntil = SystemClock.uptimeMillis() + 1000
                    hide(keepNotice = keepNotice)
                    RureaOverlayInbox.open(service, "tray_draft", text, attachments, runtime.threadId, ::complete, onLaunchBlocked = {
                        if (closed) return@open
                        launchUntil = 0L
                        dispatching = false
                        update()
                        explain("系统拦截后台拉起，请点顶部通知进入，或在应用权限开启「后台弹出界面」", 5000, ui.amber)
                    })
                } else {
                    val result = runCatching {
                        AgentService.launchCloud(service, text, attachments.toString(), threadId = runtime.threadId)
                    }.getOrNull()
                    val accepted = result != null && result.optBoolean("ok", true)
                    complete(accepted)
                    if (accepted) setExpanded(false)
                    explain(if (accepted) "已交给 Rurea 后台处理" else "后台任务未接收 · "+(result?.optString("code") ?: "请重试"),
                        2400, if (accepted) ui.accent else ui.amber)
                }
            }
        }
    }

    private fun explainCaptureBlock(block: FloatingCapsulePolicy.CaptureBlock?) = explain(when (block) {
        FloatingCapsulePolicy.CaptureBlock.APP_ACCESS -> "此应用已在应用访问中禁用"
        FloatingCapsulePolicy.CaptureBlock.PAYMENT -> "支付或银行应用的屏幕无法添加"
        FloatingCapsulePolicy.CaptureBlock.SENSITIVE -> "当前屏幕包含敏感内容，无法添加"
        FloatingCapsulePolicy.CaptureBlock.WINDOW_CAPTURE_UNSUPPORTED -> "单窗口截图需要 Android 14 或更高版本，未添加附件"
        else -> "无法验证当前屏幕，未添加附件"
    })

    private fun open(route: String, keepNotice: Boolean = false) {
        if (dispatching) return
        // Foreground accessibility events arrive after startActivity returns.
        launchUntil = SystemClock.uptimeMillis() + 1_000
        hide(keepNotice = keepNotice)
        RureaOverlayInbox.open(
            service,
            route,
            onLaunchBlocked = {
                if (closed) return@open
                launchUntil = 0L
                update()
                explain("系统拦截后台拉起，请点顶部通知进入，或在应用权限开启「后台弹出界面」", 5000, ui.amber)
            },
        )
    }

    private fun explain(text: String, duration: Long = 3500, color: Int = ui.amber) {
        removeNotice()
        val optics = CapsuleOptics.compute(heightDp = 40, kind = CapsuleOptics.LayoutKind.TEXT_ONLY)
        val message = ui.label(text).apply {
            gravity = Gravity.CENTER
            includeFontPadding = false
            minimumHeight = ui.dp(optics.heightDp)
            setPadding(ui.dp(optics.paddingStartDp), ui.dp(9), ui.dp(optics.paddingEndDp), ui.dp(9))
            setTextColor(color)
            background = ui.rounded(radius = 20, border = color)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val width = ui.dp(284).coerceAtMost((screenWidth - ui.dp(24)).coerceAtLeast(1))
        val params = ui.params(width, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            y = ui.dp(36)
        }
        runCatching { ui.windows.addView(message, params) }.onSuccess {
            notice = message
            if (duration > 0) main.postDelayed(dismissNotice, duration)
        }
    }

    private fun removeNotice() {
        main.removeCallbacks(dismissNotice)
        notice?.let { runCatching { ui.windows.removeViewImmediate(it) } }
        notice = null
    }

    private fun clearTap() { lastTap = null; tapPackage = null; main.removeCallbacks(singleTap) }
    private fun hide(keepNotice: Boolean = false) {
        main.removeCallbacks(hold)
        gesture.release()
        clearTap()
        expanded = false
        dragging = false
        usingVoice = false
        voice.cancel()
        replyOverlay.dismiss(notify = false)
        quickCardOverlay.dismiss(notify = false)
        removeWindows()
        if (!keepNotice) removeNotice()
    }
    private fun removePanelWindow() {
        panelView = null
        panelWindow?.let { runCatching { ui.windows.removeViewImmediate(it) } }
        panelWindow = null
        panelLayout = null
        panelSignature = emptyList()
    }
    private fun removeWindows() {
        dismissArc()
        animator?.removeAllListeners()
        animator?.cancel()
        animator = null
        progress = 0f
        removePanelWindow()
        pillView = null
        pillGlyphView = null
        pillBadgeView = null
        pillWindow?.let { runCatching { ui.windows.removeViewImmediate(it) } }
        pillWindow = null
        pillLayout = null
        pillPositionSignature = emptyList()
        pillVisualSignature = emptyList()
    }
}
