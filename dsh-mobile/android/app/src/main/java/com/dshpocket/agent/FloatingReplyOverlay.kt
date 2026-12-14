package com.dshpocket.agent

import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.view.accessibility.AccessibilityNodeInfo
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.dshpocket.agent.core.CapsuleOptics
import com.dshpocket.agent.core.CapsuleSource
import com.dshpocket.agent.core.CapsuleSourceGuard
import com.dshpocket.agent.core.CapsuleWindow
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.FloatingReplyResult
import com.dshpocket.agent.core.PeopleContextPolicy
import com.dshpocket.agent.core.PersonContextRecord
import com.dshpocket.agent.core.ReplyCandidate

/**
 * In-place 3-option floating reply overlay (Delivery 2).
 *
 * Floats directly above the active chat app without switching away to Rurea,
 * adapts to warm/light/dark + Rurea/Hotaru brand palettes, and uses the
 * stateless [FloatingReplyService] channel so main chat threads stay 100% clean.
 */
internal class FloatingReplyOverlay(
    private val service: OutpostAccessibilityService,
    private val ui: AccessibilityOverlayUi,
    private val replyService: FloatingReplyService,
    private val peopleStore: AgentPeopleStore,
    private val onAdopted: (
        candidate: ReplyCandidate,
        factSummary: String?,
        detectedName: String?,
        usedScreens: List<CollectedScreen>,
        source: CapsuleSourceGuard,
        editor: AccessibilityNodeInfo,
        recordObservation: () -> Unit,
    ) -> Unit,
    private val onCopy: (String) -> Unit,
    private val onDismissed: () -> Unit,
) {
    private enum class Phase { HIDDEN, LOADING, RESULTS, ERROR }

    private var window: FrameLayout? = null
    private var phase: Phase = Phase.HIDDEN
    private var screens: List<CollectedScreen> = emptyList()
    private var replyEditor: AccessibilityNodeInfo? = null
    private var detectedContactName: String? = null
    private var activePerson: PersonContextRecord? = null
    private var manualStyle = false
    private var result: FloatingReplyResult? = null
    private var errorMessage: String? = null
    private var pickerOpen: Boolean = false
    private var temporaryRelationship: String? = null
    private var regenerateSeed: Int = 0
    private var adopting = false
    private var sourceAvailable = true
    private val request = FloatingCardRequest<FloatingReplyService.Outcome>(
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

    val isShowing: Boolean get() = phase != Phase.HIDDEN && window != null
    val activeSource get() = request.source
    val sourceUnavailable get() = activeSource != null && !sourceAvailable

    fun inspectWindow(window: CapsuleWindow?) = request.inspectWindow(window)
    fun inspectSource(source: CapsuleSource?) = request.inspectSource(source)

    fun open(
        batch: List<CollectedScreen>,
        source: CapsuleSourceGuard,
        editor: AccessibilityNodeInfo?,
        contactName: String?,
    ) {
        if (closed || batch.isEmpty()) return
        request.bind(source)
        screens = batch.toList()
        replyEditor = editor
        detectedContactName = contactName
        activePerson = null
        manualStyle = false
        adopting = false
        sourceAvailable = true
        result = null
        errorMessage = null
        pickerOpen = false
        temporaryRelationship = null
        regenerateSeed = 0
        requestReplies()
    }

    fun dismiss(notify: Boolean = true) {
        request.dismiss()
        replyEditor = null
        adopting = false
        val wasShowing = phase != Phase.HIDDEN || window != null
        phase = Phase.HIDDEN
        pickerOpen = false
        result = null
        errorMessage = null
        removeWindow()
        if (notify && wasShowing && !closed) onDismissed()
    }

    fun close() {
        closed = true
        dismiss(notify = false)
    }

    private fun requestReplies() {
        if (closed || adopting) return
        request.start(onLoading = {
            phase = Phase.LOADING
            errorMessage = null
            render()
        }) { attempt, readSource, onComplete ->
            replyService.generate(
                person = activePerson,
                fallbackContactName = detectedContactName.takeUnless { manualStyle },
                styleOnly = manualStyle,
                screens = screens,
                regenerateSeed = regenerateSeed,
                temporaryRelationship = temporaryRelationship,
                attempt = attempt,
                readSource = readSource,
                onComplete = onComplete,
            )
        }
    }

    fun adoptionUnverified() {
        adopting = false
        replyEditor = null
        if (phase == Phase.RESULTS) render()
    }

    private fun showOutcome(outcome: FloatingReplyService.Outcome) {
        when (outcome) {
            is FloatingReplyService.Outcome.Success -> {
                activePerson = outcome.person
                result = outcome.result
                errorMessage = null
                phase = Phase.RESULTS
                render()
            }
            is FloatingReplyService.Outcome.Failure -> showError(outcome.message)
        }
    }

    private fun showError(message: String) {
        errorMessage = message
        phase = Phase.ERROR
        render()
    }

    private fun contactCapsuleLabel(): String {
        val person = activePerson
        val detected = detectedContactName.takeUnless { manualStyle }
        return when {
            temporaryRelationship != null ->
                "使用我的回话风格 · $temporaryRelationship ▾"
            person != null && person.relationship.isNotBlank() ->
                "当前：${person.displayName} · ${person.relationship} ▾"
            person != null ->
                "当前：${person.displayName} · 设关系 ▾"
            !detected.isNullOrBlank() ->
                "识别到：$detected · 使用我的回话风格 ▾"
            else ->
                "使用我的回话风格 · 选对象 ▾"
        }
    }

    private fun render() {
        if (closed || phase == Phase.HIDDEN) {
            removeWindow()
            return
        }
        val metrics = service.resources.displayMetrics
        val screenWidth = metrics.widthPixels
        val screenHeight = metrics.heightPixels
        val cardWidth = ui.dp(336).coerceAtMost((screenWidth - ui.dp(24)).coerceAtLeast(ui.dp(260)))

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
            elevation = ui.dp(8).toFloat()
            isVerticalScrollBarEnabled = false
        }
        val content = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
        }
        card.addView(content)

        // 1. Top row: Contact recognition capsule + Close button
        val topBar = LinearLayout(service).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val pillOptics = CapsuleOptics.compute(heightDp = 32, kind = CapsuleOptics.LayoutKind.TEXT_ONLY)
        val contactPill = ui.label(contactCapsuleLabel(), 12.5f).apply {
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ui.accent)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = ui.dp(34)
            setPadding(ui.dp(pillOptics.paddingStartDp), ui.dp(6), ui.dp(pillOptics.paddingEndDp), ui.dp(6))
            background = RippleDrawable(
                ColorStateList.valueOf((ui.accent and 0x00ffffff) or 0x33000000),
                ui.rounded(fill = ui.accentWash, radius = 17, border = Color.TRANSPARENT),
                null,
            )
            contentDescription = "聊天对象标签 · ${contactCapsuleLabel()}"
            isFocusable = true
            setOnClickListener {
                if (adopting) return@setOnClickListener
                pickerOpen = !pickerOpen
                render()
            }
        }
        topBar.addView(
            contactPill,
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = ui.dp(8) },
        )
        val closeTop = ui.label("收起", 13f).apply {
            setTextColor(ui.secondaryInk)
            gravity = Gravity.CENTER
            minimumHeight = ui.dp(36)
            setPadding(ui.dp(10), 0, ui.dp(6), 0)
            contentDescription = "收起拟回复浮层"
            isFocusable = true
            setOnClickListener { dismiss() }
        }
        topBar.addView(closeTop, LinearLayout.LayoutParams(-2, -2))
        content.addView(topBar)

        // 2. Inline Contact Switcher / Quick Relationship Picker
        if (pickerOpen) {
            content.addView(buildContactPicker(), LinearLayout.LayoutParams(-1, -2).apply {
                topMargin = ui.dp(10)
            })
        }

        // 3. Phase-specific body
        when (phase) {
            Phase.LOADING -> addLoadingSection(content)
            Phase.ERROR -> addErrorSection(content)
            Phase.RESULTS -> if (sourceAvailable) addResultsSection(content) else {
                content.addView(ui.label("暂时无法确认原页面", 13f))
            }
            Phase.HIDDEN -> Unit
        }

        val maxCardHeight = (screenHeight * 0.64f).toInt().coerceAtLeast(ui.dp(240))
        card.measure(
            View.MeasureSpec.makeMeasureSpec(cardWidth, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(maxCardHeight, View.MeasureSpec.AT_MOST),
        )
        val targetHeight = card.measuredHeight.coerceAtMost(maxCardHeight)
        host.addView(card, FrameLayout.LayoutParams(cardWidth, targetHeight))

        val params = ui.params(cardWidth, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
            y = (screenHeight * 0.12f).toInt().coerceAtLeast(ui.dp(56))
            flags = flags or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
        }
        try {
            if (window == null) {
                ui.windows.addView(host, params)
                window = host
            } else {
                ui.windows.updateViewLayout(host, params)
            }
        } catch (_: Exception) {
            dismiss(notify = false)
        }
    }

    private fun buildContactPicker(): View {
        val box = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            background = ui.rounded(fill = ui.cardSurface, radius = 14, border = ui.line)
            setPadding(ui.dp(10), ui.dp(10), ui.dp(10), ui.dp(10))
        }
        val targetName = activePerson?.displayName ?: detectedContactName.takeUnless { manualStyle }
        run {
            box.addView(ui.label(if (targetName.isNullOrBlank()) "使用我的回话风格 · 按临时关系重拟" else "为「$targetName」选择关系", 11.5f).apply {
                setTextColor(ui.secondaryInk)
            })
            val currentRel = activePerson?.relationship.orEmpty()
            for (rowItems in PeopleContextPolicy.PRESET_RELATIONSHIPS.chunked(3)) {
                val row = LinearLayout(service).apply { orientation = LinearLayout.HORIZONTAL }
                for (rel in rowItems) {
                    val selected = rel == currentRel
                    val chip = ui.label(rel, 12.5f).apply {
                        gravity = Gravity.CENTER
                        minimumHeight = ui.dp(34)
                        setPadding(ui.dp(8), ui.dp(6), ui.dp(8), ui.dp(6))
                        setTextColor(if (selected) ui.onAccent else ui.ink)
                        background = ui.rounded(
                            fill = if (selected) ui.accent else ui.paper,
                            radius = 12,
                            border = if (selected) ui.accent else ui.line,
                        )
                        contentDescription = "设关系为 $rel"
                        isFocusable = true
                        setOnClickListener {
                            temporaryRelationship = rel
                            pickerOpen = false
                            regenerateSeed += 1
                            requestReplies()
                        }
                    }
                    row.addView(
                        chip,
                        LinearLayout.LayoutParams(0, -2, 1f).apply {
                            topMargin = ui.dp(6)
                            marginEnd = ui.dp(6)
                        },
                    )
                }
                box.addView(row)
            }
        }

        val savedPeople = peopleStore.list().take(8)
        run {
            box.addView(ui.label("切换常聊对象", 11.5f).apply {
                setTextColor(ui.secondaryInk)
                setPadding(0, if (!targetName.isNullOrBlank()) ui.dp(10) else 0, 0, ui.dp(4))
            })
            val switchOptions = savedPeople.map { person ->
                val title = if (person.relationship.isNotBlank()) "${person.displayName} · ${person.relationship}" else person.displayName
                Pair<String, PersonContextRecord?>(title, person)
            } + listOf("通用回复" to null)
            for (pair in switchOptions.chunked(2)) {
                val row = LinearLayout(service).apply { orientation = LinearLayout.HORIZONTAL }
                for ((label, person) in pair) {
                    val selected = person?.id == activePerson?.id && (person != null || activePerson == null)
                    val chip = ui.label(label, 12f).apply {
                        gravity = Gravity.CENTER
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                        minimumHeight = ui.dp(34)
                        setPadding(ui.dp(8), ui.dp(6), ui.dp(8), ui.dp(6))
                        setTextColor(if (selected) ui.accent else ui.ink)
                        background = ui.rounded(
                            fill = if (selected) ui.accentWash else ui.paper,
                            radius = 12,
                            border = if (selected) ui.accent else ui.line,
                        )
                        contentDescription = "切换对象 $label"
                        isFocusable = true
                        setOnClickListener {
                            activePerson = person
                            temporaryRelationship = null
                            manualStyle = true
                            pickerOpen = false
                            regenerateSeed += 1
                            requestReplies()
                        }
                    }
                    row.addView(
                        chip,
                        LinearLayout.LayoutParams(0, -2, 1f).apply {
                            topMargin = ui.dp(6)
                            marginEnd = ui.dp(6)
                        },
                    )
                }
                if (pair.size == 1) {
                    row.addView(View(service), LinearLayout.LayoutParams(0, 1, 1f))
                }
                box.addView(row)
            }
        }
        box.addView(ui.button("管理风格与常聊对象") {
            RureaOverlayInbox.open(service, "people")
            dismiss()
        }.apply { setTextColor(ui.accent); contentDescription = "管理风格与常聊对象" })
        return box
    }

    private fun addLoadingSection(content: LinearLayout) {
        val statusBox = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            background = ui.rounded(fill = ui.cardSurface, radius = 16, border = ui.line)
            setPadding(ui.dp(14), ui.dp(16), ui.dp(14), ui.dp(16))
        }
        statusBox.addView(ui.label("正在构思 3 条回复…", 15f).apply {
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ui.ink)
        })
        val sub = activePerson?.let { "结合「${it.displayName}」的独立语境生成，不写入主对话" }
            ?: "独立轻通道生成，不写入主对话"
        statusBox.addView(ui.label(sub, 12f).apply {
            setTextColor(ui.secondaryInk)
            setPadding(0, ui.dp(6), 0, 0)
        })
        content.addView(statusBox, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(10) })

        val footer = LinearLayout(service).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }
        footer.addView(
            actionPill("取消", primary = false) { dismiss() }.apply {
                contentDescription = "取消生成回复"
            },
            LinearLayout.LayoutParams(-2, -2).apply { topMargin = ui.dp(10) },
        )
        content.addView(footer)
    }

    private fun addErrorSection(content: LinearLayout) {
        val box = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            background = ui.rounded(fill = ui.cardSurface, radius = 16, border = ui.amber)
            setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
        }
        box.addView(ui.label(errorMessage ?: "暂时没能生成候选回复，请重试", 13.5f).apply {
            setTextColor(ui.ink)
            setLineSpacing(ui.dp(3).toFloat(), 1f)
        })
        box.addView(ui.label("已保留本次截屏素材，可直接重试。", 11.5f).apply {
            setTextColor(ui.secondaryInk)
            setPadding(0, ui.dp(6), 0, 0)
        })
        content.addView(box, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(10) })

        val footer = LinearLayout(service).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }
        footer.addView(
            actionPill("收起", primary = false) { dismiss() }.apply {
                contentDescription = "收起错误提示"
            },
            LinearLayout.LayoutParams(-2, -2).apply {
                topMargin = ui.dp(10)
                marginEnd = ui.dp(8)
            },
        )
        footer.addView(
            actionPill("重试", primary = true) { requestReplies() }.apply {
                contentDescription = "重试生成回复"
            },
            LinearLayout.LayoutParams(-2, -2).apply { topMargin = ui.dp(10) },
        )
        content.addView(footer)
    }

    private fun addResultsSection(content: LinearLayout) {
        val current = result ?: return
        val availableEditor = replyEditor?.takeUnless { adopting }
        for ((index, candidate) in current.candidates.withIndex()) {
            val itemCard = LinearLayout(service).apply {
                orientation = LinearLayout.VERTICAL
                background = RippleDrawable(
                    ColorStateList.valueOf((ui.accent and 0x00ffffff) or 0x30000000),
                    ui.rounded(fill = ui.cardSurface, radius = 18, border = ui.line),
                    null,
                )
                setPadding(ui.dp(12), ui.dp(10), ui.dp(12), ui.dp(10))
                isFocusable = availableEditor != null
                contentDescription = "候选回复 ${index + 1} · ${candidate.tone} · ${candidate.text}"
                val editor = availableEditor
                if (editor != null) setOnClickListener { view ->
                    if (adopting) return@setOnClickListener
                    view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                    request.useSource { source ->
                        adopting = true
                        pickerOpen = false
                        val contactName = source.source.conversation?.title
                        render()
                        onAdopted(candidate, current.factSummary, contactName, screens, source, editor) {
                            if (contactName != null) {
                                val observedPerson = peopleStore.findByName(contactName)
                                peopleStore.recordStyleObservation(contactName, observedPerson?.relationship.orEmpty(), current)
                            }
                        }
                    }
                }
            }

            val metaRow = LinearLayout(service).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            val toneBadge = ui.label(candidate.tone, 11.5f).apply {
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(ui.accent)
                setPadding(ui.dp(8), ui.dp(3), ui.dp(8), ui.dp(3))
                background = ui.rounded(fill = ui.accentWash, radius = 10, border = Color.TRANSPARENT)
            }
            metaRow.addView(toneBadge, LinearLayout.LayoutParams(-2, -2))
            metaRow.addView(View(service), LinearLayout.LayoutParams(0, 1, 1f))
            if (availableEditor != null) metaRow.addView(ui.label("点选填入", 11f).apply {
                setTextColor(ui.secondaryInk)
            })
            if (!adopting) metaRow.addView(actionPill("复制", primary = false) {
                request.useSource { onCopy(candidate.text) }
            })
            itemCard.addView(metaRow)

            itemCard.addView(ui.readingLabel(candidate.text, 16f).apply {
                setTextColor(ui.ink)
                setPadding(0, ui.dp(8), 0, 0)
            })
            content.addView(itemCard, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(8) })
        }

        val footer = LinearLayout(service).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        footer.addView(
            actionPill("换一批", primary = true) {
                regenerateSeed += 1
                requestReplies()
            }.apply {
                isEnabled = !adopting
                contentDescription = "换一批候选回复"
            },
            LinearLayout.LayoutParams(-2, -2).apply { topMargin = ui.dp(10) },
        )
        footer.addView(View(service), LinearLayout.LayoutParams(0, 1, 1f))
        footer.addView(
            actionPill("收起", primary = false) { dismiss() }.apply {
                contentDescription = "收起候选回复"
            },
            LinearLayout.LayoutParams(-2, -2).apply { topMargin = ui.dp(10) },
        )
        content.addView(footer)
    }

    private fun actionPill(label: String, primary: Boolean, onClick: () -> Unit): TextView {
        val optics = CapsuleOptics.compute(heightDp = 38, kind = CapsuleOptics.LayoutKind.TEXT_ONLY)
        val fill = if (primary) ui.accentWash else ui.cardSurface
        val textColor = if (primary) ui.accent else ui.secondaryInk
        return ui.label(label, 13f).apply {
            if (primary) setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            minimumHeight = ui.dp(38)
            setPadding(ui.dp(optics.paddingStartDp), ui.dp(6), ui.dp(optics.paddingEndDp), ui.dp(6))
            setTextColor(textColor)
            background = RippleDrawable(
                ColorStateList.valueOf((ui.accent and 0x00ffffff) or 0x2E000000),
                ui.rounded(fill = fill, radius = 19, border = if (primary) Color.TRANSPARENT else ui.line),
                null,
            )
            isFocusable = true
            setOnClickListener { onClick() }
        }
    }

    private fun removeWindow() {
        window?.let { runCatching { ui.windows.removeViewImmediate(it) } }
        window = null
    }
}
