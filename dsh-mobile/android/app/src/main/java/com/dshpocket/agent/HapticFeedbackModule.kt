package com.dshpocket.agent

import android.os.Build
import android.view.HapticFeedbackConstants
import com.dshpocket.agent.core.HapticFeedbackPolicy
import com.dshpocket.agent.core.HapticIntensity
import com.dshpocket.agent.core.HapticKind
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class HapticFeedbackModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    override fun getName() = "RureaHaptics"

    @ReactMethod fun perform(rawKind: String) {
        performWithIntensity(rawKind, "standard")
    }

    @ReactMethod fun performWithIntensity(rawKind: String, rawIntensity: String?) {
        val kind = HapticKind.entries.firstOrNull { it.name.equals(rawKind, true) } ?: return
        val intensity = HapticIntensity.entries.firstOrNull { it.name.equals(rawIntensity?.trim(), true) }
            ?: HapticIntensity.STANDARD
        val constant = when (HapticFeedbackPolicy.constantName(kind, Build.VERSION.SDK_INT, intensity)) {
            "TEXT_HANDLE_MOVE" -> if (Build.VERSION.SDK_INT >= 27) HapticFeedbackConstants.TEXT_HANDLE_MOVE else HapticFeedbackConstants.CLOCK_TICK
            "CONTEXT_CLICK" -> HapticFeedbackConstants.CONTEXT_CLICK
            "CLOCK_TICK" -> HapticFeedbackConstants.CLOCK_TICK
            "KEYBOARD_TAP" -> HapticFeedbackConstants.KEYBOARD_TAP
            "CONFIRM" -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
            "REJECT" -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
            "VIRTUAL_KEY" -> HapticFeedbackConstants.VIRTUAL_KEY
            else -> HapticFeedbackConstants.LONG_PRESS
        }
        react.runOnUiQueueThread {
            react.currentActivity?.window?.decorView?.performHapticFeedback(constant)
        }
    }
}
