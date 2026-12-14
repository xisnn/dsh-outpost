package com.dshpocket.agent

import android.view.ViewGroup
import android.widget.FrameLayout
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class RureaBrowserModule(private val react: ReactApplicationContext) :
    ReactContextBaseJavaModule(react) {
    override fun getName() = "RureaBrowser"

    @ReactMethod
    fun state(threadId: String?, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react, threadId).browserForSession().state().toString())
        } catch (e: Exception) {
            promise.reject("BROWSER_STATE_FAILED", e)
        }
    }

    @ReactMethod
    fun command(
        threadId: String?,
        action: String,
        tabId: String?,
        argument: String?,
        promise: Promise,
    ) {
        try {
            val lane = AgentRuntime.get(react, threadId)
            promise.resolve(
                lane.browserForSession().command(action, tabId, argument, lane::resumeBrowser).toString()
            )
        } catch (e: Exception) {
            promise.reject("BROWSER_COMMAND_FAILED", e)
        }
    }
}

class RureaBrowserViewManager : SimpleViewManager<FrameLayout>() {
    override fun getName() = "RureaBrowserView"

    override fun createViewInstance(context: ThemedReactContext) = FrameLayout(context)

    @ReactProp(name = "tabId")
    fun setTabId(container: FrameLayout, tabId: String?) {
        val web = RureaBrowserManager.view(tabId)
        if (web != null && web.parent === container) return
        container.removeAllViews()
        if (web != null) {
            (web.parent as? ViewGroup)?.removeView(web)
            container.addView(web, FrameLayout.LayoutParams(-1, -1))
            if (container.width > 0 && container.height > 0) {
                val exact = android.view.View.MeasureSpec.EXACTLY
                web.measure(
                    android.view.View.MeasureSpec.makeMeasureSpec(container.width, exact),
                    android.view.View.MeasureSpec.makeMeasureSpec(container.height, exact),
                )
                web.layout(0, 0, container.width, container.height)
            }
            RureaBrowserManager.applyAppearance(web, container.tag == true)
            web.onResume()
        }
    }

    @ReactProp(name = "dark")
    fun setDark(container: FrameLayout, dark: Boolean) {
        container.tag = dark
        (container.getChildAt(0) as? android.webkit.WebView)?.let {
            RureaBrowserManager.applyAppearance(it, dark)
        }
    }

    override fun onDropViewInstance(view: FrameLayout) {
        view.removeAllViews()
        super.onDropViewInstance(view)
    }
}

class RureaBrowserPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(RureaBrowserModule(context))

    override fun createViewManagers(context: ReactApplicationContext) =
        listOf(RureaBrowserViewManager())
}
