package com.dshpocket.agent.core

import kotlin.math.roundToInt

/**
 * Pure-JVM safety & coordinate policy for user-initiated direct interaction
 * on the background virtual display (tap / swipe / back key).
 *
 * Security redlines enforced here (double-layer with OS-side virtual display binding):
 * 1. Never targets the main display (displayId must be > 0).
 * 2. Never injects into Rurea's own UI package.
 * 3. Hard-denies payment/banking packages and payment/checkout sensitive screens.
 * 4. Hard-denies tap/swipe on screens containing password fields (allows "back" escape).
 * 5. Restricts key injection to the allowlisted "back" navigation key only.
 */
object BackgroundDirectInputPolicy {
    enum class ActionKind { TAP, SWIPE, KEY }

    data class Snapshot(
        val displayId: Int,
        val displayWidth: Int,
        val displayHeight: Int,
        val selfPackage: String,
        val foregroundPackage: String? = null,
        val screenPackage: String? = null,
        val pageVerified: Boolean = false,
        val hasPasswordField: Boolean = false,
        val screenSensitive: Boolean = false,
        val hasPaymentTarget: Boolean = false,
        val screenSensitiveReason: String? = null,
        val blockedPackages: Set<String> = emptySet(),
    )

    data class Decision(
        val allowed: Boolean,
        val code: String,
        val message: String,
    )

    data class PixelPoint(val x: Int, val y: Int)

    private val ALLOWED_KEYS = setOf("back")
    const val MIN_SWIPE_DURATION_MS = 250
    const val MAX_SWIPE_DURATION_MS = 1500

    fun evaluate(snapshot: Snapshot, kind: ActionKind, key: String? = null): Decision {
        if (snapshot.displayId <= 0) {
            return Decision(false, "BACKGROUND_DISPLAY_UNAVAILABLE", "后台虚拟屏未连接，无法直接操控。")
        }
        if (kind != ActionKind.KEY && (snapshot.displayWidth <= 0 || snapshot.displayHeight <= 0)) {
            return Decision(false, "DISPLAY_SIZE_UNAVAILABLE", "尚未获取后台屏分辨率，请稍候重试。")
        }
        if (kind == ActionKind.KEY) {
            val normalizedKey = key?.trim()?.lowercase().orEmpty()
            if (normalizedKey !in ALLOWED_KEYS) {
                return Decision(false, "KEY_NOT_ALLOWED", "仅支持发送返回键。")
            }
        }

        val packages = listOfNotNull(
            snapshot.foregroundPackage?.trim()?.takeIf { it.isNotEmpty() },
            snapshot.screenPackage?.trim()?.takeIf { it.isNotEmpty() },
        )

        if (packages.any { it == snapshot.selfPackage }) {
            return Decision(false, "SELF_UI_WRITE_DENIED", "安全保护：不允许向助手自身界面注入操作。")
        }
        if (packages.any { AppCatalog.isPaymentRestricted(it) || ActionSafetyPolicy.isPaymentPackage(it) }) {
            return Decision(false, "PAYMENT_HARD_DENIED", "安全护栏已拦截：支付与银行应用不支持虚拟屏直接注入，请切回主屏亲自处理。")
        }
        if (kind != ActionKind.KEY && packages.any { it in snapshot.blockedPackages }) {
            return Decision(false, "APP_BLOCKED", "该应用已被加入限制列表，不支持直接注入。")
        }
        if (kind != ActionKind.KEY && snapshot.hasPasswordField) {
            return Decision(false, "PASSWORD_FIELD_BLOCKED", "安全护栏已拦截：当前页面包含密码输入框，请切回主屏亲自输入。")
        }
        if (kind != ActionKind.KEY && snapshot.hasPaymentTarget) {
            return Decision(false, "PAYMENT_HARD_DENIED", "页面包含付款控件，请在主屏亲自操作。")
        }
        if (kind != ActionKind.KEY && snapshot.screenSensitive) {
            return Decision(false, "SENSITIVE_SCREEN_BLOCKED", "当前页面包含敏感信息，请在主屏亲自操作。")
        }
        if (!snapshot.pageVerified || snapshot.foregroundPackage.isNullOrBlank() ||
            snapshot.foregroundPackage != snapshot.screenPackage) {
            return Decision(false, "PAGE_UNVERIFIED", "尚不能确认后台屏的当前页面，已停止操作。")
        }

        return Decision(true, "OK", "允许操作")
    }

    fun mapNormalizedToPixel(normalizedX: Double, normalizedY: Double, width: Int, height: Int): PixelPoint? {
        if (width <= 0 || height <= 0) return null
        if (!normalizedX.isFinite() || !normalizedY.isFinite()) return null
        if (normalizedX < 0.0 || normalizedX > 1.0 || normalizedY < 0.0 || normalizedY > 1.0) return null
        val px = (normalizedX * (width - 1)).roundToInt().coerceIn(0, width - 1)
        val py = (normalizedY * (height - 1)).roundToInt().coerceIn(0, height - 1)
        return PixelPoint(px, py)
    }

    fun clampSwipeDurationMs(durationMs: Int): Int =
        durationMs.coerceIn(MIN_SWIPE_DURATION_MS, MAX_SWIPE_DURATION_MS)
}
