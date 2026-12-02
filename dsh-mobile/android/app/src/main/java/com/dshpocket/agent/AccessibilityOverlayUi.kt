package com.dshpocket.agent

import android.accessibilityservice.AccessibilityService
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.view.WindowManager
import android.widget.TextView

internal class AccessibilityOverlayUi(private val service: AccessibilityService) {
    val windows = service.getSystemService(WindowManager::class.java)
    private val dark get() = AgentOverlayController.resolveThemeMode(service) == "dark"
    val ink get() = Color.parseColor(if (dark) "#F4ECF8" else "#382B45")
    val paper get() = Color.parseColor(if (dark) "#2B2332" else "#FFF9F0")
    val line get() = Color.parseColor(if (dark) "#756084" else "#D7C5E0")
    val accent get() = Color.parseColor(if (dark) "#C6A6DF" else "#775094")
    val danger get() = Color.parseColor(if (dark) "#E8A1AF" else "#A64456")
    val amber get() = Color.parseColor(if (dark) "#FFC785" else "#A65D18")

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
        setTextColor(ink)
    }

    fun button(value: String, action: () -> Unit) = label(value).apply {
        gravity = android.view.Gravity.CENTER
        minimumHeight = dp(44)
        setPadding(dp(11), 0, dp(11), 0)
        isFocusable = true
        setOnClickListener { action() }
    }
}
