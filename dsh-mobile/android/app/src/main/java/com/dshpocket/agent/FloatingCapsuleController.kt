package com.dshpocket.agent

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.RippleDrawable
import android.widget.FrameLayout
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
import com.dshpocket.agent.core.CapsuleEdge
import com.dshpocket.agent.core.CapsuleSignal
import com.dshpocket.agent.core.CapsuleTransition
import com.dshpocket.agent.core.CapsuleTap
import com.dshpocket.agent.core.DemonstrationDraftBuilder
import com.dshpocket.agent.core.FloatingCapsulePolicy
import com.dshpocket.agent.core.FloatingCapsuleState
import java.util.concurrent.Executors
import kotlin.math.abs

internal class FloatingCapsuleController(private val service: OutpostAccessibilityService) {
    private val ui = AccessibilityOverlayUi(service)
    private val settings = AgentSettingsStore(service)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val voice = VoiceRecognition(service)
    private var window: FrameLayout? = null
    private var layout: WindowManager.LayoutParams? = null
    private var notice: View? = null
    private var pillView: View? = null
    private var panelView: View? = null
    private var progress = 0f
    private var animator: ValueAnimator? = null
    private var dock = CapsuleEdge.RIGHT
    private var offsetY = ui.dp(180)
    private var lastTap: Long? = null
    private var tapPackage: String? = null
    private var expanded = false
    private var dragging = false
    private var usingVoice = false
    private var capturing = false
    private var closed = false
    private var launchUntil = 0L
    private var signature: List<Any?> = emptyList()
    private val size = ui.dp(48)
    private val slop = ViewConfiguration.get(service).scaledTouchSlop
    private val screenWidth get() = service.resources.displayMetrics.widthPixels
    private val screenHeight get() = service.resources.displayMetrics.heightPixels

    private val singleTap = Runnable { expand() }
    private val dismissNotice = Runnable { removeNotice() }
    private val poll = object : Runnable {
        override fun run() {
            update()
            if (!closed) main.postDelayed(this, 350)
        }
    }

    fun start() { main.post(poll) }

    fun close() {
        closed = true
        main.removeCallbacksAndMessages(null)
        worker.shutdownNow()
        hide()
    }

    fun onWindowChanged() {
        if (closed) return
        if (tapPackage != null && service.mainApplicationPackage() != tapPackage) clearTap()
        main.removeCallbacks(poll)
        main.post(poll)
    }

    private fun state(pkg: String? = service.mainApplicationPackage()) = FloatingCapsuleState(
        settings.capsuleEnabled(), pkg, service.packageName, service.isMainScreenLocked(), edge = dock,
    )

    private fun update() {
        if (closed || !settings.capsuleEnabled()) { if (window != null) hide(); return }
        val state = state()
        if (!FloatingCapsulePolicy.visible(state)) { if (window != null) hide(); return }
        if (capturing || usingVoice || dragging || SystemClock.uptimeMillis() < launchUntil) return
        val runtime = AgentRuntime.get(service).overlaySnapshot()
        val running = runtime.optBoolean("active")
        val learning = runtime.optBoolean("learning")
        val approval = !runtime.isNull("pendingApproval")
        val takeover = !runtime.isNull("pendingHandoff")
        val signal = FloatingCapsulePolicy.signal(state.copy(running = running, approvalPending = approval, takeoverPending = takeover))
        val step = runtime.optInt("step")
        val hasPanel = expanded || progress > 0f
        val next = listOf(hasPanel, dock, signal, if (hasPanel) step else null, if (hasPanel) approval else null,
            if (hasPanel) takeover else null, if (hasPanel) learning else null, ui.paper, screenWidth, screenHeight)
        if (signature == next && window != null) return
        val host = window ?: FrameLayout(service)
        val side = if (dock == CapsuleEdge.LEFT) Gravity.LEFT else Gravity.RIGHT
        val width = if (hasPanel) ui.dp(244).coerceAtMost(screenWidth) else size
        val pillTop = offsetY.coerceIn(0, (screenHeight - ui.dp(100)).coerceAtLeast(0))
        val panel = if (hasPanel) card(running, learning, approval, takeover, step) else null
        panel?.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(screenHeight, View.MeasureSpec.AT_MOST))
        val top = if (panel == null) pillTop else minOf(pillTop, (screenHeight - panel.measuredHeight - ui.dp(48)).coerceAtLeast(0))
        host.removeAllViews()
        panelView = panel
        if (panel != null) {
            panel.pivotX = CapsuleTransition.pivotX(width, dock)
            panel.pivotY = CapsuleTransition.pivotY(pillTop, top, size)
            host.addView(panel, FrameLayout.LayoutParams(width, -2))
        }
        pillView = pill(signal).also { pill ->
            host.addView(pill, FrameLayout.LayoutParams(size, size, Gravity.TOP or side).apply { topMargin = pillTop - top })
        }
        val params = ui.params(width, Gravity.TOP or side).apply { y = top }
        try {
            if (window == null) ui.windows.addView(host, params) else ui.windows.updateViewLayout(host, params)
            window = host
            layout = params
            signature = next
            drawFrame()
        } catch (_: Exception) { removeWindow() }
    }

    private fun drawFrame() {
        val remaining = 1f - progress
        panelView?.apply {
            alpha = progress
            scaleX = 1f - (1f - CapsuleTransition.MIN_SCALE) * remaining
            scaleY = scaleX
            translationX = ui.dp(6) * remaining * (if (dock == CapsuleEdge.LEFT) -1 else 1)
            importantForAccessibility = if (expanded) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        pillView?.apply {
            alpha = .91f * remaining
            visibility = if (expanded && remaining <= 0f) View.INVISIBLE else View.VISIBLE
            isClickable = !expanded
            importantForAccessibility = if (expanded) View.IMPORTANT_FOR_ACCESSIBILITY_NO else View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
    }

    private fun setExpanded(open: Boolean) {
        if (open == expanded) return
        clearTap()
        animator?.removeAllListeners()
        animator?.cancel()
        animator = null
        expanded = open
        update()
        if (window == null) return
        val target = if (open) 1f else 0f
        val durationMs = CapsuleTransition.duration(progress, open, animationsEnabled(service))
        if (durationMs == 0L) {
            progress = target
            drawFrame()
            update()
            return
        }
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

    private fun pill(signal: CapsuleSignal) = ui.label(if (signal == CapsuleSignal.IDLE) "◉" else "●", 21f).apply {
        gravity = Gravity.CENTER
        minimumHeight = size
        contentDescription = "Rurea 悬浮胶囊"
        isFocusable = true
        setTextColor(if (signal == CapsuleSignal.ATTENTION) ui.amber else ui.accent)
        background = ui.rounded(border = if (signal == CapsuleSignal.ATTENTION) ui.amber else ui.line)
        alpha = 0.91f
        setOnClickListener { expand() }
        setOnTouchListener(object : View.OnTouchListener {
            private var x = 0f
            private var y = 0f
            private var top = 0
            override fun onTouch(view: View, event: MotionEvent): Boolean {
                if (expanded) return false
                if (panelView != null) {
                    if (event.actionMasked == MotionEvent.ACTION_UP) expand()
                    return true
                }
                val lp = this@FloatingCapsuleController.layout ?: return false
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> { x = event.rawX; y = event.rawY; top = lp.y }
                    MotionEvent.ACTION_MOVE -> {
                        if (abs(event.rawX - x) > slop || abs(event.rawY - y) > slop) {
                            dragging = true
                            clearTap()
                        }
                        if (dragging) {
                            lp.gravity = Gravity.TOP or Gravity.LEFT
                            lp.x = (event.rawX.toInt() - size / 2).coerceIn(0, (screenWidth - size).coerceAtLeast(0))
                            lp.y = (top + (event.rawY - y).toInt()).coerceIn(0, (screenHeight - ui.dp(100)).coerceAtLeast(0))
                            runCatching { ui.windows.updateViewLayout(window, lp) }
                        }
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        if (dragging) {
                            dragging = false
                            dock = FloatingCapsulePolicy.dock(lp.x + size / 2f, screenWidth)
                            offsetY = lp.y
                            signature = emptyList()
                            update()
                        } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                            tap(event.eventTime)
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
            CapsuleTap.IGNORE -> Unit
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
        if (approval || takeover) addAction(ui.button(if (approval) "查看审批" else "打开接管入口") { open("attention") })
        addAction(ui.button(if (running) "快捷插话" else "写条消息") { open("compose") })
        addAction(voiceButton())
        if (running) addAction(ui.button("停止当前任务") { worker.execute { AgentRuntime.get(service).stop() } }, true)
        if (!running && !learning) addAction(ui.button("教 Rurea") { open("teach") })
        content.addView(View(service).apply { setBackgroundColor(ui.line) },
            LinearLayout.LayoutParams(-1, ui.dp(1)).apply { topMargin = ui.dp(8) })
        addAction(ui.button("关闭悬浮胶囊") {
            if (settings.setCapsuleEnabled(false)) hide() else explain("设置保存失败，请重试")
        }, true)
    }

    private fun voiceButton() = ui.button("按住说话") { open("compose") }.apply {
        setOnTouchListener(object : View.OnTouchListener {
            var startY = 0f
            var zone = 0
            var failed = false
            fun move(y: Float) {
                val rise = startY - y
                val next = when { rise >= ui.dp(136) -> 2; rise >= ui.dp(56) -> 1; else -> 0 }
                if (zone == next) return
                zone = next
                text = when (zone) { 2 -> "松开 取消"; 1 -> "松开 发送"; else -> "正在聆听" }
                setTextColor(if (zone == 2) ui.amber else ui.accent)
                performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            }
            override fun onTouch(view: View, event: MotionEvent): Boolean {
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        parent?.requestDisallowInterceptTouchEvent(true)
                        isPressed = true
                        usingVoice = true
                        failed = false
                        startY = event.rawY
                        zone = 0
                        text = "正在聆听"
                        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                        voice.start({ partial -> if (zone == 0) text = partial.take(34) }, { reason -> failed = true; explain(reason) })
                    }
                    MotionEvent.ACTION_MOVE -> if (!failed) move(event.rawY)
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        move(event.rawY)
                        parent?.requestDisallowInterceptTouchEvent(false)
                        isPressed = false
                        val send = zone == 1
                        if (event.actionMasked == MotionEvent.ACTION_CANCEL || zone == 2 || failed) {
                            voice.cancel()
                            usingVoice = false
                            text = "按住说话"
                        } else {
                            voice.stop { transcript ->
                                usingVoice = false
                                text = "按住说话"
                                if (transcript.isNotBlank() && window != null) open(if (send) "voice_send" else "voice_draft", transcript)
                            }
                        }
                    }
                }
                return true
            }
        })
    }

    private fun captureScreen() {
        val before = state()
        val pkg = before.foregroundPackage
        val blocked = FloatingCapsulePolicy.captureBlock(before, pkg !in settings.blockedPackages(), PhoneBridge.isSensitivePackage(pkg), true)
        if (blocked != null || pkg == null) { explainCaptureBlock(blocked); return }
        capturing = true
        val requestedAtRevision = service.windowRevision
        worker.execute {
            val outcome = runCatching {
                val screen = service.snapshot()
                val block = FloatingCapsulePolicy.captureBlock(before, pkg !in settings.blockedPackages(), screen.sensitive || screen.locked,
                    screen.error == null && !screen.truncated && screen.windowId >= 0 && screen.packageName == pkg &&
                        requestedAtRevision == service.windowRevision)
                if (block != null) return@runCatching block to null
                // Window-only verification rejects secure surfaces. The captured pixels are never attached.
                if (!service.verifyWindowCapture(screen.windowId)) {
                    return@runCatching FloatingCapsulePolicy.CaptureBlock.UNVERIFIED to null
                }
                val after = service.snapshot()
                if (after.sensitive || after.locked) return@runCatching FloatingCapsulePolicy.CaptureBlock.SENSITIVE to null
                val verified = after.error == null && !after.truncated && after.packageName == pkg && after.windowId == screen.windowId &&
                    requestedAtRevision == service.windowRevision && OutpostAccessibilityService.fingerprintOf(after) == OutpostAccessibilityService.fingerprintOf(screen)
                val text = screen.elements.asSequence().filter { !it.editable && !it.isPassword && !it.masked && !it.paymentTarget }
                    .flatMap { sequenceOf(it.text, it.description) }.map(String::trim)
                    .filter { it.isNotBlank() && DemonstrationDraftBuilder.safe(it) }.distinct().take(20).toList()
                if (!verified || text.isEmpty()) FloatingCapsulePolicy.CaptureBlock.UNVERIFIED to null
                else null to ("当前屏幕摘要 · "+pkg+"\n"+text.joinToString("\n"))
            }.getOrDefault(FloatingCapsulePolicy.CaptureBlock.UNVERIFIED to null)
            main.post {
                capturing = false
                if (closed) return@post
                val text = outcome.second
                val latest = FloatingCapsulePolicy.captureBlock(state(), pkg !in settings.blockedPackages(), false,
                    requestedAtRevision == service.windowRevision && service.mainApplicationPackage() == pkg)
                if (text == null || latest != null) explainCaptureBlock(outcome.first ?: latest) else open("screen", text, pkg)
                update()
            }
        }
    }

    private fun explainCaptureBlock(block: FloatingCapsulePolicy.CaptureBlock?) = explain(when (block) {
        FloatingCapsulePolicy.CaptureBlock.APP_ACCESS -> "此应用已在应用访问中禁用"
        FloatingCapsulePolicy.CaptureBlock.PAYMENT -> "支付或银行应用的屏幕无法添加"
        FloatingCapsulePolicy.CaptureBlock.SENSITIVE -> "当前屏幕包含敏感内容，无法添加"
        else -> "无法验证当前屏幕，未添加附件"
    })

    private fun open(route: String, text: String? = null, pkg: String? = null) {
        // Foreground accessibility events arrive after startActivity returns.
        launchUntil = SystemClock.uptimeMillis() + 1_000
        hide()
        RureaOverlayInbox.open(service, route, text, pkg)
    }

    private fun explain(text: String) {
        removeNotice()
        val message = ui.label(text).apply {
            gravity = Gravity.CENTER
            setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(10))
            setTextColor(ui.amber)
            background = ui.rounded(border = ui.amber)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val width = ui.dp(284).coerceAtMost((screenWidth - ui.dp(24)).coerceAtLeast(1))
        val params = ui.params(width, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            y = ui.dp(36)
        }
        runCatching { ui.windows.addView(message, params) }.onSuccess {
            notice = message
            main.postDelayed(dismissNotice, 3_500)
        }
    }

    private fun removeNotice() {
        main.removeCallbacks(dismissNotice)
        notice?.let { runCatching { ui.windows.removeViewImmediate(it) } }
        notice = null
    }

    private fun clearTap() { lastTap = null; tapPackage = null; main.removeCallbacks(singleTap) }
    private fun hide() { clearTap(); expanded = false; dragging = false; usingVoice = false; voice.cancel(); removeWindow(); removeNotice() }
    private fun removeWindow() {
        animator?.removeAllListeners()
        animator?.cancel()
        animator = null
        progress = 0f
        panelView = null
        pillView = null
        window?.let { runCatching { ui.windows.removeViewImmediate(it) } }
        window = null
        layout = null
        signature = emptyList()
    }
}
