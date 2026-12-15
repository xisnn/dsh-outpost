package com.dshpocket.agent

import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Typeface
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import com.dshpocket.agent.core.CapsuleSource
import com.dshpocket.agent.core.CapsuleSourceGuard
import com.dshpocket.agent.core.CapsuleWindow
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.FloatingQuickCard
import com.dshpocket.agent.core.FloatingQuickCardKind
import com.dshpocket.agent.core.QuickCardTodo
import java.util.concurrent.Executors

internal class FloatingQuickCardOverlay(
    private val service: OutpostAccessibilityService,
    private val ui: AccessibilityOverlayUi,
    private val cardService: FloatingQuickCardService,
    private val onDismissed: () -> Unit,
) {
    private enum class Phase { HIDDEN, LOADING, RESULTS, ERROR }
    private val archiveWorker = Executors.newSingleThreadExecutor()
    private val reminders = AgentReminderStore(service)
    private var phase = Phase.HIDDEN
    private var window: FrameLayout? = null
    private var screens: List<CollectedScreen> = emptyList()
    private var sourceLabel = ""
    private var archiveRequestId = ""
    private var kind = FloatingQuickCardKind.SUMMARY
    private var result: FloatingQuickCard? = null
    private var error = ""
    private var sourceAvailable = true
    private val request = FloatingCardRequest<FloatingQuickCardService.Outcome>(
        service,
        onSourceChanged = { dismiss() },
        onSourceAvailabilityChanged = { available ->
            sourceAvailable = available
            if (phase == Phase.RESULTS) render()
        },
        onError = ::showError,
        onResult = ::showOutcome,
    )
    private var closed = false
    val isShowing get() = phase != Phase.HIDDEN && window != null
    val activeSource get() = request.source
    val sourceUnavailable get() = activeSource != null && !sourceAvailable

    fun inspectWindow(window: CapsuleWindow?) = request.inspectWindow(window)
    fun inspectSource(source: CapsuleSource?) = request.inspectSource(source)

    fun open(cardKind: FloatingQuickCardKind, batch: List<CollectedScreen>, source: CapsuleSourceGuard) {
        if (closed || batch.isEmpty()) return
        request.bind(source)
        sourceAvailable = true
        kind = cardKind; screens = batch.toList()
        sourceLabel = batch.lastOrNull()?.label.orEmpty()
        archiveRequestId = java.util.UUID.randomUUID().toString()
        result = null; error = ""; request()
    }

    fun dismiss(notify: Boolean = true) {
        request.dismiss()
        val shown = isShowing
        phase = Phase.HIDDEN; result = null
        window?.let { runCatching { ui.windows.removeViewImmediate(it) } }; window = null
        if (notify && shown && !closed) onDismissed()
    }

    fun close() { closed = true; dismiss(false); archiveWorker.shutdownNow() }

    private fun request() {
        request.start(onLoading = { phase = Phase.LOADING; render() }) { attempt, readSource, onComplete ->
            cardService.generate(kind, screens, attempt, readSource, onComplete)
        }
    }

    private fun showOutcome(outcome: FloatingQuickCardService.Outcome) {
        when (outcome) {
            is FloatingQuickCardService.Outcome.Success -> {
                val label = sourceLabel
                val requestId = archiveRequestId
                result = outcome.card; phase = Phase.RESULTS; render()
                archiveWorker.execute {
                    runCatching { AgentRuntime.get(service).archiveQuickInbox(outcome.card, label, requestId) }
                }
            }
            is FloatingQuickCardService.Outcome.Failure -> showError(outcome.message)
        }
    }

    private fun showError(message: String) {
        error = message; phase = Phase.ERROR; render()
    }

    private fun render() {
        if (closed || phase == Phase.HIDDEN) return
        val height = service.resources.displayMetrics.heightPixels
        val width = ui.dp(336).coerceAtMost(service.resources.displayMetrics.widthPixels - ui.dp(24))
        val host = window ?: object : FrameLayout(service) {
            override fun dispatchTouchEvent(event: MotionEvent): Boolean {
                if (event.actionMasked == MotionEvent.ACTION_OUTSIDE && isShowing) {
                    dismiss()
                    return true
                }
                return super.dispatchTouchEvent(event)
            }
        }
        host.removeAllViews()
        val card = ScrollView(service).apply {
            background = ui.rounded(fill = ui.paper, radius = 22, border = ui.line)
            elevation = ui.dp(8).toFloat(); isVerticalScrollBarEnabled = false
        }
        val content = LinearLayout(service).apply { orientation = LinearLayout.VERTICAL; setPadding(ui.dp(16), ui.dp(14), ui.dp(16), ui.dp(14)) }
        card.addView(content)
        content.addView(ui.readingLabel(kind.label, 20f).apply { setTextColor(ui.ink) })
        content.addView(ui.label("来源 · $sourceLabel · 成功后静默存入随手收集箱", 11.5f).apply {
            setTextColor(ui.secondaryInk); setPadding(0, ui.dp(5), 0, ui.dp(10))
        })
        when (phase) {
            Phase.LOADING -> {
                content.addView(ui.label("正在整理本次屏幕…", 15f).apply { setTextColor(ui.secondaryInk) })
                actions(content, "取消" to { dismiss() })
            }
            Phase.ERROR -> {
                content.addView(ui.label(error, 14f).apply { setTextColor(ui.danger) })
                actions(content, "重试" to { request() }, "收起" to { dismiss() })
            }
            Phase.RESULTS -> if (!sourceAvailable) {
                content.addView(ui.label("暂时无法确认原页面", 13f))
                actions(content, "收起" to { dismiss() })
            } else {
                val cardResult = result ?: return
                if (kind == FloatingQuickCardKind.SUMMARY) {
                    content.addView(ui.readingLabel(cardResult.title, 17f).apply { setTextColor(ui.ink) })
                    cardResult.points.forEach { content.addView(ui.readingLabel("• $it", 15f).apply { setTextColor(ui.ink); setPadding(0, ui.dp(8), 0, 0) }) }
                } else cardResult.todos.forEachIndexed { index, todo -> todoRow(content, index, todo) }
                actions(content, (if (kind == FloatingQuickCardKind.SUMMARY) "复制" else "复制清单") to { copy(cardResult.copyText()) }, "收起" to { dismiss() })
            }
            Phase.HIDDEN -> Unit
        }
        val maxHeight = (height * .64f).toInt()
        card.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(maxHeight, View.MeasureSpec.AT_MOST))
        host.addView(card, FrameLayout.LayoutParams(width, card.measuredHeight.coerceAtMost(maxHeight)))
        val params = ui.params(width, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { y = (height * .12f).toInt(); flags = flags or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH }
        runCatching { if (window == null) { ui.windows.addView(host, params); window = host } else ui.windows.updateViewLayout(host, params) }
            .onFailure { dismiss(false) }
    }

    private fun todoRow(content: LinearLayout, index: Int, todo: QuickCardTodo) {
        val row = LinearLayout(service).apply { orientation = LinearLayout.VERTICAL; setPadding(0, ui.dp(8), 0, ui.dp(6)) }
        row.addView(ui.label("• " + todo.title + todo.dueText?.let { "\n" + it }.orEmpty(), 14.5f).apply { setTextColor(ui.ink) })
        val reminderSeconds = todo.remindAfterSeconds?.takeIf { it in MIN_REMINDER_SECONDS..MAX_REMINDER_SECONDS }
        if (reminderSeconds != null) row.addView(ui.button("设提醒") {
            request.useSource {
                runCatching { reminders.schedule(todo.title, todo.dueText.orEmpty(), reminderSeconds) }
                    .onSuccess { toast("已设本机提醒") }
                    .onFailure { toast("提醒保存失败，请重试") }
            }
        }.apply { contentDescription = "为第 " + (index + 1) + " 条待办设提醒"; setTextColor(ui.accent) })
        content.addView(row)
    }

    private fun actions(content: LinearLayout, vararg actions: Pair<String, () -> Unit>) {
        val row = LinearLayout(service).apply { gravity = Gravity.END; setPadding(0, ui.dp(12), 0, 0) }
        actions.forEach { (label, action) -> row.addView(ui.button(label) { action() }.apply { setTextColor(ui.accent); contentDescription = label }) }
        content.addView(row)
    }

    private fun copy(text: String) {
        request.useSource {
            service.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(kind.label, text))
            toast("已复制")
        }
    }
    private fun toast(text: String) { Toast.makeText(service, text, Toast.LENGTH_SHORT).show() }

    private companion object {
        // 与 ReminderSchedulePolicy 的边界保持一致：UI 侧先拦一次，越界时间不渲染按钮。
        const val MIN_REMINDER_SECONDS = 5L
        const val MAX_REMINDER_SECONDS = 7L * 24L * 3600L
    }
}
