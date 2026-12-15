package com.dshpocket.agent

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.*
import androidx.webkit.*
import com.dshpocket.agent.core.*
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLConnection
import java.nio.file.Files
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.*
import org.json.JSONArray
import org.json.JSONObject

/** Tabs belong to a conversation. Only the main thread touches WebViews and the tab map. */
class RureaBrowserManager(
    private val app: Context,
    private val workspace: Workspace,
    private val outputs: OutputLibrary,
    threadId: String,
) {
    private val profileName = "rurea-" + UUID.nameUUIDFromBytes(threadId.toByteArray())

    private fun profile() = ProfileStore.getInstance().getOrCreateProfile(profileName)

    private class Tab(val view: WebView, val artifact: HtmlArtifact? = null) {
        val id = UUID.randomUUID().toString()
        var handoff = BrowserTakeoverMachine()
        var ready = CompletableFuture<Unit>()
        var error: String? = null
    }

    private data class HtmlArtifact(val name: String, val bytes: ByteArray) {
        val address = "https://${UUID.randomUUID()}.rurea-preview.invalid/index.html"
    }

    private val main = Handler(Looper.getMainLooper())
    private val tabs = linkedMapOf<String, Tab>()
    private var active: String? = null
    private var disposed = false
    private val script by lazy {
        app.assets.open("rurea-browser.js").bufferedReader().use { it.readText() }
    }
    private val key = "__rurea_" + UUID.randomUUID().toString().replace("-", "")

    companion object {
        private val attachedViews = ConcurrentHashMap<String, WebView>()

        private const val ARTIFACT_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
            "style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; " +
            "worker-src 'none'; base-uri 'none'; form-action 'none'"
        private const val ARTIFACT_GUARD = "for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport']) " +
            "Object.defineProperty(window,name,{value:undefined,configurable:false});"
        private const val MAX_HTML_BYTES = 2 * 1024 * 1024
        private const val PENDING_DELETIONS = "rurea-browser-profile-deletions"

        internal fun finishPendingDeletions(context: Context) {
            val pending = context.getSharedPreferences(PENDING_DELETIONS, Context.MODE_PRIVATE)
            if (pending.all.isEmpty() || !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return
            val store = ProfileStore.getInstance()
            for (name in pending.all.keys) {
                if (runCatching { name !in store.allProfileNames || store.deleteProfile(name) }.getOrDefault(false)) {
                    pending.edit().remove(name).apply()
                }
            }
        }

        fun view(id: String?): WebView? = id?.let(attachedViews::get)

        fun applyAppearance(web: WebView, dark: Boolean) {
            web.tag = dark
            val theme = if (dark) "dark" else "light"
            web.evaluateJavascript(
                """(() => {
                const root = document.documentElement;
                if (!root) return;
                const supported = root.dataset.rureaColorModes || getComputedStyle(root).colorScheme;
                if (supported.includes('light') && supported.includes('dark')) {
                    root.dataset.rureaColorModes = supported;
                    root.style.colorScheme = '$theme';
                }
            })()""",
                null,
            )
        }
    }

    private fun <T> ui(block: () -> T): T {
        if (Looper.myLooper() == Looper.getMainLooper()) return block()
        val task = FutureTask(Callable(block))
        main.post(task)
        return try {
            task.get(10, TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            task.cancel(false)
            Thread.currentThread().interrupt()
            throw e
        } catch (e: TimeoutException) {
            task.cancel(false)
            throw e
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun fail(code: String): Nothing = throw IllegalStateException(code)

    private fun url(value: String?): String {
        val check = BrowserSecurityPolicy.validateUrl(value)
        if (!check.allowed) fail(check.code ?: "BROWSER_URL_DENIED")
        return value!!.trim()
    }

    private fun tab(id: String?): Tab = ui { tabs[id ?: active] ?: fail("BROWSER_TAB_NOT_FOUND") }

    fun state(): JSONObject = state(includeArtifacts = true)

    private fun state(includeArtifacts: Boolean): JSONObject = ui {
        val visible = tabs.values.filter { includeArtifacts || it.artifact == null }
        val selected = visible.lastOrNull { it.id == active } ?: visible.lastOrNull()
        JSONObject()
            .put("activeTabId", selected?.id ?: JSONObject.NULL)
            .put(
                "tabs",
                JSONArray(
                    visible.map { t ->
                        JSONObject()
                            .put("id", t.id)
                            .put("url", if (t.artifact == null) t.view.url.orEmpty() else "")
                            .put("title", t.view.title.orEmpty().let { title ->
                                val artifact = t.artifact
                                if (artifact != null && (title.isBlank() || title.contains(".rurea-preview.invalid"))) artifact.name else title
                            })
                            .put("localArtifact", t.artifact != null)
                            .put("canGoBack", t.view.canGoBack())
                            .put("canGoForward", t.view.canGoForward())
                            .put("progress", t.view.progress)
                            .put(
                                "takeover",
                                when (t.handoff.state) {
                                    BrowserTakeoverMachine.State.IDLE -> JSONObject.NULL
                                    BrowserTakeoverMachine.State.NEEDS_USER -> "required"
                                    BrowserTakeoverMachine.State.HANDED_OVER -> "human"
                                },
                            )
                    }
                ),
            )
    }

    private fun create(artifact: HtmlArtifact? = null): Tab = ui {
        if (disposed) fail("BROWSER_SESSION_CLOSED")
        if (tabs.size >= 16) fail("BROWSER_TAB_LIMIT")
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
            fail("BROWSER_PROFILE_UNAVAILABLE")
        val web = WebView(app)
        WebViewCompat.setProfile(web, profileName)
        val t = Tab(web, artifact)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = artifact == null
            allowFileAccess = false
            allowContentAccess = false
            allowUniversalAccessFromFileURLs = false
            allowFileAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
        }
        profile().cookieManager.setAcceptThirdPartyCookies(web, false)
        if (artifact != null) {
            configureArtifact(web, artifact)
            return@ui attach(t)
        }
        WebViewCompat.addDocumentStartJavaScript(web, expression(JSONObject().put("op", "guard")), setOf("*"))
        web.webViewClient =
            object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                    !BrowserSecurityPolicy.validateUrl(request.url.toString()).allowed

                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? =
                    if (BrowserSecurityPolicy.validateUrl(request.url.toString()).allowed) null
                    else WebResourceResponse("text/plain", "utf-8", 403, "Denied", emptyMap(), null)

                override fun onPageStarted(view: WebView, target: String, favicon: Bitmap?) {
                    if (t.ready.isDone) t.ready = CompletableFuture()
                    t.error = null
                    if (!BrowserSecurityPolicy.validateUrl(target).allowed) {
                        t.error = "BROWSER_NAVIGATION_DENIED"
                        view.stopLoading()
                        t.ready.complete(Unit)
                    }
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceError,
                ) {
                    if (request.isForMainFrame) {
                        t.error = "BROWSER_NAVIGATION_FAILED"
                        t.ready.complete(Unit)
                    }
                }

                override fun onPageFinished(view: WebView, target: String) {
                    if (target != view.url || !BrowserSecurityPolicy.validateUrl(target).allowed)
                        return
                    val ready = t.ready
                    view.evaluateJavascript(expression(JSONObject().put("op", "guard"))) {
                        ready.complete(Unit)
                    }
                    view.tag?.let { applyAppearance(view, it == true) }
                    profile().cookieManager.flush()
                }
            }
        web.webChromeClient = WebChromeClient()
        attach(t)
    }

    private fun attach(t: Tab): Tab {
        tabs[t.id] = t
        active = t.id
        attachedViews[t.id] = t.view
        return t
    }

    private fun configureArtifact(web: WebView, artifact: HtmlArtifact) {
        with(web.settings) {
            blockNetworkLoads = true
            blockNetworkImage = true
            cacheMode = WebSettings.LOAD_NO_CACHE
            setGeolocationEnabled(false)
            setSupportMultipleWindows(true)
        }
        WebViewCompat.addDocumentStartJavaScript(web, ARTIFACT_GUARD, setOf("*"))
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onCreateWindow(view: WebView?, dialog: Boolean, gesture: Boolean, message: android.os.Message?) = false
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                if (request.isForMainFrame && request.method == "GET" && request.url.toString() == artifact.address) {
                    return WebResourceResponse("text/html", "UTF-8", 200, "OK", mapOf(
                        "Content-Security-Policy" to ARTIFACT_CSP,
                        "Cache-Control" to "no-store",
                        "X-Content-Type-Options" to "nosniff",
                        "X-DNS-Prefetch-Control" to "off",
                        "Referrer-Policy" to "no-referrer",
                    ), ByteArrayInputStream(artifact.bytes))
                }
                return WebResourceResponse("text/plain", "UTF-8", 403, "Offline", emptyMap(), ByteArrayInputStream(byteArrayOf()))
            }

            override fun onPageStarted(view: WebView, target: String, favicon: Bitmap?) {
                if (target != artifact.address) view.stopLoading()
            }
        }
    }

    internal fun openArtifact(source: OutputLibrary, relative: String): JSONObject {
        val file = source.resolve(relative)
        val name = file.fileName.toString()
        if (!name.endsWith(".html", ignoreCase = true) && !name.endsWith(".htm", ignoreCase = true)) {
            fail("BROWSER_ARTIFACT_NOT_HTML")
        }
        val size = Files.size(file)
        if (size > MAX_HTML_BYTES) fail("BROWSER_ARTIFACT_TOO_LARGE")
        val bytes = Files.newInputStream(file, java.nio.file.LinkOption.NOFOLLOW_LINKS).use { input ->
            val document = ByteArray(size.toInt())
            var offset = 0
            while (offset < document.size) {
                val count = input.read(document, offset, document.size - offset)
                if (count <= 0) fail("BROWSER_ARTIFACT_CHANGED")
                offset += count
            }
            if (input.read() != -1) fail("BROWSER_ARTIFACT_CHANGED")
            document
        }
        val artifact = HtmlArtifact(name, bytes)
        return ui {
            val tab = create(artifact)
            tab.view.loadUrl(artifact.address)
            state()
        }
    }

    private fun webTab(id: String?): Tab = ui {
        val selected = if (id != null) tabs[id] else tabs[active]?.takeIf { it.artifact == null }
            ?: tabs.values.lastOrNull { it.artifact == null }
        selected?.takeIf { it.artifact == null } ?: fail("BROWSER_TAB_NOT_FOUND")
    }

    private fun navigate(t: Tab, address: String) = ui {
        if (t.artifact != null) fail("BROWSER_NAVIGATION_DENIED")
        url(address)
        t.ready.complete(Unit)
        t.ready = CompletableFuture()
        t.error = null
        t.view.loadUrl(address)
    }

    private fun expression(request: JSONObject) =
        "(" + script + ")(" + JSONObject.quote(key) + "," + request.toString() + ")"

    private fun dom(t: Tab, request: JSONObject, beforeRead: () -> Unit = {}): JSONObject {
        val reply = CompletableFuture<JSONObject>()
        ui {
            if (tabs[t.id] !== t) fail("BROWSER_TAB_NOT_FOUND")
            url(t.view.url)
            beforeRead()
            t.view.evaluateJavascript(expression(request)) { raw ->
                runCatching { JSONObject(raw) }
                    .onSuccess(reply::complete)
                    .onFailure(reply::completeExceptionally)
            }
        }
        return reply.get(8, TimeUnit.SECONDS).also {
            if (it.has("error")) fail(it.getString("error"))
        }
    }

    private fun snapshot(t: Tab, beforeRead: () -> Unit = {}): JSONObject {
        ui { t.ready }.get(20, TimeUnit.SECONDS)
        ui { t.error }?.let(::fail)
        val page = dom(t, JSONObject().put("op", "page"), beforeRead)
        return JSONObject(BrowserPageExtractor.project(page.toString()).toString())
    }

    internal data class BriefPage(val id: String, val address: String, val navigation: CompletableFuture<Unit>)
    internal fun selectedBriefPage(): BriefPage? = ui {
        tabs[active]?.takeIf { it.artifact == null && it.handoff.state == BrowserTakeoverMachine.State.IDLE }?.let { t ->
            t.view.url?.let { BriefPage(t.id, it, t.ready) }
        }
    }
    internal fun readBriefPage(selected: BriefPage, beforeRead: () -> Unit): String {
        check(selectedBriefPage() == selected) { "浏览器页面已变更" }
        val page = snapshot(tab(selected.id)) {
            beforeRead()
            check(selectedBriefPage() == selected) { "浏览器页面已变更" }
        }
        check(selectedBriefPage() == selected && page.optString("url") == selected.address && !challenged(page)) { "页面不可读取" }
        return page.optString("title") + "\n" + page.optString("text").take(16000)
    }

    private fun challenged(page: JSONObject) =
        page.optBoolean("loginWall") || page.optBoolean("captcha")

    private fun close(t: Tab, force: Boolean = false) = ui {
        if (!force && t.handoff.state != BrowserTakeoverMachine.State.IDLE) fail("BROWSER_HANDOFF_PENDING")
        tabs.remove(t.id)
        attachedViews.remove(t.id)
        t.ready.complete(Unit)
        (t.view.parent as? ViewGroup)?.removeView(t.view)
        t.view.stopLoading()
        t.view.destroy()
        if (active == t.id) active = tabs.keys.lastOrNull()
    }

    private fun clearProfile(finished: CompletableFuture<Unit>) {
        val current = profile()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            WebStorageCompat.deleteBrowsingData(current.webStorage) { finished.complete(Unit) }
        } else {
            current.webStorage.deleteAllData()
            current.cookieManager.removeAllCookies {
                current.cookieManager.flush()
                finished.complete(Unit)
            }
        }
    }

    fun dispose() {
        val finished = CompletableFuture<Unit>()
        ui {
            tabs.values.toList().forEach { close(it, force = true) }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) && profileName in ProfileStore.getInstance().allProfileNames) {
                val pending = app.getSharedPreferences(PENDING_DELETIONS, Context.MODE_PRIVATE)
                check(pending.edit().putBoolean(profileName, true).commit())
                // Chromium can hold a profile until process exit, even after its last WebView is destroyed.
                finishPendingDeletions(app)
                if (pending.contains(profileName)) clearProfile(finished) else finished.complete(Unit)
            } else finished.complete(Unit)
            disposed = true
        }
        finished.get(10, TimeUnit.SECONDS)
    }

    fun command(
        action: String,
        id: String?,
        arg: String?,
        resume: (String) -> Boolean,
    ): JSONObject {
        when (action) {
            "new_tab" -> create()
            "open" -> {
                val target = url(arg)
                navigate(if (id == null) create() else tab(id), target)
            }
            "select" -> ui { active = tab(id).id }
            "back" -> ui { tab(id).view.goBack() }
            "forward" -> ui { tab(id).view.goForward() }
            "reload" -> ui { tab(id).view.reload() }
            "close" -> close(tab(id))
            "takeover" ->
                ui {
                    val t = webTab(id)
                    active = t.id
                    t.handoff.handOver()
                }
            "handback" -> {
                val t = webTab(id)
                if (
                    ui { t.handoff.state } != BrowserTakeoverMachine.State.HANDED_OVER ||
                        challenged(snapshot(t))
                )
                    fail("BROWSER_VERIFICATION_INCOMPLETE")
                ui { profile().cookieManager.flush() }
                if (!resume(t.id)) fail("BROWSER_HANDOFF_EXPIRED")
            }
            "clear_site_data" -> {
                val finished = CompletableFuture<Unit>()
                ui {
                    if (tabs.values.any { it.handoff.state != BrowserTakeoverMachine.State.IDLE })
                        fail("BROWSER_HANDOFF_PENDING")
                    for (item in tabs.values.toList()) {
                        item.view.clearCache(true)
                        item.view.clearHistory()
                        item.view.clearFormData()
                        close(item)
                    }
                    clearProfile(finished)
                }
                finished.get(10, TimeUnit.SECONDS)
            }
            else -> fail("BROWSER_UNKNOWN_COMMAND")
        }
        return state()
    }

    private data class Target(
        val tab: String,
        val document: String,
        val url: String,
        val control: String?,
        val fileDigest: String?,
    )

    inner class Run(
        private val mode: () -> BrowserMode,
        private val handoff: (String, String) -> Boolean,
    ) : BrowserToolHost {
        private val approvedTargets = ConcurrentHashMap<String, Target>()

        private fun inspect(
            action: BrowserAction,
            args: Map<String, Any?>,
        ): Pair<BrowserDecision, Target?> {
            if (action == BrowserAction.OPEN) {
                url(args["url"] as? String)
                return BrowserDecision(true) to null
            }
            if (
                action in
                    setOf(BrowserAction.LIST_TABS, BrowserAction.CLOSE_TAB, BrowserAction.READ_PAGE)
            )
                return BrowserDecision(true) to null
            val relative =
                if (action in setOf(BrowserAction.UPLOAD, BrowserAction.DOWNLOAD))
                    BrowserSecurityPolicy.validateWorkspacePath(args["path"] as? String)
                else null
            val t = webTab(args["tabId"] as? String)
            val page = snapshot(t)
            val ref = args["ref"] as? String
            val raw = ref?.let { findControl(page, it) }
            if (
                action in setOf(BrowserAction.UPLOAD, BrowserAction.TYPE, BrowserAction.CLICK) &&
                    raw == null
            )
                fail("BROWSER_CONTROL_NOT_FOUND")
            val control =
                raw?.let {
                    BrowserControl(
                        it.getString("ref"),
                        it.getString("kind"),
                        it.optString("label"),
                        it.optString("name"),
                        isPassword = it.optBoolean("isPassword"),
                        payment = it.optBoolean("payment"),
                        submit = it.optBoolean("submit"),
                        href = it.optString("href"),
                    )
                }
            val decision =
                BrowserSecurityPolicy.decide(
                    mode(),
                    action,
                    BrowserTab(t.id, "", page.getString("url")),
                    control,
                )
            if (!decision.allowed) return decision to null
            if (challenged(page)) return BrowserDecision(true) to null
            for (name in listOf("destination", "href")) if (raw != null && !raw.isNull(name))
                url(raw.getString(name))
            if (action == BrowserAction.DOWNLOAD) downloadUrl(raw, args, page)
            if (action == BrowserAction.UPLOAD && raw?.optString("type") != "file")
                fail("BROWSER_UPLOAD_CONTROL_DENIED")
            val digest =
                if (action == BrowserAction.UPLOAD) digest(uploadBytes(relative!!)) else null
            if (action == BrowserAction.DOWNLOAD && Files.exists(workspace.resolve(relative!!)))
                fail("BROWSER_FILE_EXISTS")
            return decision to
                Target(
                    t.id,
                    page.getString("documentId"),
                    page.getString("url"),
                    raw?.toString(),
                    digest,
                )
        }

        fun verdict(
            action: BrowserAction,
            call: ToolCall,
            voice: Boolean,
        ): ActionSafetyPolicy.Verdict =
            try {
                val args = call.arguments
                val (d, target) = inspect(action, args)
                val tier =
                    when {
                        !d.allowed -> ActionSafetyPolicy.Tier.HARD_DENY
                        d.approvalRequired -> ActionSafetyPolicy.Tier.REQUIRE_APPROVAL
                        else -> ActionSafetyPolicy.Tier.AUTONOMOUS
                    }
                if ((voice || tier == ActionSafetyPolicy.Tier.REQUIRE_APPROVAL) && target != null)
                    approvedTargets[call.id] = target
                val host = target?.url?.let { URL(it).host }.orEmpty()
                val label = target?.control?.let { JSONObject(it).optString("label") }.orEmpty()
                ActionSafetyPolicy.Verdict(
                    tier,
                    d.code ?: "BROWSER_LOCAL_CONTROL",
                    listOf(host, label, args["path"] as? String)
                        .filterNot { it.isNullOrBlank() }
                        .joinToString(" · "),
                )
            } catch (e: Exception) {
                ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.HARD_DENY, code(e), "浏览器拒绝此操作")
            }

        override fun call(action: BrowserAction, call: ToolCall, approved: Boolean): ToolOutput =
            try {
                executeAction(action, call, approved)
            } catch (e: Exception) {
                ToolOutput(ToolStatus.DENIED, code(e))
            }

        private fun executeAction(
            action: BrowserAction,
            call: ToolCall,
            approved: Boolean,
        ): ToolOutput {
            val args = call.arguments
            val (d, target) = inspect(action, args)
            if (!d.allowed) fail(d.code ?: "BROWSER_DENIED")
            val bound = approvedTargets.remove(call.id)
            if (d.approvalRequired && (!approved || bound == null || bound != target))
                fail("BROWSER_APPROVAL_REQUIRED")
            if (approved && bound != null && bound != target) fail("BROWSER_STALE_APPROVAL")
            if (action == BrowserAction.LIST_TABS) return ok(state(includeArtifacts = false))
            val id = args["tabId"] as? String
            val t =
                if (action == BrowserAction.OPEN && id == null) create() else webTab(target?.tab ?: id)
            if (action == BrowserAction.CLOSE_TAB) {
                close(t)
                return ok(state(includeArtifacts = false))
            }
            if (action == BrowserAction.OPEN) navigate(t, url(args["url"] as? String))
            var page = snapshot(t)
            if (challenged(page)) {
                if (mode() == BrowserMode.UNATTENDED) fail("UNATTENDED_HANDOFF_DENIED")
                val reason = if (page.optBoolean("captcha")) "网页需要你亲自完成验证" else "网页需要你亲自登录"
                ui {
                    active = t.id
                    t.handoff.requireUser(reason)
                }
                try {
                    if (!handoff(reason, t.id)) fail("BROWSER_HANDOFF_CANCELLED")
                } finally {
                    ui { t.handoff = BrowserTakeoverMachine() }
                }
                page = snapshot(t)
                if (challenged(page)) fail("BROWSER_HANDOFF_REQUIRED")
                if (action !in setOf(BrowserAction.OPEN, BrowserAction.READ_PAGE))
                    fail("BROWSER_PAGE_CHANGED_READ_AGAIN")
            }
            if (action == BrowserAction.READ_PAGE) return ok(page)
            if (action == BrowserAction.OPEN) return ok(state(includeArtifacts = false).put("tabId", t.id))
            if (
                target == null ||
                    target.document != page.getString("documentId") ||
                    target.url != page.getString("url")
            )
                fail("BROWSER_STALE_DOCUMENT")
            val raw = target.control?.let(::JSONObject)
            val request =
                JSONObject()
                    .put("url", target.url)
                    .put("documentId", target.document)
                    .put("ref", args["ref"])
                    .put("identity", raw)
            when (action) {
                BrowserAction.DOWNLOAD ->
                    return download(
                        downloadUrl(raw, args, page),
                        BrowserSecurityPolicy.validateWorkspacePath(args["path"] as? String),
                    )
                BrowserAction.UPLOAD -> {
                    val relative =
                        BrowserSecurityPolicy.validateWorkspacePath(args["path"] as? String)
                    val bytes = uploadBytes(relative)
                    if (digest(bytes) != target.fileDigest) fail("BROWSER_UPLOAD_FILE_CHANGED")
                    request
                        .put("op", "upload")
                        .put(
                            "bytes",
                            android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
                        )
                        .put("filename", relative.substringAfterLast('/'))
                        .put(
                            "mime",
                            URLConnection.guessContentTypeFromName(relative)
                                ?: "application/octet-stream",
                        )
                }
                BrowserAction.TYPE ->
                    request
                        .put("op", "type")
                        .put("text", args["text"] as? String ?: fail("BROWSER_TEXT_REQUIRED"))
                BrowserAction.CLICK -> request.put("op", "click")
                BrowserAction.SCROLL ->
                    request.put("op", "scroll").put("up", args["direction"] == "up")
                else -> fail("BROWSER_UNKNOWN_ACTION")
            }
            return ok(dom(t, request))
        }
    }

    private fun ok(value: JSONObject) = ToolOutput(ToolStatus.OK, value.toString())

    private fun code(e: Exception) =
        e.message?.takeIf { Regex("[A-Z][A-Z_0-9]{2,80}").matches(it) }
            ?: "BROWSER_OPERATION_FAILED"

    private fun findControl(page: JSONObject, ref: String): JSONObject {
        val controls = page.getJSONArray("controls")
        return (0 until controls.length())
            .map { controls.getJSONObject(it) }
            .firstOrNull { it.optString("ref") == ref } ?: fail("BROWSER_CONTROL_NOT_FOUND")
    }

    private fun downloadUrl(
        control: JSONObject?,
        args: Map<String, Any?>,
        page: JSONObject,
    ): String {
        val href = control?.takeUnless { it.isNull("href") }?.getString("href")
        val supplied = args["url"] as? String
        if (control != null && (href == null || (supplied != null && supplied != href)))
            fail("BROWSER_DOWNLOAD_LINK_CHANGED")
        return url(href ?: supplied ?: page.getString("url"))
    }

    private fun uploadBytes(relative: String): ByteArray {
        val path = workspace.storageForRead(relative).resolve(relative)
        if (!Files.isRegularFile(path) || Files.size(path) !in 1..4_194_304)
            fail("BROWSER_UPLOAD_FILE_DENIED")
        return ByteArrayOutputStream().use { out ->
            Files.newInputStream(path).use { MediaPipeline.copy(it, out, 4_194_304) }
            out.toByteArray()
        }
    }

    private fun digest(bytes: ByteArray) =
        android.util.Base64.encodeToString(
            MessageDigest.getInstance("SHA-256").digest(bytes),
            android.util.Base64.NO_WRAP,
        )

    private fun download(address: String, relative: String): ToolOutput {
        val dest = workspace.resolve(relative)
        Files.createDirectories(dest.parent)
        val temp = Files.createTempFile(dest.parent, ".browser-", ".part")
        try {
            var next = address
            repeat(6) {
                val checked = url(next)
                val connection = URL(checked).openConnection() as HttpURLConnection
                try {
                    connection.instanceFollowRedirects = false
                    connection.connectTimeout = 10000
                    connection.readTimeout = 15000
                    ui { profile().cookieManager.getCookie(checked) }
                        ?.let { connection.setRequestProperty("Cookie", it) }
                    val status = connection.responseCode
                    if (status in listOf(301, 302, 303, 307, 308)) {
                        val location =
                            connection.getHeaderField("Location") ?: fail("BROWSER_REDIRECT_DENIED")
                        next = url(URL(URL(checked), location).toString())
                        return@repeat
                    }
                    if (status !in 200..299) fail("BROWSER_DOWNLOAD_FAILED")
                    connection.inputStream.use { input ->
                        Files.newOutputStream(temp).use {
                            MediaPipeline.copy(input, it, 32L * 1024 * 1024)
                        }
                    }
                    val item =
                        synchronized(workspace) {
                            if (workspace.resolve(relative) != dest || Files.exists(dest))
                                fail("BROWSER_FILE_EXISTS")
                            try {
                                Files.createLink(dest, temp)
                            } catch (e: java.nio.file.FileAlreadyExistsException) {
                                fail("BROWSER_FILE_EXISTS")
                            } catch (e: java.nio.file.FileSystemException) {
                                Files.move(temp, dest)
                            }
                            try {
                                outputs.record(relative)
                            } catch (e: Exception) {
                                Files.deleteIfExists(dest)
                                throw e
                            }
                        }
                    return ToolOutput(ToolStatus.OK, item.toJsonString(), deliverable = item)
                } finally {
                    connection.disconnect()
                }
            }
            fail("BROWSER_REDIRECT_LIMIT")
        } finally {
            Files.deleteIfExists(temp)
        }
    }
}
