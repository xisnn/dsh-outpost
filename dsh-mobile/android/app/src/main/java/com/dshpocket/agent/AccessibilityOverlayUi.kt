package com.dshpocket.agent

import android.accessibilityservice.AccessibilityService
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.view.WindowManager
import android.widget.TextView
import com.dshpocket.agent.core.CapsuleOptics

internal class AccessibilityOverlayUi(private val service: AccessibilityService) {
    val windows = service.getSystemService(WindowManager::class.java)
    private val mode get() = AgentOverlayController.resolveThemeMode(service)
    private val dark get() = mode == "dark"
    private val light get() = mode == "light"
    val ink get() = Color.parseColor(when { dark -> "#EFEBF5"; light -> "#231F2D"; else -> "#282334" })
    val paper get() = Color.parseColor(when { dark -> "#1F1C2A"; light -> "#FFFFFF"; else -> "#FCF9F8" })
    val onAccent get() = Color.parseColor(if (dark) "#14121B" else "#FFFFFF")
    val line get() = if (dark) 0x2EEDE6FA else 0x28443A56
    val accent get() = Color.parseColor(if (dark) "#A496C4" else "#756497")
    val success get() = Color.parseColor(if (dark) "#7AB09B" else "#3A6B59")
    val danger get() = Color.parseColor(if (dark) "#EC9CB0" else "#A63E52")
    val amber get() = Color.parseColor(if (dark) "#E5B56E" else "#8F5B1B")

    fun dp(value: Int): Int = (value * service.resources.displayMetrics.density + 0.5f).toInt()

    fun params(width: Int, gravity: Int) = WindowManager.LayoutParams(
        width, WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT,
    ).apply { this.gravity = gravity; windowAnimations = com.dshpocket.R.style.RureaOverlayNoAnimation }

    fun rounded(fill: Int = paper, radius: Int = 18, border: Int = line) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        setStroke(dp(1), border)
    }

    fun label(value: String, size: Float = 14f) = TextView(service).apply {
        text = value
        textSize = size
        includeFontPadding = false
        setTextColor(ink)
    }

    fun button(value: String, action: () -> Unit) = label(value).apply {
        val optics = CapsuleOptics.compute(heightDp = 40, kind = CapsuleOptics.LayoutKind.TEXT_ONLY)
        gravity = android.view.Gravity.CENTER
        minimumHeight = dp(44)
        setPadding(dp(optics.paddingStartDp), 0, dp(optics.paddingEndDp), 0)
        isFocusable = true
        setOnClickListener { action() }
    }
}
