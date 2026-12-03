package com.dshpocket.agent

import android.annotation.SuppressLint
import android.graphics.Color
import android.view.View
import android.webkit.*
import android.widget.LinearLayout
import android.widget.TextView
import com.dshpocket.agent.core.MiniAppStore
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import kotlinx.serialization.json.*
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean

class MiniAppViewManager : SimpleViewManager<MiniAppView>() {
    override fun getName() = "RureaMiniAppView"
    override fun createViewInstance(context: ThemedReactContext) = MiniAppView(context)
    @ReactProp(name = "page") fun page(view: MiniAppView, page: ReadableMap?) = view.show(page)
    override fun onDropViewInstance(view: MiniAppView) { view.close(); super.onDropViewInstance(view) }
}

class MiniAppView(private val react: ThemedReactContext) : LinearLayout(react) {
    private var web: WebView? = null
    private var active: AtomicBoolean? = null
    init { orientation = VERTICAL }
    fun close() {
        active?.set(false)
        web?.let { removeView(it); it.removeJavascriptInterface("MiniAppHost"); it.stopLoading(); it.destroy() }
        web = null; removeAllViews()
    }
    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    @Suppress("DEPRECATION")
    fun show(page: ReadableMap?) {
        close()
        if (page == null) return
        val status = TextView(react)
        status.text = "数据仅保存在本机"
        status.setPadding(16, 6, 16, 6)
        addView(status, LayoutParams(-1, -2))
        try {
            val id = MiniAppStore.id(requireNotNull(page.getString("id")))
            val store = AgentRuntime.get(react).miniApps
            val (definition, lease) = store.open(id)
            val theme = if (page.getBoolean("dark")) "dark" else "warm"
            fun color(name: String) = requireNotNull(page.getString(name)).also { require(it.matches(Regex("#[a-fA-F0-9]{6}"))) }
            val bg = color("bg"); val ink = color("text"); val accent = color("accent"); val surface = color("surface")
            status.setTextColor(Color.parseColor(ink)); status.setBackgroundColor(Color.parseColor(surface))
            val alive = AtomicBoolean(true); active = alive
            val receipt = java.util.concurrent.atomic.AtomicReference("")
            fun blocked(kind: String = "外联请求") {
                if (receipt.getAndSet(kind) != kind) post { if (alive.get()) {
                    status.text = "离线保护已拦截" + kind
                    android.util.Log.i("RureaMiniApp", "已拦截" + kind)
                } }
            }
            val view = WebView(react); web = view
            view.setBackgroundColor(Color.parseColor(bg))
            view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            view.isLongClickable = false
            view.setOnLongClickListener { true }
            view.settings.apply {
                allowFileAccess = false; allowContentAccess = false
                allowFileAccessFromFileURLs = false; allowUniversalAccessFromFileURLs = false
                blockNetworkLoads = true; blockNetworkImage = true; cacheMode = WebSettings.LOAD_NO_CACHE
                javaScriptCanOpenWindowsAutomatically = false; setSupportMultipleWindows(true)
                domStorageEnabled = false; databaseEnabled = false; setGeolocationEnabled(false)
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW; javaScriptEnabled = true
            }
            view.webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) = request.deny()
                override fun onCreateWindow(v: WebView?, dialog: Boolean, gesture: Boolean, message: android.os.Message?): Boolean { blocked(); return false }
                override fun onJsAlert(v: WebView?, url: String?, message: String?, result: JsResult): Boolean { result.cancel(); return true }
                override fun onJsConfirm(v: WebView?, url: String?, message: String?, result: JsResult): Boolean { result.cancel(); return true }
                override fun onJsPrompt(v: WebView?, url: String?, message: String?, default: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
            }
            val pageUrl = "https://" + java.util.UUID.randomUUID() + ".invalid/index.html"
            var document = ByteArray(0)
            val firstLoad = AtomicBoolean(true)
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(v: WebView?, request: WebResourceRequest?): WebResourceResponse {
                    if (request?.isForMainFrame == true && request.method == "GET" && request.url.toString() == pageUrl && firstLoad.compareAndSet(true, false)) {
                        return WebResourceResponse("text/html", "UTF-8", 200, "OK", mapOf(
                            "Content-Security-Policy" to "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'",
                            "Cache-Control" to "no-store", "X-DNS-Prefetch-Control" to "off", "Referrer-Policy" to "no-referrer"), ByteArrayInputStream(document))
                    }
                    blocked(); return WebResourceResponse("text/plain", "UTF-8", 403, "Offline", emptyMap(), ByteArrayInputStream(byteArrayOf()))
                }
                override fun shouldOverrideUrlLoading(v: WebView?, request: WebResourceRequest?): Boolean { blocked("外部跳转"); return true }
                override fun shouldOverrideUrlLoading(v: WebView?, url: String?): Boolean { blocked("外部跳转"); return true }
            }
            view.setDownloadListener { _, _, _, _, _ -> blocked() }
            view.addJavascriptInterface(MiniAppBridge(store, id, lease, theme, alive) { blocked() }, "MiniAppHost")
            val motion = if (page.getBoolean("reduced")) "*{animation:none!important;transition:none!important;scroll-behavior:auto!important}" else ""
            val scheme = if (theme == "dark") "dark" else "light"
            val bootstrap = """<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="x-dns-prefetch-control" content="off">
                <style>:root{--bg:$bg;--surface:$surface;--text:$ink;--accent:$accent;color-scheme:$scheme}body{background:var(--bg);color:var(--text);font:16px/1.5 sans-serif;margin:16px}button,input,select{min-height:44px}button{color:var(--accent)}$motion</style><script>
                (()=>{const host=MiniAppHost;const call=(name,args)=>{const raw=JSON.stringify([name,...args]);if(raw.length>32768)throw Error('数据过大');const r=JSON.parse(host.call(raw));if(r.error)throw Error(r.error);return r.value};
                const api={};for(const name of ['getData','setData','listRecords','appendRecord','deleteRecord','getTheme'])api[name]=(...args)=>call(name,args);
                Object.defineProperty(window,'RureaMiniApp',{value:Object.freeze(api)});
                for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport','Worker','SharedWorker','open'])Object.defineProperty(window,name,{value:undefined,configurable:false});
                addEventListener('securitypolicyviolation',()=>host.blocked());})();</script>"""
            addView(view, LayoutParams(-1, 0, 1f))
            document = (bootstrap + definition.getValue("html").jsonPrimitive.content).toByteArray()
            view.loadUrl(pageUrl)
        } catch (failure: Exception) { status.text = failure.message ?: "无法打开小工具"; status.visibility = View.VISIBLE }
    }
}

internal class MiniAppBridge(private val store: MiniAppStore, private val id: String, private val lease: Any,
    private val theme: String, private val alive: AtomicBoolean, private val report: () -> Unit) {
    @JavascriptInterface fun blocked() { if (alive.get()) report() }
    @JavascriptInterface fun call(raw: String): String = try {
        val args = MiniAppStore.parse(raw, 32768).jsonArray
        fun str(i: Int) = args[i].jsonPrimitive.let { require(it.isString); it.content }
        val value = store.withPage(id, lease) {
            check(alive.get())
            when (str(0)) {
                "getData" -> { require(args.size == 2); data(id).getValue("kv").jsonObject[MiniAppStore.key(str(1))] ?: JsonNull }
                "setData" -> { require(args.size == 3); set(id, str(1), args[2], true); JsonPrimitive(true) }
                "listRecords" -> { require(args.size == 1); data(id).getValue("records") }
                "appendRecord" -> { require(args.size == 2); append(id, args[1]) }
                "deleteRecord" -> { require(args.size == 2); removeRecord(id, str(1)); JsonPrimitive(true) }
                "getTheme" -> { require(args.size == 1); JsonPrimitive(theme) }
                else -> error("未知的小工具操作")
            }
        }
        buildJsonObject { put("value", value) }.toString()
    } catch (failure: Exception) { buildJsonObject { put("error", failure.message?.take(160) ?: "无效的请求") }.toString() }
}
