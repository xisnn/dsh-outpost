package com.dshpocket.agent

import android.accessibilityservice.AccessibilityService
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.view.WindowManager
import android.widget.TextView
import com.dshpocket.agent.core.CapsuleOptics

internal class AccessibilityOverlayUi(private val service: AccessibilityService) {
    private val readingFace by lazy { androidx.core.content.res.ResourcesCompat.getFont(service, com.dshpocket.R.font.rurea_reading) }

    fun readingLabel(value: String, size: Float) = label(value, size).apply {
        typeface = readingFace ?: android.graphics.Typeface.SERIF
        setLineSpacing(dp(4).toFloat(), 1f)
    }
    val windows = service.getSystemService(WindowManager::class.java)
    private val mode get() = AgentOverlayController.resolveThemeMode(service)
    val dark get() = mode == "dark"
    private val light get() = mode == "light"
    private val defaultPalette get() = BrandLauncher.OverlayBrandPalette(
        brandId = "rurea",
        ink = Color.parseColor(when { dark -> "#EFEBF5"; light -> "#231F2D"; else -> "#282334" }),
        secondaryInk = Color.parseColor(when { dark -> "#B8B0C8"; light -> "#585168"; else -> "#5A526A" }),
        paper = Color.parseColor(when { dark -> "#1F1C2A"; light -> "#FFFFFF"; else -> "#FCF9F8" }),
        cardSurface = Color.parseColor(when { dark -> "#2B273A"; light -> "#F2EEF6"; else -> "#F2EAEF" }),
        onAccent = Color.parseColor(if (dark) "#14121B" else "#FFFFFF"),
        line = if (dark) 0x2EEDE6FA else 0x28443A56,
        accent = Color.parseColor(if (dark) "#A496C4" else "#756497"),
        accentWash = if (dark) 0x2EA496C4 else 0x18756497,
        success = Color.parseColor(if (dark) "#7AB09B" else "#3A6B59"),
        danger = Color.parseColor(if (dark) "#EC9CB0" else "#A63E52"),
        amber = Color.parseColor(if (dark) "#E5B56E" else "#8F5B1B"),
    )
    private val palette get() = BrandLauncher.overlayPalette(service, dark, light, defaultPalette)
    val brand get() = palette.brandId
    val ink get() = palette.ink
    val secondaryInk get() = palette.secondaryInk
    val paper get() = palette.paper
    val cardSurface get() = palette.cardSurface
    val onAccent get() = palette.onAccent
    val line get() = palette.line
    val accent get() = palette.accent
    val accentWash get() = palette.accentWash
    val success get() = palette.success
    val danger get() = palette.danger
    val amber get() = palette.amber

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
