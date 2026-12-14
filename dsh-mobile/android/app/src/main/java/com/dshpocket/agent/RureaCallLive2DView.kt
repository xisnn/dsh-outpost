package com.dshpocket.agent

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewAssetLoader
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.Event
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lightweight, strictly-offline Android WebView host for Rurea's zero-SDK WebGL2 2.5D portrait.
 *
 * Serves bundled assets from `assets/rurea-webgl2/` over `WebViewAssetLoader`
 * (`https://appassets.androidplatform.net/assets/rurea-webgl2/...`) so ES modules,
 * `fetch('./models/rurea-v2/rig.json')`, and WebP textures load with zero `file://` CORS issues
 * while every external origin is hard-blocked with HTTP 403.
 */
class RureaCallLive2DViewManager : SimpleViewManager<RureaCallLive2DView>() {
    override fun getName(): String = "RureaCallLive2DView"

    override fun createViewInstance(context: ThemedReactContext): RureaCallLive2DView =
        RureaCallLive2DView(context)

    @ReactProp(name = "callState")
    fun setCallState(view: RureaCallLive2DView, mode: String?) = view.setCallState(mode)

    @ReactProp(name = "backgroundMode")
    fun setBackgroundMode(view: RureaCallLive2DView, mode: String?) = view.setBackgroundMode(mode)

    @ReactProp(name = "paused", defaultBoolean = false)
    fun setPaused(view: RureaCallLive2DView, paused: Boolean) = view.setPaused(paused)

    @ReactProp(name = "reducedMotion", defaultBoolean = false)
    fun setReducedMotion(view: RureaCallLive2DView, reduced: Boolean) = view.setReducedMotion(reduced)

    @ReactProp(name = "interruptSeq", defaultInt = 0)
    fun setInterruptSeq(view: RureaCallLive2DView, seq: Int) = view.setInterruptSeq(seq)

    override fun onAfterUpdateTransaction(view: RureaCallLive2DView) {
        super.onAfterUpdateTransaction(view)
        view.ensureLoaded()
    }

    override fun receiveCommand(root: RureaCallLive2DView, commandId: String?, args: ReadableArray?) {
        when (commandId) {
            "bridgeCommand" -> {
                val raw = args?.takeIf { it.size() > 0 }?.getString(0) ?: return
                root.dispatchRawBridgeCommand(raw)
            }
            "pushAudioLevel" -> {
                val level = args?.takeIf { it.size() > 0 }?.getDouble(0) ?: return
                val payload = JSONObject()
                    .put("type", "pushAudioLevel")
                    .put("level", level.coerceIn(0.0, 1.0))
                    .toString()
                root.dispatchRawBridgeCommand(payload)
            }
        }
    }

    override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
        mutableMapOf(Live2DBridgeMessageEvent.NAME to mapOf("registrationName" to "onBridgeMessage"))

    override fun onDropViewInstance(view: RureaCallLive2DView) {
        view.release()
        super.onDropViewInstance(view)
    }
}

private class PassThroughWebView(context: Context) : WebView(context) {
    override fun onTouchEvent(event: MotionEvent?): Boolean = false
    override fun performClick(): Boolean = false
}

class RureaCallLive2DView(private val react: ThemedReactContext) : FrameLayout(react) {
    private val alive = AtomicBoolean(true)
    private var webView: PassThroughWebView? = null
    private var loaded = false
    private var bridgeReady = false
    private var messageId = 0

    private var desiredCallState: String = "idle"
    private var desiredBackgroundMode: String = "courtyard"
    private var desiredPaused: Boolean = false
    private var desiredReducedMotion: Boolean = false
    private var lastInterruptSeq: Int = 0
    private var pendingInterrupt: Boolean = false

    private val assetLoader: WebViewAssetLoader = WebViewAssetLoader.Builder()
        .setDomain(ASSET_DOMAIN)
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(react.applicationContext))
        .build()

    init {
        setBackgroundColor(Color.TRANSPARENT)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        isClickable = false
        isFocusable = false
        isLongClickable = false
    }

    override fun onInterceptTouchEvent(ev: MotionEvent?): Boolean = false

    override fun onTouchEvent(event: MotionEvent?): Boolean = false

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (!loaded && alive.get()) {
            post { ensureLoaded() }
        }
    }

    fun setCallState(mode: String?) {
        val next = normalizeCallMode(mode)
        if (next == desiredCallState) return
        desiredCallState = next
        if (bridgeReady) {
            sendCommandJson(JSONObject().put("type", "setCallState").put("mode", next).toString())
        }
    }

    fun setBackgroundMode(mode: String?) {
        val next = normalizeSceneMode(mode)
        if (next == desiredBackgroundMode) return
        desiredBackgroundMode = next
        if (bridgeReady) {
            sendCommandJson(JSONObject().put("type", "setBackgroundMode").put("mode", next).toString())
        }
    }

    fun setPaused(paused: Boolean) {
        if (paused == desiredPaused) return
        desiredPaused = paused
        if (bridgeReady) {
            sendCommandJson(JSONObject().put("type", "setPaused").put("paused", paused).toString())
        }
    }

    fun setReducedMotion(reduced: Boolean) {
        if (reduced == desiredReducedMotion) return
        desiredReducedMotion = reduced
        if (bridgeReady) {
            sendCommandJson(JSONObject().put("type", "setReducedMotion").put("enabled", reduced).toString())
        }
    }

    fun setInterruptSeq(seq: Int) {
        if (seq <= 0 || seq == lastInterruptSeq) return
        lastInterruptSeq = seq
        if (bridgeReady) {
            sendCommandJson(JSONObject().put("type", "interrupt").toString())
        } else {
            pendingInterrupt = true
        }
    }

    fun dispatchRawBridgeCommand(rawJson: String) {
        if (!alive.get() || !bridgeReady) return
        sendCommandJson(rawJson)
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    fun ensureLoaded() {
        if (loaded || !alive.get()) return
        loaded = true
        try {
            val web = PassThroughWebView(react)
            webView = web
            web.alpha = 0f
            web.setBackgroundColor(Color.TRANSPARENT)
            web.setLayerType(View.LAYER_TYPE_HARDWARE, null)
            web.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            web.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            web.isVerticalScrollBarEnabled = false
            web.isHorizontalScrollBarEnabled = false
            web.overScrollMode = View.OVER_SCROLL_NEVER
            web.isClickable = false
            web.isFocusable = false
            web.isFocusableInTouchMode = false
            web.isLongClickable = false
            web.setOnLongClickListener { true }

            web.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = false
                databaseEnabled = false
                allowFileAccess = false
                allowContentAccess = false
                // WebViewAssetLoader intercepts https://appassets.androidplatform.net inside
                // shouldInterceptRequest; external hosts are hard-blocked there with 403 Offline.
                blockNetworkLoads = false
                blockNetworkImage = false
                cacheMode = WebSettings.LOAD_NO_CACHE
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                setGeolocationEnabled(false)
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                mediaPlaybackRequiresUserGesture = true
            }

            web.webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) = request.deny()
                override fun onJsAlert(v: WebView?, url: String?, message: String?, result: JsResult): Boolean {
                    result.cancel(); return true
                }
                override fun onJsConfirm(v: WebView?, url: String?, message: String?, result: JsResult): Boolean {
                    result.cancel(); return true
                }
                override fun onJsPrompt(
                    v: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult,
                ): Boolean {
                    result.cancel(); return true
                }
                override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                    if (consoleMessage != null && consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                        Log.w(TAG, "console.error: ${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})")
                    }
                    return true
                }
            }

            web.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): WebResourceResponse {
                    val uri = request?.url ?: return forbiddenOffline()
                    if (uri.scheme == "https" && uri.host == ASSET_DOMAIN && uri.path == "/favicon.ico") {
                        return WebResourceResponse("image/x-icon", null, 204, "No Content", emptyMap(), ByteArrayInputStream(byteArrayOf()))
                    }
                    if (!isAllowedAssetUri(uri)) {
                        Log.w(TAG, "blocked non-local request: $uri")
                        return forbiddenOffline()
                    }
                    val response = assetLoader.shouldInterceptRequest(uri) ?: return notFoundOffline()
                    val mime = resolveMimeType(uri.path, response.mimeType)
                    if (mime != response.mimeType) {
                        response.mimeType = mime
                    }
                    return response
                }

                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = true

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?,
                ) {
                    if (request?.isForMainFrame == true) {
                        val desc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            error?.description?.toString() ?: "load error"
                        } else {
                            "load error"
                        }
                        Log.w(TAG, "main frame error: $desc")
                        emitSyntheticError("WEBVIEW_LOAD_ERROR", desc)
                    }
                }

                override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                    val crashed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        detail?.didCrash() == true
                    } else {
                        true
                    }
                    Log.w(TAG, "render process gone (didCrash=$crashed)")
                    destroyWebViewOnly()
                    emitSyntheticError("RENDER_PROCESS_GONE", "WebView render process gone (didCrash=$crashed)")
                    return true
                }
            }

            // Attach ReactNativeWebView BEFORE loadUrl so the WebGL2 module captures it at startup.
            web.addJavascriptInterface(Live2DJsBridge(alive) { raw ->
                post { handleBridgeMessage(raw) }
            }, "ReactNativeWebView")

            addView(web, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
            val entryUrl = "https://$ASSET_DOMAIN${ASSET_PREFIX}index.html?embed=1&bg=$desiredBackgroundMode"
            Log.i(TAG, "loading offline WebGL2 bundle: $entryUrl")
            web.loadUrl(entryUrl)
        } catch (error: Throwable) {
            Log.w(TAG, "failed to create WebView: ${error.message}")
            emitSyntheticError("WEBVIEW_INIT_FAILED", error.message ?: "WebView init failed")
        }
    }

    fun release() {
        if (!alive.compareAndSet(true, false)) return
        destroyWebViewOnly()
    }

    private fun hidePortrait() {
        bridgeReady = false
        webView?.animate()?.cancel()
        webView?.alpha = 0f
    }

    private fun destroyWebViewOnly() {
        hidePortrait()
        val web = webView ?: run {
            removeAllViews()
            return
        }
        webView = null
        runCatching { web.evaluateJavascript("window.RureaLive2DBridge&&window.RureaLive2DBridge.setPaused({paused:true});", null) }
        runCatching { removeView(web) }
        runCatching { web.removeJavascriptInterface("ReactNativeWebView") }
        runCatching { web.stopLoading() }
        runCatching { web.loadUrl("about:blank") }
        removeAllViews()
        // Allow about:blank to release WebGL2 textures/context cleanly before destroying the WebView.
        Handler(Looper.getMainLooper()).postDelayed({ runCatching { web.destroy() } }, 120L)
    }

    private fun handleBridgeMessage(raw: String) {
        if (!alive.get()) return
        val parsed = runCatching { JSONObject(raw) }.getOrNull()
        val type = parsed?.optString("type", "") ?: ""
        when (type) {
            "ready" -> {
                bridgeReady = true
                webView?.animate()?.alpha(1f)?.setDuration(if (desiredReducedMotion) 0L else 240L)?.start()
                Log.i(
                    TAG,
                    "ready loadMs=${parsed?.optInt("loadMs", -1)} renderer=${parsed?.optString("renderer", "")} " +
                        "bg=${parsed?.optString("activeBackground", "")} mode=${parsed?.optString("backgroundMode", "")} " +
                        "layers=${parsed?.optInt("layerCount", 0)} bytes=${parsed?.optInt("bundleBytes", 0)}",
                )
                syncDesiredState()
            }
            "stateChanged" -> {
                Log.i(
                    TAG,
                    "stateChanged mode=${parsed?.optString("mode", "")} bg=${parsed?.optString("activeBackground", "")} " +
                        "bgMode=${parsed?.optString("backgroundMode", "")} paused=${parsed?.optBoolean("paused", false)} " +
                        "reduced=${parsed?.optBoolean("reducedMotion", false)}",
                )
            }
            "error" -> {
                hidePortrait()
                Log.w(
                    TAG,
                    "renderer error code=${parsed?.optString("code", "")} msg=${parsed?.optString("message", "")}",
                )
            }
        }
        emitToReact(raw)
    }

    private fun syncDesiredState() {
        sendCommandJson(JSONObject().put("type", "setBackgroundMode").put("mode", desiredBackgroundMode).toString())
        sendCommandJson(JSONObject().put("type", "setReducedMotion").put("enabled", desiredReducedMotion).toString())
        sendCommandJson(JSONObject().put("type", "setCallState").put("mode", desiredCallState).toString())
        if (pendingInterrupt) {
            pendingInterrupt = false
            sendCommandJson(JSONObject().put("type", "interrupt").toString())
        }
        sendCommandJson(JSONObject().put("type", "setPaused").put("paused", desiredPaused).toString())
    }

    private fun sendCommandJson(json: String) {
        val web = webView ?: return
        if (!alive.get()) return
        val quoted = JSONObject.quote(json)
        val script = "window.dispatchEvent(new MessageEvent('message',{data:$quoted}));true;"
        runCatching { web.evaluateJavascript(script, null) }
    }

    private fun emitSyntheticError(code: String, message: String) {
        val raw = JSONObject()
            .put("type", "error")
            .put("code", code)
            .put("message", message.take(240))
            .put("recoverable", false)
            .toString()
        post {
            handleBridgeMessage(raw)
        }
    }

    private fun emitToReact(raw: String) {
        // Bridgeless may drop direct events. Both routes share an id, even when delivered out of order.
        val seq = ++messageId
        runCatching {
            react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("RureaCallLive2DEvent", Arguments.createMap().apply {
                    putInt("viewTag", id)
                    putInt("seq", seq)
                    putString("data", raw)
                })
        }.onFailure { Log.w(TAG, "Device event unavailable", it) }
        UIManagerHelper.getEventDispatcherForReactTag(react, id)?.dispatchEvent(
            Live2DBridgeMessageEvent(UIManagerHelper.getSurfaceId(this), id, raw, seq),
        )
    }

    companion object {
        private const val TAG = "RureaCallLive2D"
        internal const val ASSET_DOMAIN = "appassets.androidplatform.net"
        internal const val ASSET_PREFIX = "/assets/rurea-webgl2/"

        private val VALID_CALL_MODES = setOf("idle", "listening", "thinking", "speaking", "interrupted")
        private val VALID_SCENE_MODES = setOf("courtyard", "daylight", "auto")

        internal fun normalizeCallMode(mode: String?): String =
            mode?.takeIf { it in VALID_CALL_MODES } ?: "idle"

        internal fun normalizeSceneMode(mode: String?): String =
            mode?.takeIf { it in VALID_SCENE_MODES } ?: "courtyard"

        internal fun isAllowedAssetUri(uri: Uri): Boolean {
            if (uri.scheme != "https" || uri.host != ASSET_DOMAIN) return false
            val path = uri.path ?: return false
            if (path.contains("..")) return false
            return path.startsWith(ASSET_PREFIX)
        }

        internal fun resolveMimeType(path: String?, current: String?): String {
            val lower = path?.lowercase() ?: ""
            return when {
                lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
                lower.endsWith(".css") -> "text/css"
                lower.endsWith(".html") -> "text/html"
                lower.endsWith(".json") -> "application/json"
                lower.endsWith(".webp") -> "image/webp"
                lower.endsWith(".png") -> "image/png"
                lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
                else -> current?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
            }
        }

        private fun forbiddenOffline(): WebResourceResponse =
            WebResourceResponse("text/plain", "UTF-8", 403, "Offline", emptyMap(), ByteArrayInputStream(byteArrayOf()))

        private fun notFoundOffline(): WebResourceResponse =
            WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(byteArrayOf()))
    }
}

private class Live2DJsBridge(
    private val alive: AtomicBoolean,
    private val onMessage: (String) -> Unit,
) {
    @JavascriptInterface
    fun postMessage(raw: String?) {
        if (!alive.get() || raw.isNullOrEmpty()) return
        onMessage(raw)
    }
}

private class Live2DBridgeMessageEvent(
    surfaceId: Int,
    viewTag: Int,
    private val data: String,
    private val seq: Int,
) : Event<Live2DBridgeMessageEvent>(surfaceId, viewTag) {
    override fun getEventName(): String = NAME

    override fun getEventData() = Arguments.createMap().apply {
        putInt("viewTag", viewTag)
        putInt("seq", seq)
        putString("data", data)
    }

    companion object {
        const val NAME = "topBridgeMessage"
    }
}
