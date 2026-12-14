package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.dshpocket.MainActivity
import com.dshpocket.R
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.AgentTouchEvent
import com.dshpocket.agent.core.CapsuleOptics
import com.dshpocket.runtime.RuntimeSupervisor
import org.json.JSONObject

/**
 * Native Dynamic Island status capsule and bottom confirmation card.
 *
 * Intentionally independent of React Native so stop/pause/approval/handoff
 * controls remain visible and interactive when another app is in front, while
 * staying visually synchronized with Rurea's active theme (warm / light / dark).
 */
class AgentOverlayController(
    context: Context,
    private val host: AgentRuntime,
) {
    private var runtime = host
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val handoffWorker = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val handoffBusy = java.util.concurrent.atomic.AtomicBoolean()
    private var renderedHandoff: Pair<AgentRuntime, String>? = null
    private fun moveHandoff(action: (AgentRuntime, String) -> Unit) {
        val (owner, run) = renderedHandoff ?: return
        if (!handoffBusy.compareAndSet(false, true)) return
        handoffWorker.execute {
            try { action(owner, run) } catch (error: Exception) { android.util.Log.w("DshOverlay", "Handoff failed", error) }
            finally { handoffBusy.set(false) }
        }
    }
    private val windowManager = app.getSystemService(WindowManager::class.java)
    private var statusView: View? = null
    private var cardView: View? = null
    private var cardExiting = false
    private var statusHaloView: FrameLayout? = null
    private var statusDotView: View? = null
    private var statusText: TextView? = null
    private var pauseButton: Button? = null
    private var openButton: Button? = null
    private var cardTitle: TextView? = null
    private var cardBody: TextView? = null
    private var allowButton: Button? = null
    private var rejectButton: Button? = null
    private var retryApprovalButton: Button? = null
    private var resumeHandoffButton: Button? = null
    private var takeOverButton: Button? = null
    private var skipButton: Button? = null
    private var resetDisplayButton: Button? = null
    private var pauseToMainButton: Button? = null
    private var handBackButton: Button? = null
    private var finishedMyselfButton: Button? = null
    private var started = false
    private var destroyed = false
    private var renderedThemeMode = ""
    private var renderedInForeground: Boolean? = null
    private var pulseTick = 0
    private var lastSignature = ""
    private var renderedApprovalCallId: String? = null
    private var renderedApprovalDigest: String? = null
    private var renderedApprovalRun: String? = null
    private var touchView: View? = null

    init {
        activeTouchSink = { event -> showTouch(event) }
    }

    private fun showTouch(event: AgentTouchEvent) {
        if (!android.provider.Settings.canDrawOverlays(app)) return
        main.post {
            touchView?.let { runCatching { windowManager.removeView(it) } }
            val metrics = app.resources.displayMetrics
            val size = (28 * metrics.density).toInt()
            val view = View(app).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(0x22756497)
                    setStroke((1.5f * metrics.density).toInt(), 0xAA756497.toInt())
                }
            }
            val params = WindowManager.LayoutParams(size, size,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT)
            params.x = (event.x * metrics.widthPixels - size / 2).toInt()
            params.y = (event.y * metrics.heightPixels - size / 2).toInt()
            params.gravity = Gravity.TOP or Gravity.START
            runCatching {
                windowManager.addView(view, params)
                touchView = view
                view.animate().scaleX(2.1f).scaleY(2.1f).alpha(0f).setDuration(if (event.kind.name == "LONG_PRESS") 800 else 550)
                    .withEndAction { if (touchView == view) { touchView = null; runCatching { windowManager.removeView(view) } } }.start()
            }
        }
    }

    private data class OverlayPalette(
        val key: String,
        val capsuleSurface: Int,
        val cardSurface: Int,
        val stroke: Int,
        val text: Int,
        val textSecondary: Int,
        val textTertiary: Int,
        val brand: Int,
        val onBrand: Int,
        val brandWash: Int,
        val brandWashText: Int,
        val controlFill: Int,
        val controlText: Int,
        val dangerFill: Int,
        val dangerText: Int,
        val accent: Int,
        val onAccent: Int,
        val gold: Int,
        val goldHalo: Int,
        val warning: Int,
        val warningHalo: Int,
        val sakura: Int,
        val sakuraHalo: Int,
    )

    private val tick = object : Runnable {
        override fun run() {
            if (destroyed) return
            pulseTick = (pulseTick + 1) % 4
            update()
            main.postDelayed(this, 500)
        }
    }

    fun start() {
        if (started || destroyed) return
        if (!PhoneBridge.canDrawOverlays(app)) return
        started = true
        try {
            val palette = currentPalette()
            val inForeground = RuntimeSupervisor.isAppForeground()
            renderedThemeMode = palette.key
            renderedInForeground = inForeground
            // R26.3：前台不挂系统浮窗；退到后台后由 update() 立即浮出。
            if (!inForeground) addStatus(palette)
        } catch (_: Exception) {
            started = false
            return
        }
        main.post(tick)
    }

    fun destroy() {
        handoffWorker.shutdown()
        destroyed = true
        activeTouchSink = null
        started = false
        main.removeCallbacks(tick)
        removeCard()
        removeStatus()
    }

    private fun update() {
        val snapshot = try {
            runtime = host.attentionRun()
            runtime.overlaySnapshot()
        } catch (_: Exception) {
            return
        }
        val phase = snapshot.optString("phase", "idle")
        val paused = snapshot.optBoolean("paused", false)
        val handoff = snapshot.optJSONObject("pendingHandoff")
        val approval = snapshot.optJSONObject("pendingApproval")
        val active = phase in setOf("queued", "preparing", "running", "waiting_user", "stopping")
        if (!active) {
            renderedInForeground = null
            dismissCard()
            removeStatus()
            return
        }

        val palette = currentPalette()
        val inForeground = RuntimeSupervisor.isAppForeground()

        // R26.3：系统顶部悬浮状态胶囊「仅退到后台时显示」。
        // App 在前台时彻底不挂这个系统浮窗 —— 应用内已有居中标题与人物头像，
        // 绝不让它压住；切出应用到桌面 / 别的 App 时立即自动浮出，回前台及时隐藏。
        if (inForeground) {
            renderedInForeground = true
            removeCard()
            removeStatus()
            return
        }

        if (palette.key != renderedThemeMode || inForeground != renderedInForeground) {
            val themeChanged = palette.key != renderedThemeMode
            renderedThemeMode = palette.key
            renderedInForeground = inForeground
            val hadCard = cardView != null
            removeStatus()
            if (themeChanged) {
                removeCard()
            }
            try {
                addStatus(palette)
                if (themeChanged && hadCard) addCard(palette)
            } catch (_: Exception) {
                return
            }
        } else if (statusView == null) {
            try {
                addStatus(palette)
            } catch (_: Exception) {
                return
            }
        }

        val (stateLabel, dotColor, haloColor) = when {
            handoff != null -> Triple(
                if (handoff.optString("stage") == "handed_over") "等你处理完" else "请接管手机",
                palette.sakura,
                palette.sakuraHalo,
            )
            approval != null -> Triple("等待确认", palette.warning, palette.warningHalo)
            paused -> Triple("已暂停", palette.brandWashText, palette.brandWash)
            phase == "stopping" -> Triple("停止中", palette.textTertiary, palette.brandWash)
            else -> Triple("运行中", palette.gold, palette.goldHalo)
        }

        statusHaloView?.background = rounded(haloColor, 999)
        statusDotView?.background = rounded(dotColor, 999)
        val shouldPulse = animationsEnabled(app) && handoff == null && approval == null && !paused && phase != "stopping"
        statusHaloView?.alpha = if (shouldPulse && pulseTick % 2 == 1) 0.62f else 1f

        statusText?.text = buildCapsuleTitle(palette, stateLabel)
        pauseButton?.text = if (paused) "继续" else "暂停"
        val canTogglePause = handoff == null && approval == null
        pauseButton?.isEnabled = canTogglePause
        pauseButton?.alpha = if (canTogglePause) 1f else 0.42f

        // 走到这里一定是后台（前台已在上方提前返回），审批 / 接管卡片正常浮出。
        if (approval != null) {
            showApprovalCard(approval, palette, snapshot.optString("runId"))
        } else if (handoff != null) {
            showHandoffCard(handoff, palette, snapshot.optString("runId"))
        } else {
            dismissCard()
        }
    }

    private fun buildCapsuleTitle(palette: OverlayPalette, stateLabel: String): CharSequence {
        val sb = SpannableStringBuilder()
        val brandStart = 0
        // 品牌 / 用户自定义显示名：与前台常驻通知同源，切换品牌或改名后立即同步。
        sb.append(AgentService.displayName(app))
        sb.setSpan(StyleSpan(Typeface.BOLD), brandStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        sb.setSpan(ForegroundColorSpan(palette.text), brandStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)

        val sepStart = sb.length
        sb.append(" · ")
        sb.setSpan(ForegroundColorSpan(palette.textTertiary), sepStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)

        val stateStart = sb.length
        sb.append(stateLabel)
        sb.setSpan(ForegroundColorSpan(palette.textSecondary), stateStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return sb
    }

    private fun showApprovalCard(approval: JSONObject, palette: OverlayPalette, run: String) {
        ensureCard(palette)
        val backgroundLost = approval.optBoolean("backgroundLost", false)
        val callId = approval.optString("callId")
        val digest = approval.optString("digest")
        val expiresAt = approval.optLong("expiresAt", 0L)
        val now = System.currentTimeMillis()
        val remainingSec = if (expiresAt > 0L) ((expiresAt - now + 999L) / 1000L).coerceAtLeast(0L) else -1L
        val expired = expiresAt > 0L && now >= expiresAt
        renderedHandoff = null
        renderedApprovalRun = run
        renderedApprovalCallId = callId.takeIf { it.isNotBlank() }
        renderedApprovalDigest = digest.takeIf { it.isNotBlank() }
        // The digest belongs in the signature: a provider that reuses a call id
        // for a different call would otherwise leave the previous arguments on
        // screen while the buttons answer the new one.
        val signature = "approval:$run:$callId:$digest:$backgroundLost:$expired:$remainingSec:${palette.key}"
        if (signature != lastSignature) {
            val rawToolName = approval.optString("toolName")
            val humanTool = toolDisplayName(rawToolName)
            cardTitle?.text = "需要你确认 · $humanTool"
            val reason = approval.optString("reason")
            val arguments = approval.optJSONObject("arguments")
            val args = arguments?.toString().orEmpty()
            cardBody?.text = buildString {
                if (reason.isNotBlank()) append(reason).append('\n')
                val diff = approval.optJSONObject("fileDiff")
                if (diff != null) {
                    append(diff.optString("path"))
                    if (diff.has("added")) append("  +").append(diff.getInt("added")).append(" / −").append(diff.getInt("removed"))
                    val lines = diff.getJSONArray("lines")
                    for (index in 0 until minOf(lines.length(), 5)) {
                        val row = lines.getJSONObject(index)
                        append('\n').append(when (row.optString("kind")) { "add" -> "+ "; "del" -> "− "; else -> "  " }).append(row.optString("text").take(90))
                    }
                    if (diff.has("note") || lines.length() > 5) append("\n").append(diff.optString("note", "更多改动请打开 Rurea"))
                } else if (rawToolName == "phone_calendar_create" && arguments != null) {
                    val format = java.text.DateFormat.getDateTimeInstance()
                    append("标题：").append(arguments.optString("title")).append('\n')
                    append("开始：").append(format.format(java.util.Date(arguments.getLong("startMs")))).append('\n')
                    append("结束：").append(format.format(java.util.Date(arguments.getLong("endMs")))).append('\n')
                    append("地点：").append(arguments.optString("location").ifBlank { "未指定" })
                } else if (args.isNotBlank() && args != "{}") {
                    append(args.take(220))
                    if (args.length > 220) append("…")
                }
                if (digest.isNotBlank()) {
                    if (isNotEmpty()) append('\n')
                    append("校验摘要 ").append(digest.take(12)).append("…")
                }
                if (expired) {
                    append("\n审批已超时失效，本次操作不会执行。")
                } else if (remainingSec >= 0L) {
                    val mins = remainingSec / 60L
                    val secs = remainingSec % 60L
                    append("\n剩余 %d:%02d 后自动拒绝".format(mins, secs))
                }
                if (backgroundLost) append("\n后台屏已断开，允许后不会执行工具。")
            }
            allowButton?.visibility = View.VISIBLE
            rejectButton?.visibility = View.VISIBLE
            retryApprovalButton?.visibility = if (backgroundLost) View.VISIBLE else View.GONE
            resumeHandoffButton?.visibility = View.GONE
            takeOverButton?.visibility = View.GONE
            skipButton?.visibility = View.GONE
            resetDisplayButton?.visibility = View.GONE
            pauseToMainButton?.visibility = View.GONE
            handBackButton?.visibility = View.GONE
            finishedMyselfButton?.visibility = View.GONE
            lastSignature = signature
        }
        // Also update on every poll in case the display state or TTL changed
        // without changing the approval call id.
        val allowDisabled = backgroundLost || expired
        allowButton?.isEnabled = !allowDisabled
        allowButton?.alpha = if (allowDisabled) 0.5f else 1f
        allowButton?.contentDescription = when {
            expired -> "允许一次，审批已超时失效，已禁用"
            backgroundLost -> "允许一次，后台屏已断开，已禁用"
            else -> null
        }
        retryApprovalButton?.visibility = if (backgroundLost) View.VISIBLE else View.GONE
    }

    private fun showHandoffCard(handoff: JSONObject, palette: OverlayPalette, run: String) {
        ensureCard(palette)
        renderedHandoff = runtime to run
        val background = handoff.optBoolean("background", false)
        val stage = handoff.optString("stage", "waiting")
        val problem = handoff.optString("problem", "")
        val moveSupported = handoff.optBoolean("moveSupported", true)
        val handedOver = background && stage == "handed_over"
        val signature = "handoff:$run:" + handoff.optString("reason") + ":" + background + ":" + stage + ":" + problem + ":" + palette.key
        if (signature != lastSignature) {
            renderedApprovalCallId = null
            renderedApprovalDigest = null
            allowButton?.visibility = View.GONE
            rejectButton?.visibility = View.GONE
            retryApprovalButton?.visibility = View.GONE
            cardTitle?.text = if (handedOver) "目标 App 已搬到主屏" else "需要你接管手机"
            val reason = handoff.optString("reason").take(260)
            val problemLine = when (problem) {
                "MOVE_TO_MAIN_UNSUPPORTED" -> "\n此系统不支持跨屏搬运。可「暂停副屏去主屏处理」或「重置副屏」。"
                "MOVE_TO_MAIN_FAILED" -> "\n搬到主屏失败，可重试「我来处理」或「重置副屏」。"
                "MOVE_BACK_FAILED" -> "\n搬回副屏失败，可重试「处理好了」或点「我自己做完了」。"
                "TASK_GONE" -> "\n目标任务已不在，可直接继续或重置副屏。"
                else -> ""
            }
            cardBody?.text = if (handedOver) {
                "请在主屏亲自操作目标 App，完成后点「处理好了」搬回副屏续跑。\n" + reason + problemLine
            } else {
                reason + problemLine + if (background) "\n点「我来处理」把副屏任务搬到主屏亲自操作。" else ""
            }
            resumeHandoffButton?.visibility = if (!background) View.VISIBLE else View.GONE
            takeOverButton?.visibility = if (background && !handedOver) View.VISIBLE else View.GONE
            skipButton?.visibility = if (background && !handedOver) View.VISIBLE else View.GONE
            resetDisplayButton?.visibility = if (background && !handedOver) View.VISIBLE else View.GONE
            pauseToMainButton?.visibility =
                if (background && !handedOver && (!moveSupported || problem == "MOVE_TO_MAIN_UNSUPPORTED")) View.VISIBLE else View.GONE
            handBackButton?.visibility = if (handedOver) View.VISIBLE else View.GONE
            finishedMyselfButton?.visibility = if (handedOver) View.VISIBLE else View.GONE
            lastSignature = signature
        }
    }

    private fun ensureCard(palette: OverlayPalette) {
        if (cardExiting) cardView?.let { showCard(it, fresh = false) }
        if (cardView == null) {
            try {
                addCard(palette)
            } catch (_: Exception) {
                // Overlay access can be revoked while a run is active.
            }
        }
    }

    /**
     * 挂载系统顶部悬浮状态胶囊。
     *
     * R26.3 起只在 App 退到后台 / 别的 App 时调用（前台由 update() 提前返回，
     * 绝不挂这个系统浮窗）。因此这里固定是后台形态：完整暂停 / 停止 / 打开三键。
     */
    private fun addStatus(palette: OverlayPalette) {
        // Dynamic Island concentric geometry: H = 36dp outer pill, 20dp left orb -> 8dp concentric inset,
        // 24dp right inner pill buttons -> 6dp concentric trailing inset.
        val capsule = CapsuleOptics.compute(
            heightDp = 36,
            kind = CapsuleOptics.LayoutKind.BOTH,
            leadingSlot = CapsuleOptics.EndSlot.CIRCLE,
            leadingSizeDp = 20,
            trailingSlot = CapsuleOptics.EndSlot.CIRCLE,
            trailingSizeDp = 24,
        )
        val root = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(capsule.heightDp)
            setPadding(dp(capsule.paddingStartDp), dp(6), dp(capsule.paddingEndDp), dp(6))
            background = roundedStroke(palette.capsuleSurface, palette.stroke, 999)
            elevation = dp(10).toFloat()
        }

        // Left Dynamic Island brand status orb + title (tap to return to Rurea)
        val brandSection = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, dp(capsule.gapDp), 0)
            setOnClickListener { openApp() }
        }
        val haloRadius = (capsule.leadingInnerRadiusDp ?: 10f).toInt().coerceAtLeast(1)
        val halo = FrameLayout(app).apply {
            background = rounded(palette.goldHalo, haloRadius)
        }
        val dot = View(app).apply {
            background = rounded(palette.gold, 999)
        }
        halo.addView(
            dot,
            FrameLayout.LayoutParams(dp(7), dp(7), Gravity.CENTER),
        )
        statusHaloView = halo
        statusDotView = dot
        brandSection.addView(halo, LinearLayout.LayoutParams(dp(20), dp(20)))

        statusText = TextView(app).apply {
            text = buildCapsuleTitle(palette, "运行中")
            textSize = 12f
            typeface = Typeface.SERIF
            includeFontPadding = false
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(capsule.gapDp), 0, 0, 0)
        }
        brandSection.addView(statusText, LinearLayout.LayoutParams(WRAP, WRAP))
        root.addView(brandSection, LinearLayout.LayoutParams(WRAP, WRAP))

        pauseButton = smallButton("暂停", palette.controlFill, palette.controlText, compact = true) {
            val paused = runtime.snapshot().optBoolean("paused", false)
            if (paused) runtime.resume() else runtime.pause()
        }
        root.addView(pauseButton, LinearLayout.LayoutParams(WRAP, dp(24)).apply { marginStart = dp(4) })
        root.addView(
            smallButton("停止", palette.dangerFill, palette.dangerText, compact = true) { runtime.stop() },
            LinearLayout.LayoutParams(WRAP, dp(24)).apply { marginStart = dp(5) },
        )
        openButton = smallButton("打开", palette.brand, palette.onBrand, compact = true) { openApp() }
        root.addView(
            openButton,
            LinearLayout.LayoutParams(WRAP, dp(24)).apply { marginStart = dp(5) },
        )

        val topInset = statusBarHeightPx() + dp(8)
        val params = overlayParams(
            Gravity.TOP or Gravity.CENTER_HORIZONTAL,
            topInset,
            x = 0,
        )
        windowManager.addView(root, params)
        statusView = root
    }

    private fun addCard(palette: OverlayPalette) {
        val outer = FrameLayout(app).apply {
            setPadding(dp(14), dp(4), dp(14), dp(6))
        }
        val card = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(15), dp(18), dp(15))
            background = roundedStroke(palette.cardSurface, palette.stroke, 22)
            elevation = dp(12).toFloat()
        }

        val headerRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val badge = TextView(app).apply {
            text = "✦"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(palette.brand)
            background = rounded(palette.brandWash, 999)
        }
        headerRow.addView(badge, LinearLayout.LayoutParams(dp(24), dp(24)))

        cardTitle = TextView(app).apply {
            setTextColor(palette.text)
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(8), 0, 0, 0)
        }
        headerRow.addView(cardTitle, LinearLayout.LayoutParams(0, WRAP, 1f))

        cardBody = TextView(app).apply {
            setTextColor(palette.textSecondary)
            textSize = 12f
            setLineSpacing(dp(2).toFloat(), 1f)
            setPadding(0, dp(8), 0, dp(14))
        }
        card.addView(headerRow)
        card.addView(cardBody)

        val actions = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }
        allowButton = smallButton("允许一次", palette.brand, palette.onBrand) {
            // Only answer the approval that was actually rendered on this
            // card; a new approval may have arrived since the tap. The digest
            // sent is the rendered one, so the runtime rejects the decision if
            // the pending call no longer matches what the user saw.
            val expected = renderedApprovalCallId
            val pending = runtime.snapshot().optJSONObject("pendingApproval")
            val callId = pending?.optString("callId").orEmpty()
            if (expected != null && callId == expected) {
                if (runtime.decide(callId, renderedApprovalDigest.orEmpty(), true, renderedApprovalRun).optBoolean("ok", true)) dismissCard()
            }
        }
        rejectButton = smallButton("拒绝", palette.controlFill, palette.controlText) {
            val expected = renderedApprovalCallId
            val pending = runtime.snapshot().optJSONObject("pendingApproval")
            val callId = pending?.optString("callId").orEmpty()
            if (expected != null && callId == expected) {
                if (runtime.decide(callId, renderedApprovalDigest.orEmpty(), false, renderedApprovalRun).optBoolean("ok", true)) dismissCard()
            }
        }
        retryApprovalButton = smallButton("重试后台屏", palette.accent, palette.onAccent) {
            BackgroundDisplayController.retryIfExists()
        }.apply { visibility = View.GONE }
        resumeHandoffButton = smallButton("已接管，继续", palette.brand, palette.onBrand) {
            moveHandoff { owner, run -> owner.resumeHandoff(run) }
        }
        takeOverButton = smallButton("我来处理", palette.brand, palette.onBrand) {
            moveHandoff { owner, run -> owner.handoffTakeOver(run) }
        }.apply { visibility = View.GONE }
        skipButton = smallButton("跳过", palette.controlFill, palette.controlText) {
            moveHandoff { owner, run -> owner.handoffSkip(run) }
        }.apply { visibility = View.GONE }
        resetDisplayButton = smallButton("重置副屏", palette.accent, palette.onAccent) {
            moveHandoff { owner, run -> owner.handoffResetDisplay(run) }
        }.apply { visibility = View.GONE }
        pauseToMainButton = smallButton("暂停副屏去主屏", palette.accent, palette.onAccent) {
            moveHandoff { owner, run -> owner.handoffPauseToMain(run) }
        }.apply { visibility = View.GONE }
        handBackButton = smallButton("处理好了", palette.brand, palette.onBrand) {
            moveHandoff { owner, run -> owner.handoffHandBack(run) }
        }.apply { visibility = View.GONE }
        finishedMyselfButton = smallButton("我自己做完了", palette.controlFill, palette.controlText) {
            moveHandoff { owner, run -> owner.handoffFinishedMyself(run) }
        }.apply { visibility = View.GONE }
        actions.addView(retryApprovalButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(allowButton)
        actions.addView(rejectButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(resumeHandoffButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(takeOverButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(skipButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(resetDisplayButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(pauseToMainButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(handBackButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(finishedMyselfButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        card.addView(actions)

        outer.addView(card, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, WRAP))
        val params = overlayParams(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL, dp(20)).apply {
            width = WindowManager.LayoutParams.MATCH_PARENT
        }
        windowManager.addView(outer, params)
        cardView = outer
        showCard(outer, fresh = true)
    }

    private fun removeStatus() {
        statusView?.let { detachOverlayView(it) }
        statusView = null
        statusHaloView = null
        statusDotView = null
        statusText = null
        pauseButton = null
        openButton = null
    }

    private fun showCard(view: View, fresh: Boolean) {
        cardExiting = false
        view.animate().cancel()
        view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        if (!animationsEnabled(app)) { view.alpha = 1f; view.translationY = 0f; return }
        if (fresh) { view.alpha = 0f; view.translationY = dp(18).toFloat() }
        view.animate().alpha(1f).translationY(0f).setInterpolator(continuityCurve).setDuration(280).start()
    }

    private fun dismissCard() {
        val view = cardView ?: return
        if (!animationsEnabled(app)) { removeCard(); return }
        if (cardExiting) return
        cardExiting = true
        renderedHandoff = null
        renderedApprovalCallId = null
        renderedApprovalDigest = null
        view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        view.animate().cancel()
        view.animate().alpha(0f).translationY(dp(18).toFloat()).setDuration(180).setInterpolator(continuityCurve)
            .withEndAction { if (cardExiting && cardView === view) removeCard() }.start()
    }

    private fun removeCard() {
        cardExiting = false
        cardView?.animate()?.cancel()
        cardView?.let { detachOverlayView(it) }
        cardView = null
        cardTitle = null
        cardBody = null
        allowButton = null
        rejectButton = null
        retryApprovalButton = null
        resumeHandoffButton = null
        takeOverButton = null
        skipButton = null
        resetDisplayButton = null
        pauseToMainButton = null
        handBackButton = null
        finishedMyselfButton = null
        renderedHandoff = null
        renderedApprovalCallId = null
        renderedApprovalDigest = null
        lastSignature = ""
    }

    private fun detachOverlayView(view: View) {
        view.visibility = View.GONE
        try {
            windowManager.removeViewImmediate(view)
        } catch (_: Exception) {
            try {
                windowManager.removeView(view)
            } catch (_: Exception) {
            }
        }
    }

    private fun overlayParams(
        gravity: Int,
        y: Int,
        x: Int = 0,
        focusable: Boolean = false,
    ) = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        (if (focusable) 0 else WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply {
        this.gravity = gravity
        this.x = x
        this.y = y
        this.windowAnimations = R.style.RureaOverlayNoAnimation
    }

    private fun smallButton(
        label: String,
        color: Int,
        textColor: Int = Color.WHITE,
        compact: Boolean = false,
        action: () -> Unit,
    ): Button {
        val heightDp = if (compact) 24 else 32
        val optics = CapsuleOptics.compute(heightDp = heightDp, kind = CapsuleOptics.LayoutKind.TEXT_ONLY)
        return Button(app).apply {
            text = label
            textSize = if (compact) 11f else 12f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(textColor)
            includeFontPadding = false
            gravity = Gravity.CENTER
            isAllCaps = false
            stateListAnimator = null
            elevation = 0f
            minWidth = 0
            minimumWidth = 0
            minHeight = dp(heightDp)
            minimumHeight = dp(heightDp)
            setPadding(dp(optics.paddingStartDp), 0, dp(optics.paddingEndDp), 0)
            background = rounded(color, 999)
            setOnClickListener { action() }
        }
    }

    private fun rounded(color: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            setColor(color)
            cornerRadius = dp(radiusDp).toFloat()
        }

    private fun roundedStroke(color: Int, strokeColor: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            setColor(color)
            setStroke(1, strokeColor)
            cornerRadius = dp(radiusDp).toFloat()
        }

    private fun currentPalette(): OverlayPalette = when (resolveThemeMode(app)) {
        "dark" -> DARK_PALETTE
        "light" -> LIGHT_PALETTE
        else -> WARM_PALETTE
    }

    private fun statusBarHeightPx(): Int {
        val resId = app.resources.getIdentifier("status_bar_height", "dimen", "android")
        if (resId > 0) {
            val px = app.resources.getDimensionPixelSize(resId)
            if (px > 0) return px
        }
        return dp(32)
    }

    private fun toolDisplayName(toolName: String): String = when (toolName) {
        "phone_calendar_create" -> "创建日程"
        "phone_screen" -> "读取当前屏幕"
        "phone_screenshot" -> "截取当前屏幕"
        "phone_apps" -> "查看已安装应用"
        "phone_open" -> "打开应用"
        "phone_tap" -> "点击屏幕元素"
        "phone_tap_xy" -> "坐标点击屏幕"
        "phone_gesture" -> "长按或拖拽"
        "phone_wait_for" -> "等待屏幕或新文件"
        "phone_type" -> "输入文本"
        "phone_scroll" -> "滑动屏幕"
        "phone_key" -> "按键操作"
        "phone_handoff" -> "请求人工接管"
        "workspace_list" -> "列出工作区文件"
        "workspace_read" -> "读取工作区文件"
        "workspace_write" -> "写入工作区文件"
        "workspace_append" -> "追加工作区笔记"
        "workspace_export_public" -> "导出文档到下载目录"
        "workspace_export_media" -> "导出到系统媒体库"
        "media_latest_output" -> "查找或导入外部应用新文件"
        "phone_device_info" -> "读取手机状态"
        "phone_clipboard_read" -> "读取剪贴板"
        "phone_clipboard_write" -> "写入剪贴板"
        "phone_open_url" -> "打开链接"
        "phone_share" -> "系统分享"
        "phone_share_file" -> "分享工作区文件"
        "phone_remind" -> "设定本地提醒"
        "memory_search" -> "检索本机记忆"
        "memory_save" -> "保存本机记忆"
        "web_search" -> "联网搜索"
        "web_fetch" -> "读取网页正文"
        else -> if (toolName.startsWith("mcp__")) {
            val parts = toolName.split("__", limit = 3)
            val remoteName = parts.getOrNull(2)?.takeIf { it.isNotBlank() } ?: toolName
            "远端工具 · $remoteName"
        } else {
            toolName.ifBlank { "手机操作" }
        }
    }

    private fun openApp() {
        val intent = Intent(app, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        try {
            app.startActivity(intent)
        } catch (_: Exception) {
        }
    }

    private fun dp(value: Int): Int =
        (value * app.resources.displayMetrics.density).toInt()

    companion object {
        private const val WRAP = LinearLayout.LayoutParams.WRAP_CONTENT
        private const val PREFS_NAME = "rurea_overlay_theme"
        private const val KEY_THEME_MODE = "theme_mode"

        // Aligned 1:1 with src/design/tokens.ts (warmPalette / lightPalette / darkPalette)
        private val WARM_PALETTE = OverlayPalette(
            key = "warm",
            capsuleSurface = 0xF7FCF9F8.toInt(),
            cardSurface = 0xFAFCF9F8.toInt(),
            stroke = 0x33756497,
            text = 0xFF282334.toInt(),
            textSecondary = 0xFF5A526A.toInt(),
            textTertiary = 0xFF635B73.toInt(),
            brand = 0xFF756497.toInt(),
            onBrand = Color.WHITE,
            brandWash = 0x1A756497,
            brandWashText = 0xFF58477A.toInt(),
            controlFill = 0xFFF0E8EE.toInt(),
            controlText = 0xFF282334.toInt(),
            dangerFill = 0x1FA63E52,
            dangerText = 0xFFA63E52.toInt(),
            accent = 0xFF4E6B9E.toInt(),
            onAccent = Color.WHITE,
            gold = 0xFFB68042.toInt(),
            goldHalo = 0x2EB68042,
            warning = 0xFF8F5B1B.toInt(),
            warningHalo = 0x2E8F5B1B,
            sakura = 0xFFBC5F7C.toInt(),
            sakuraHalo = 0x2EBC5F7C,
        )

        private val LIGHT_PALETTE = OverlayPalette(
            key = "light",
            capsuleSurface = 0xF7FFFFFF.toInt(),
            cardSurface = 0xFAFFFFFF.toInt(),
            stroke = 0x26443A56,
            text = 0xFF231F2D.toInt(),
            textSecondary = 0xFF585168.toInt(),
            textTertiary = 0xFF635B73.toInt(),
            brand = 0xFF756497.toInt(),
            onBrand = Color.WHITE,
            brandWash = 0x1A756497,
            brandWashText = 0xFF58477A.toInt(),
            controlFill = 0xFFF1EDF6.toInt(),
            controlText = 0xFF231F2D.toInt(),
            dangerFill = 0x1CA63E52,
            dangerText = 0xFFA63E52.toInt(),
            accent = 0xFF4A689E.toInt(),
            onAccent = Color.WHITE,
            gold = 0xFFB68042.toInt(),
            goldHalo = 0x29B68042,
            warning = 0xFF8F5B1B.toInt(),
            warningHalo = 0x298F5B1B,
            sakura = 0xFFBC5F7C.toInt(),
            sakuraHalo = 0x29BC5F7C,
        )

        private val DARK_PALETTE = OverlayPalette(
            key = "dark",
            capsuleSurface = 0xF21F1C2A.toInt(),
            cardSurface = 0xF71F1C2A.toInt(),
            stroke = 0x33A496C4,
            text = 0xFFEFEBF5.toInt(),
            textSecondary = 0xFFC2BBD0.toInt(),
            textTertiary = 0xFF9F98B0.toInt(),
            brand = 0xFFA496C4.toInt(),
            onBrand = 0xFF14121B.toInt(),
            brandWash = 0x2EA496C4,
            brandWashText = 0xFFCBC0E6.toInt(),
            controlFill = 0xFF2F2B3E.toInt(),
            controlText = 0xFFEFEBF5.toInt(),
            dangerFill = 0x2EEC9CB0,
            dangerText = 0xFFEC9CB0.toInt(),
            accent = 0xFF94B3E6.toInt(),
            onAccent = 0xFF111522.toInt(),
            gold = 0xFFF7D291.toInt(),
            goldHalo = 0x33F7D291,
            warning = 0xFFE5B56E.toInt(),
            warningHalo = 0x33E5B56E,
            sakura = 0xFFFFA8C0.toInt(),
            sakuraHalo = 0x33FFA8C0,
        )

        fun saveThemeMode(context: Context, mode: String) {
            val normalized = when (mode.trim().lowercase()) {
                "light", "warm", "dark", "system" -> mode.trim().lowercase()
                else -> "warm"
            }
            context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_THEME_MODE, normalized)
                .apply()
        }

        @JvmStatic fun showTouchFeedback(event: AgentTouchEvent) {
            // Native main-screen firefly feedback is installed with the controller.
            activeTouchSink?.invoke(event)
        }

        @Volatile private var activeTouchSink: ((AgentTouchEvent) -> Unit)? = null

        fun resolveThemeMode(context: Context): String {
            val stored = context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_THEME_MODE, "warm") ?: "warm"
            return when (stored) {
                "dark" -> "dark"
                "light" -> "light"
                "system" -> {
                    val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
                        Configuration.UI_MODE_NIGHT_YES
                    if (night) "dark" else "light"
                }
                else -> "warm"
            }
        }
    }
}
