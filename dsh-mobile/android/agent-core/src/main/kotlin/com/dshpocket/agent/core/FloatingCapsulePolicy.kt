package com.dshpocket.agent.core

object FloatingCapsulePolicy {
    const val MIN_DOUBLE_TAP_MS = 65L
    const val DOUBLE_TAP_MS = 300L

    enum class CaptureBlock { UNAVAILABLE, PAYMENT, APP_ACCESS, SENSITIVE, UNVERIFIED, WINDOW_CAPTURE_UNSUPPORTED }

    fun visible(state: FloatingCapsuleState): Boolean = state.enabled && !state.locked &&
        !state.foregroundPackage.isNullOrBlank() && state.foregroundPackage != state.ownPackage

    fun signal(state: FloatingCapsuleState): CapsuleSignal = when {
        state.approvalPending || state.takeoverPending -> CapsuleSignal.ATTENTION
        state.running -> CapsuleSignal.RUNNING
        else -> CapsuleSignal.IDLE
    }

    fun dock(centerX: Float, screenWidth: Int): CapsuleEdge =
        if (centerX < screenWidth / 2f) CapsuleEdge.LEFT else CapsuleEdge.RIGHT

    fun tap(previousMs: Long?, nowMs: Long): CapsuleTap {
        if (previousMs == null) return CapsuleTap.WAIT
        return when (nowMs - previousMs) {
            in 0 until MIN_DOUBLE_TAP_MS -> CapsuleTap.IGNORE
            in MIN_DOUBLE_TAP_MS..DOUBLE_TAP_MS -> CapsuleTap.CAPTURE
            else -> CapsuleTap.EXPAND
        }
    }

    fun captureBlock(
        state: FloatingCapsuleState,
        appAllowed: Boolean,
        sensitive: Boolean,
        verified: Boolean,
        sdk: Int,
    ): CaptureBlock? = when {
        !visible(state) -> CaptureBlock.UNAVAILABLE
        AppCatalog.isPaymentRestricted(requireNotNull(state.foregroundPackage)) -> CaptureBlock.PAYMENT
        !appAllowed -> CaptureBlock.APP_ACCESS
        sensitive -> CaptureBlock.SENSITIVE
        !CapsuleCaptureSafety.supportsWindowCapture(sdk) -> CaptureBlock.WINDOW_CAPTURE_UNSUPPORTED
        !verified -> CaptureBlock.UNVERIFIED
        else -> null
    }
}
