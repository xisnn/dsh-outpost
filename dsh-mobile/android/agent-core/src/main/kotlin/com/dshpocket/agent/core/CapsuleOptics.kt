package com.dshpocket.agent.core

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native companion to `capsuleOptics.ts` for Android Dynamic Island status capsule
 * (`AgentOverlayController`) and floating edge capsule (`FloatingCapsuleController`).
 *
 * Implements concentric end-cap geometry, asymmetric horizontal padding compensation,
 * optical glyph gravity micro-offsets, and consistent gap calculation.
 */
object CapsuleOptics {
    enum class LayoutKind {
        TEXT_ONLY,
        LEADING_ICON,
        LEADING_CIRCLE,
        TRAILING_ICON,
        BOTH,
    }

    enum class EndSlot {
        TEXT,
        ICON,
        CIRCLE,
        DOT,
    }

    data class OpticalOffset(
        val txDp: Float,
        val tyDp: Float,
    )

    data class Metrics(
        val heightDp: Int,
        val outerRadiusDp: Float,
        val kind: LayoutKind,
        val paddingStartDp: Int,
        val paddingEndDp: Int,
        val textPaddingDp: Int,
        val iconPaddingDp: Int,
        val gapDp: Int,
        val leadingInnerRadiusDp: Float?,
        val trailingInnerRadiusDp: Float?,
        val leadingOffset: OpticalOffset,
        val trailingOffset: OpticalOffset,
    )

    private const val MIN_HEIGHT = 18
    private const val MIN_TEXT_PAD = 10
    private const val MIN_ICON_PAD = 6
    private const val MIN_CONCENTRIC_INSET = 2

    private fun roundHalf(value: Float): Float = (value * 2f).roundToInt() / 2f

    fun concentricInsetDp(heightDp: Int, innerDiameterDp: Int): Int {
        val safeH = max(MIN_HEIGHT, heightDp)
        val safeD = innerDiameterDp.coerceIn(2, safeH - MIN_CONCENTRIC_INSET * 2)
        return max(MIN_CONCENTRIC_INSET, ((safeH - safeD) / 2f).roundToInt())
    }

    fun concentricInnerRadiusDp(heightDp: Int, insetDp: Int): Float {
        val outerR = max(MIN_HEIGHT, heightDp) / 2f
        return max(0f, roundHalf(outerR - insetDp))
    }

    fun textEndPaddingDp(heightDp: Int): Int {
        val safeH = max(MIN_HEIGHT, heightDp)
        return max((0.38f * safeH).roundToInt(), MIN_TEXT_PAD)
    }

    fun iconEndPaddingDp(heightDp: Int, textPadDp: Int = textEndPaddingDp(heightDp)): Int {
        val safeH = max(MIN_HEIGHT, heightDp)
        val comp = (0.09f * safeH).roundToInt().coerceIn(2, 4)
        return max(MIN_ICON_PAD, textPadDp - comp)
    }

    fun gapDp(heightDp: Int): Int {
        val safeH = max(MIN_HEIGHT, heightDp)
        return (0.18f * safeH).roundToInt().coerceIn(4, 8)
    }

    fun glyphOpticalOffset(glyph: String?): OpticalOffset {
        val g = glyph?.trim().orEmpty()
        return when (g) {
            "▶" -> OpticalOffset(1f, 0f)
            "▸", "›", "→", "↗" -> OpticalOffset(0.5f, 0f)
            "◀" -> OpticalOffset(-1f, 0f)
            "◂", "‹", "←" -> OpticalOffset(-0.5f, 0f)
            "▾", "⌄", "▼" -> OpticalOffset(0f, 0.5f)
            "▴", "⌃", "▲", "↑" -> OpticalOffset(0f, -0.5f)
            "＋", "+", "✓", "✦", "❖", "×", "✕" -> OpticalOffset(0f, -0.5f)
            else -> OpticalOffset(0f, 0f)
        }
    }

    fun compute(
        heightDp: Int,
        kind: LayoutKind,
        leadingSizeDp: Int? = null,
        trailingSizeDp: Int? = null,
        leadingSlot: EndSlot? = null,
        trailingSlot: EndSlot? = null,
        leadingGlyph: String? = null,
        trailingGlyph: String? = null,
    ): Metrics {
        val safeH = max(MIN_HEIGHT, heightDp)
        val outerR = roundHalf(safeH / 2f)
        val textPad = textEndPaddingDp(safeH)
        val iconPad = iconEndPaddingDp(safeH, textPad)
        val gap = gapDp(safeH)

        val resolvedLead = when (kind) {
            LayoutKind.TEXT_ONLY, LayoutKind.TRAILING_ICON -> EndSlot.TEXT
            LayoutKind.LEADING_ICON -> leadingSlot ?: EndSlot.ICON
            LayoutKind.LEADING_CIRCLE -> leadingSlot ?: EndSlot.CIRCLE
            LayoutKind.BOTH -> leadingSlot ?: EndSlot.ICON
        }
        val resolvedTrail = when (kind) {
            LayoutKind.TEXT_ONLY, LayoutKind.LEADING_ICON, LayoutKind.LEADING_CIRCLE -> EndSlot.TEXT
            LayoutKind.TRAILING_ICON -> trailingSlot ?: EndSlot.ICON
            LayoutKind.BOTH -> trailingSlot ?: EndSlot.ICON
        }

        fun resolveEnd(slot: EndSlot, sizeDp: Int?): Pair<Int, Float?> = when (slot) {
            EndSlot.TEXT -> textPad to null
            EndSlot.ICON -> iconPad to null
            EndSlot.DOT -> iconPad to roundHalf((sizeDp ?: if (safeH <= 28) 6 else 7) / 2f)
            EndSlot.CIRCLE -> {
                val diameter = sizeDp ?: max(12, (safeH * 0.64f).roundToInt())
                val inset = concentricInsetDp(safeH, diameter)
                inset to concentricInnerRadiusDp(safeH, inset)
            }
        }

        val (padStart, leadR) = resolveEnd(resolvedLead, leadingSizeDp)
        val (padEnd, trailR) = resolveEnd(resolvedTrail, trailingSizeDp)

        return Metrics(
            heightDp = safeH,
            outerRadiusDp = outerR,
            kind = kind,
            paddingStartDp = padStart,
            paddingEndDp = padEnd,
            textPaddingDp = textPad,
            iconPaddingDp = iconPad,
            gapDp = gap,
            leadingInnerRadiusDp = leadR,
            trailingInnerRadiusDp = trailR,
            leadingOffset = glyphOpticalOffset(leadingGlyph),
            trailingOffset = glyphOpticalOffset(trailingGlyph),
        )
    }
}
