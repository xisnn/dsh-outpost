package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import com.dshpocket.MainActivity
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.dshpocket.agent.background.BackgroundDisplayController
import org.json.JSONObject

/**
 * Native status capsule and bottom confirmation card. It is intentionally
 * independent of RN so the stop/handoff controls remain reachable while
 * another app is in front. It only works when the user granted overlay access.
 */
class AgentOverlayController(
    context: Context,
    private val runtime: AgentRuntime,
) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val windowManager = app.getSystemService(WindowManager::class.java)
    private var statusView: View? = null
    private var cardView: View? = null
    private var statusText: TextView? = null
    private var pauseButton: Button? = null
    private var cardTitle: TextView? = null
    private var cardBody: TextView? = null
    private var allowButton: Button? = null
    private var rejectButton: Button? = null
    private var retryApprovalButton: Button? = null
    private var resumeHandoffButton: Button? = null
    private var started = false
    private var destroyed = false
    private var lastSignature = ""
    private var renderedApprovalCallId: String? = null
    private var renderedApprovalDigest: String? = null

    private val tick = object : Runnable {
        override fun run() {
            if (destroyed) return
            update()
            main.postDelayed(this, 500)
        }
    }

    fun start() {
        if (started || destroyed) return
        if (!PhoneBridge.canDrawOverlays(app)) return
        started = true
        try {
            addStatus()
        } catch (_: Exception) {
            started = false
            return
        }
        main.post(tick)
    }

    fun destroy() {
        destroyed = true
        started = false
        main.removeCallbacks(tick)
        removeCard()
        removeStatus()
    }

    private fun update() {
        val snapshot = try {
            runtime.snapshot()
        } catch (_: Exception) {
            return
        }
        val phase = snapshot.optString("phase", "idle")
        val paused = snapshot.optBoolean("paused", false)
        val handoff = snapshot.optJSONObject("pendingHandoff")
        val approval = snapshot.optJSONObject("pendingApproval")
        val active = phase in setOf("queued", "preparing", "running", "waiting_user", "stopping")
        if (!active) {
            removeCard()
            removeStatus()
            return
        }
        if (statusView == null) {
            try {
                addStatus()
            } catch (_: Exception) {
                return
            }
        }
        statusText?.text = when {
            handoff != null -> "Rurea · 请接管手机"
            approval != null -> "Rurea · 等待确认"
            paused -> "Rurea · 已暂停"
            phase == "stopping" -> "Rurea · 停止中"
            else -> "Rurea · 运行中"
        }
        pauseButton?.text = if (paused) "继续" else "暂停"
        pauseButton?.isEnabled = handoff == null && approval == null
        if (approval != null) {
            showApprovalCard(approval)
        } else if (handoff != null) {
            showHandoffCard(handoff)
        } else {
            removeCard()
        }
    }

    private fun showApprovalCard(approval: JSONObject) {
        ensureCard()
        val backgroundLost = approval.optBoolean("backgroundLost", false)
        val callId = approval.optString("callId")
        val digest = approval.optString("digest")
        val expiresAt = approval.optLong("expiresAt", 0L)
        val now = System.currentTimeMillis()
        val remainingSec = if (expiresAt > 0L) ((expiresAt - now + 999L) / 1000L).coerceAtLeast(0L) else -1L
        val expired = expiresAt > 0L && now >= expiresAt
        renderedApprovalCallId = callId.takeIf { it.isNotBlank() }
        renderedApprovalDigest = digest.takeIf { it.isNotBlank() }
        // The digest belongs in the signature: a provider that reuses a call id
        // for a different call would otherwise leave the previous arguments on
        // screen while the buttons answer the new one.
        val signature = "approval:$callId:$digest:$backgroundLost:$expired:$remainingSec"
        if (signature != lastSignature) {
            val rawToolName = approval.optString("toolName")
            val humanTool = toolDisplayName(rawToolName)
            cardTitle?.text = "需要你确认 · $humanTool"
            val reason = approval.optString("reason")
            val args = approval.optJSONObject("arguments")?.toString().orEmpty()
            cardBody?.text = buildString {
                if (reason.isNotBlank()) append(reason).append('\n')
                if (args.isNotBlank() && args != "{}") {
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

    private fun showHandoffCard(handoff: JSONObject) {
        ensureCard()
        val signature = "handoff:${handoff.optString("reason")}"
        if (signature != lastSignature) {
            cardTitle?.text = "需要你接管手机"
            renderedApprovalCallId = null
            renderedApprovalDigest = null
            cardBody?.text = handoff.optString("reason").take(260)
            allowButton?.visibility = View.GONE
            rejectButton?.visibility = View.GONE
            retryApprovalButton?.visibility = View.GONE
            resumeHandoffButton?.visibility = View.VISIBLE
            lastSignature = signature
        }
    }

    private fun ensureCard() {
        if (cardView == null) {
            try {
                addCard()
            } catch (_: Exception) {
                // Overlay access can be revoked while a run is active.
            }
        }
    }

    private fun addStatus() {
        val root = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(7), dp(8), dp(7))
            background = roundedStroke(0xEE1A1A19.toInt(), 0xFF33332E.toInt(), 24)
            elevation = dp(6).toFloat()
        }
        statusText = TextView(app).apply {
            text = "Rurea · 运行中"
            setTextColor(0xFFF0EFEC.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
        }
        root.addView(statusText, LinearLayout.LayoutParams(0, WRAP, 1f))
        pauseButton = smallButton("暂停", 0xFF2B2B28.toInt(), 0xFFF0EFEC.toInt()) {
            val paused = runtime.snapshot().optBoolean("paused", false)
            if (paused) runtime.resume() else runtime.pause()
        }
        root.addView(pauseButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        root.addView(
            smallButton("停止", 0xFF3A1F1C.toInt(), 0xFFF28B82.toInt()) { runtime.stop() },
            LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(6) },
        )
        root.addView(
            smallButton("打开", 0xFF2A78D6.toInt(), Color.WHITE) { openApp() },
            LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(6) },
        )
        val params = overlayParams(Gravity.TOP or Gravity.CENTER_HORIZONTAL, dp(58))
        windowManager.addView(root, params)
        statusView = root
    }

    private fun addCard() {
        val root = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(14), dp(18), dp(14))
            background = roundedStroke(0xFF1A1A19.toInt(), 0xFF33332E.toInt(), 18)
            elevation = dp(8).toFloat()
        }
        cardTitle = TextView(app).apply {
            setTextColor(0xFFF0EFEC.toInt())
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
        }
        cardBody = TextView(app).apply {
            setTextColor(0xFFC3C2B7.toInt())
            textSize = 12f
            setLineSpacing(dp(2).toFloat(), 1f)
            setPadding(0, dp(6), 0, dp(12))
        }
        root.addView(cardTitle)
        root.addView(cardBody)
        val actions = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }
        allowButton = smallButton("允许一次", 0xFFC6613F.toInt(), Color.WHITE) {
            // Only answer the approval that was actually rendered on this
            // card; a new approval may have arrived since the tap. The digest
            // sent is the rendered one, so the runtime rejects the decision if
            // the pending call no longer matches what the user saw.
            val expected = renderedApprovalCallId
            val pending = runtime.snapshot().optJSONObject("pendingApproval")
            val callId = pending?.optString("callId").orEmpty()
            if (expected != null && callId == expected) {
                runtime.decide(callId, renderedApprovalDigest.orEmpty(), true)
            }
        }
        rejectButton = smallButton("拒绝", 0xFF2B2B28.toInt(), 0xFFF0EFEC.toInt()) {
            val expected = renderedApprovalCallId
            val pending = runtime.snapshot().optJSONObject("pendingApproval")
            val callId = pending?.optString("callId").orEmpty()
            if (expected != null && callId == expected) {
                runtime.decide(callId, renderedApprovalDigest.orEmpty(), false)
            }
        }
        retryApprovalButton = smallButton("重试后台屏", 0xFF2A78D6.toInt(), Color.WHITE) {
            BackgroundDisplayController.retryIfExists()
        }.apply { visibility = View.GONE }
        resumeHandoffButton = smallButton("已接管，继续", 0xFFC6613F.toInt(), Color.WHITE) {
            runtime.resumeHandoff()
        }
        actions.addView(retryApprovalButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(allowButton)
        actions.addView(rejectButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        actions.addView(resumeHandoffButton, LinearLayout.LayoutParams(WRAP, WRAP).apply { marginStart = dp(8) })
        root.addView(actions)
        val params = overlayParams(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL, dp(24)).apply {
            width = WindowManager.LayoutParams.MATCH_PARENT
        }
        windowManager.addView(root, params)
        cardView = root
    }

    private fun removeStatus() {
        statusView?.let {
            try { windowManager.removeView(it) } catch (_: Exception) { }
        }
        statusView = null
        statusText = null
        pauseButton = null
    }

    private fun removeCard() {
        cardView?.let {
            try { windowManager.removeView(it) } catch (_: Exception) { }
        }
        cardView = null
        cardTitle = null
        cardBody = null
        allowButton = null
        rejectButton = null
        retryApprovalButton = null
        resumeHandoffButton = null
        renderedApprovalCallId = null
        renderedApprovalDigest = null
        lastSignature = ""
    }

    private fun overlayParams(gravity: Int, y: Int, focusable: Boolean = false) = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        (if (focusable) 0 else WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply {
        this.gravity = gravity
        this.y = y
    }

    private fun smallButton(
        label: String,
        color: Int,
        textColor: Int = Color.WHITE,
        action: () -> Unit,
    ): Button =
        Button(app).apply {
            text = label
            textSize = 11f
            setTextColor(textColor)
            isAllCaps = false
            minWidth = 0
            minimumWidth = 0
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(11), dp(6), dp(11), dp(6))
            background = rounded(color, 12)
            setOnClickListener { action() }
        }

    private fun rounded(color: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            setColor(color)
            cornerRadius = dp(radiusDp).toFloat()
        }

    private fun roundedStroke(color: Int, strokeColor: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            setColor(color)
            setStroke(dp(1).coerceAtLeast(1), strokeColor)
            cornerRadius = dp(radiusDp).toFloat()
        }

    private fun toolDisplayName(toolName: String): String = when (toolName) {
        "phone_screen" -> "读取当前屏幕"
        "phone_apps" -> "查看已安装应用"
        "phone_open" -> "打开应用"
        "phone_tap" -> "点击屏幕元素"
        "phone_type" -> "输入文本"
        "phone_scroll" -> "滑动屏幕"
        "phone_key" -> "按键操作"
        "phone_handoff" -> "请求人工接管"
        "workspace_list" -> "列出工作区文件"
        "workspace_read" -> "读取工作区文件"
        "workspace_write" -> "写入工作区文件"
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

    private companion object {
        const val WRAP = LinearLayout.LayoutParams.WRAP_CONTENT
    }
}
