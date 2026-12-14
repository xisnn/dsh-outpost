package com.dshpocket.agent.background

import android.app.Activity
import android.content.Context
import android.database.ContentObserver
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputFilter
import android.text.InputType
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams as WindowParams
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import com.dshpocket.agent.OutpostAccessibilityService
import com.dshpocket.agent.core.WirelessPairingDialog

/**
 * Floating Wireless Debugging pairing card.
 * Only touches our own window; accessibility access is strictly read-only on com.android.settings.
 */
internal class BackgroundPairingOverlay(
    hostContext: Context,
    private val guide: BackgroundDisplayController,
    internal val windowType: Int = WindowParams.TYPE_APPLICATION_OVERLAY,
) : LinearLayout(
    if (hostContext is Activity) hostContext else ContextThemeWrapper(hostContext, android.R.style.Theme_DeviceDefault_Light),
) {
    private val activity = hostContext as? Activity
    private val manager = hostContext.getSystemService(WindowManager::class.java)!!
    private val ime = context.getSystemService(InputMethodManager::class.java)!!
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ink = 0xFF392F49.toInt()
    private val accent = 0xFF70529C.toInt()
    private val hint = label(13, ink)
    private val fields = LinearLayout(context)
    private val code = number("6 位配对码", 6)
    private val port = number("端口可选", 5)
    private val toggle = label(13, accent)
    private var discovered = -1
    private var prefilled: String? = null
    private var prefilledPort: String? = null
    private var pendingInputTarget: EditText? = null
    private var windowFocusable = false
    private val observer = object : ContentObserver(mainHandler) {
        override fun onChange(selfChange: Boolean) = showStep()
    }
    private val scanRunnable = object : Runnable {
        override fun run() {
            if (!isAttachedToWindow) return
            OutpostAccessibilityService.readSettingsPairingDialog()?.let(::applyDetectedPair)
            mainHandler.postDelayed(this, SCAN_INTERVAL_MS)
        }
    }

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER_VERTICAL
        background = rounded(0xFFFFFAFF.toInt(), 16, strokeColor = 0x2970529C)
        elevation = dp(8).toFloat()
        setPadding(dp(12), dp(6), dp(12), dp(10))
        isFocusableInTouchMode = true
        if (Build.VERSION.SDK_INT >= 26) importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS

        val header = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        header.addView(label(14, ink).apply { text = "Rurea · 无线调试" }, LayoutParams(0, -2, 1f))
        toggle.setOnClickListener { expand(fields.visibility != VISIBLE) }
        header.addView(toggle)
        header.addView(label(13, accent).apply {
            text = "取消"
            setOnClickListener { guide.stopPairingGuide() }
        })
        addView(header)
        addView(hint, LayoutParams(-1, -2).apply { topMargin = dp(2) })

        fields.gravity = Gravity.CENTER_VERTICAL
        code.imeOptions = EditorInfo.IME_ACTION_DONE
        code.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                confirm()
                true
            } else {
                false
            }
        }
        port.imeOptions = EditorInfo.IME_ACTION_DONE
        port.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                confirm()
                true
            } else {
                false
            }
        }
        fields.addView(code, LayoutParams(0, dp(42), 1.25f))
        fields.addView(port, LayoutParams(0, dp(42), 1f).apply { setMargins(dp(6), 0, dp(6), 0) })
        fields.addView(label(14, Color.WHITE).apply {
            text = "确认配对"
            background = rounded(accent, 10)
            minHeight = dp(42)
            setOnClickListener { confirm() }
        })
        addView(fields, LayoutParams(-1, -2).apply { topMargin = dp(8) })
        expand(activity != null)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
    private fun rounded(color: Int, radius: Int, strokeColor: Int = 0) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (strokeColor != 0) setStroke(dp(1), strokeColor)
    }
    private fun label(size: Int, color: Int) = TextView(context).apply {
        textSize = size.toFloat()
        setTextColor(color)
        if (color != ink) {
            gravity = Gravity.CENTER
            minHeight = dp(40)
            setPadding(dp(10), 0, dp(10), 0)
        }
    }
    private fun number(title: String, length: Int) = EditText(context).apply {
        hint = title
        textSize = 15f
        gravity = Gravity.CENTER
        setPadding(dp(6), 0, dp(6), 0)
        setTextColor(ink)
        setHintTextColor(0xFF796F85.toInt())
        background = rounded(0xFFF1EBF8.toInt(), 10)
        inputType = InputType.TYPE_CLASS_NUMBER
        filters = arrayOf(InputFilter.LengthFilter(length))
        isSaveEnabled = false
        isFocusable = true
        isFocusableInTouchMode = true
        setOnTouchListener { _, ev ->
            if (ev.action == MotionEvent.ACTION_DOWN) beginInput(this)
            false
        }
        setOnClickListener { beginInput(this) }
    }

    private fun focusableWindow(enabled: Boolean) {
        if (activity != null || windowFocusable == enabled) return
        val params = layoutParams as? WindowParams ?: return
        windowFocusable = enabled
        params.flags = if (enabled) {
            params.flags and WindowParams.FLAG_NOT_FOCUSABLE.inv()
        } else {
            params.flags or WindowParams.FLAG_NOT_FOCUSABLE
        }
        runCatching { manager.updateViewLayout(this, params) }
    }

    private fun beginInput(target: EditText) {
        pendingInputTarget = target
        if (activity == null) focusableWindow(true)
        if (hasWindowFocus()) {
            showImeFor(target)
        } else {
            target.requestFocus()
            mainHandler.postDelayed({
                if (isAttachedToWindow && pendingInputTarget === target && hasWindowFocus()) {
                    showImeFor(target)
                }
            }, 80L)
        }
    }

    private fun showImeFor(target: EditText) {
        pendingInputTarget = null
        target.requestFocus()
        target.setSelection(target.text?.length ?: 0)
        val shown = ime.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT)
        if (!shown) {
            mainHandler.postDelayed({
                if (isAttachedToWindow && target.hasFocus()) {
                    ime.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT)
                }
            }, 80L)
        }
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) {
            pendingInputTarget?.let(::showImeFor)
        }
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.action == MotionEvent.ACTION_OUTSIDE && activity == null && windowFocusable) {
            releaseInput()
            return false
        }
        return super.dispatchTouchEvent(ev)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP && activity == null && windowFocusable) {
            releaseInput()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun releaseInput() {
        pendingInputTarget = null
        if (!isAttachedToWindow) return
        ime.hideSoftInputFromWindow(windowToken, 0)
        code.clearFocus()
        port.clearFocus()
        if (activity == null) focusableWindow(false)
    }

    fun expand(open: Boolean = true) {
        if (!open) {
            releaseInput()
            if (activity != null) { activity.finish(); return }
        }
        fields.visibility = if (open) VISIBLE else GONE
        toggle.text = if (open) "收起" else "手填配对码"
        showStep()
    }

    private fun showStep() {
        hint.text = when {
            fields.visibility == VISIBLE && prefilled != null -> "已自动读取配对码，核对后点「确认配对」"
            fields.visibility == VISIBLE -> "③ 保留系统弹窗，输入或核对 6 位配对码"
            discovered > 0 || runCatching { Settings.Global.getInt(context.contentResolver, "adb_wifi_enabled", 0) == 1 }.getOrDefault(false) ->
                "② 点「使用配对码配对设备」（开无障碍可自动读取）"
            else -> "① 打开「无线调试」开关"
        }
    }

    fun updatePort(next: Int) {
        if (next == discovered) return
        if (discovered > 0 && next != port.text.toString().toIntOrNull()) {
            code.text.clear()
            port.text.clear()
            prefilled = null
            prefilledPort = null
        }
        discovered = next
        port.hint = if (next > 0) next.toString() else "端口可选"
        if (next > 0 && fields.visibility != VISIBLE) expand() else if (prefilled == null) showStep()
    }

    fun applyDetectedPair(pair: WirelessPairingDialog.Fields) {
        if (!isAttachedToWindow) return
        val nextPort = pair.port?.toString()
        val sameCode = prefilled == pair.code && code.text.toString() == pair.code
        val samePort = nextPort == null || port.text.toString() == nextPort
        if (sameCode && samePort) return
        // Never overwrite manual user edits in the 6-digit box.
        if (code.text.isNotEmpty() && code.text.toString() != prefilled) return
        if (fields.visibility != VISIBLE) expand(true)
        if (windowFocusable) releaseInput()
        prefilled = pair.code
        code.setText(pair.code)
        if (nextPort != null && (port.text.isEmpty() || port.text.toString() == prefilledPort)) {
            prefilledPort = nextPort
            port.setText(nextPort)
        }
        hint.text = "已自动读取配对码 ${pair.code}，点「确认配对」"
        Log.i(TAG, "auto-prefilled pairing code (hasPort=${nextPort != null || discovered > 0})")
    }

    private fun confirm() {
        releaseInput()
        val digits = code.text.toString().trim()
        val optional = port.text.toString().trim()
        if (!digits.matches(Regex("[0-9]{6}"))) { hint.text = "请输入完整的 6 位配对码"; return }
        if ((if (optional.isEmpty()) discovered else optional.toIntOrNull() ?: -1) !in 1..65535) {
            hint.text = "请填写系统弹窗地址冒号后的端口"; return
        }
        hint.text = "正在确认配对，请保留系统弹窗…"
        guide.submitNotificationPairCode("$digits $optional")
    }

    fun retry() { hint.text = "请核对当前弹窗上的配对码与端口，再点确认" }

    fun show() {
        val width = minOf(dp(420), resources.displayMetrics.widthPixels - dp(24))
        val baseFlags = WindowParams.FLAG_NOT_TOUCH_MODAL or WindowParams.FLAG_SECURE
        if (activity != null) {
            activity.setContentView(this)
            activity.window.apply {
                setBackgroundDrawableResource(android.R.color.transparent)
                setGravity(Gravity.TOP or Gravity.CENTER_HORIZONTAL)
                addFlags(baseFlags)
                clearFlags(WindowParams.FLAG_DIM_BEHIND)
                setLayout(width, WindowParams.WRAP_CONTENT)
                setSoftInputMode(WindowParams.SOFT_INPUT_STATE_VISIBLE or WindowParams.SOFT_INPUT_ADJUST_PAN)
            }
            mainHandler.post {
                OutpostAccessibilityService.readSettingsPairingDialog()?.let(::applyDetectedPair)
                if (prefilled == null) beginInput(code)
            }
        } else {
            val params = WindowParams(
                width,
                WindowParams.WRAP_CONTENT,
                windowType,
                baseFlags or WindowParams.FLAG_WATCH_OUTSIDE_TOUCH or WindowParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                y = dp(6)
                softInputMode = WindowParams.SOFT_INPUT_ADJUST_PAN
            }
            windowFocusable = false
            manager.addView(this, params)
            runCatching {
                context.contentResolver.registerContentObserver(
                    Settings.Global.getUriFor("adb_wifi_enabled"),
                    false,
                    observer,
                )
            }
            mainHandler.post(scanRunnable)
        }
    }

    fun dismiss() {
        mainHandler.removeCallbacks(scanRunnable)
        runCatching { context.contentResolver.unregisterContentObserver(observer) }
        releaseInput()
        if (activity != null) activity.finish() else runCatching { manager.removeViewImmediate(this) }
    }

    override fun onDetachedFromWindow() {
        mainHandler.removeCallbacks(scanRunnable)
        runCatching { context.contentResolver.unregisterContentObserver(observer) }
        pendingInputTarget = null
        code.text.clear()
        port.text.clear()
        prefilled = null
        prefilledPort = null
        guide.detachCard(this)
        super.onDetachedFromWindow()
    }

    companion object {
        private const val TAG = "DshPairingOverlay"
        private const val SCAN_INTERVAL_MS = 500L
    }
}

class BackgroundPairingInputActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val guide = BackgroundDisplayController.activePairingGuide()
            ?: BackgroundDisplayController.get(this).also { it.startPairingGuide() }
        if (!guide.openPairingInput(this, expand = true)) {
            finish()
        }
    }
}
