package com.dshpocket.agent

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import java.lang.ref.WeakReference

/** A run owns its power lease. A visible activity owns its window flag. */
internal object RunWindowPower {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var runId: String? = null
    private var visible = WeakReference<Activity>(null)
    private var listener: ((String?) -> Unit)? = null
    fun running(id: String?) { runId = id; main.post { refresh() } }
    fun observe(callback: ((String?) -> Unit)?) { listener = callback; refresh() }
    fun resume(activity: Activity) { visible = WeakReference(activity); refresh() }
    fun pause(activity: Activity) {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (visible.get() === activity) visible.clear()
    }
    private fun prefs(context: Context) = context.getSharedPreferences("run-power", Context.MODE_PRIVATE)
    fun enabled(context: Context) = prefs(context).getBoolean("keepScreenOn", false)
    fun setEnabled(context: Context, enabled: Boolean) {
        check(prefs(context).edit().putBoolean("keepScreenOn", enabled).commit())
        main.post { refresh() }
    }
    private fun refresh() {
        val id = runId
        listener?.invoke(id)
        visible.get()?.let { activity ->
            val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            if (id != null && enabled(activity)) activity.window.addFlags(flag) else activity.window.clearFlags(flag)
        }
    }
}
