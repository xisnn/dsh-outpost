package com.dshpocket.agent

import android.os.Build
import android.view.HapticFeedbackConstants
import com.dshpocket.agent.core.HapticFeedbackPolicy
import com.dshpocket.agent.core.HapticKind
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class HapticFeedbackModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    override fun getName() = "RureaHaptics"

    @ReactMethod fun perform(rawKind: String) {
        val kind = HapticKind.entries.firstOrNull { it.name.equals(rawKind, true) } ?: return
        val constant = when (HapticFeedbackPolicy.constantName(kind, Build.VERSION.SDK_INT)) {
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
