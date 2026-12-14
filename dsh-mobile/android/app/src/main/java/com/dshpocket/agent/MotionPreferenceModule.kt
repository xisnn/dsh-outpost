package com.dshpocket.agent

import android.animation.ValueAnimator
import android.content.Context
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.animation.PathInterpolator
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

internal val continuityCurve = PathInterpolator(.32f, .72f, 0f, 1f)

internal fun animationsEnabled(context: Context): Boolean {
    // The settings observer can run before the process receives the new animator scale.
    val scale = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    return scale > 0f && (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled())
}

class MotionPreferenceModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    override fun getName() = "RureaMotion"
    private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
            if (react.hasActiveReactInstance()) react.emitDeviceEvent("RureaAnimatorDisabled", !animationsEnabled(react))
        }
    }
    override fun initialize() {
        super.initialize()
        react.contentResolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
    }
    override fun invalidate() {
        react.contentResolver.unregisterContentObserver(observer)
        super.invalidate()
    }
    @ReactMethod fun isDisabled(promise: Promise) = promise.resolve(!animationsEnabled(react))
}
