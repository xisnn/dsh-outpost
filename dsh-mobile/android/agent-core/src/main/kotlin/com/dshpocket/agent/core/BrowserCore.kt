package com.dshpocket.agent.core

import java.net.URI
import kotlinx.serialization.json.*

enum class BrowserMode {
    STRICT,
    BALANCED,
    FULL_ACCESS,
    UNATTENDED,
}

enum class BrowserAction {
    OPEN,
    READ_PAGE,
    CLICK,
    TYPE,
    SCROLL,
    DOWNLOAD,
    UPLOAD,
    LIST_TABS,
    CLOSE_TAB,
}

data class BrowserTab(
    val id: String,
    val title: String,
    val url: String,
    val progress: Int = 0,
    val canGoBack: Boolean = false,
    val canGoForward: Boolean = false,
    val handoff: Boolean = false,
)

data class BrowserControl(
    val ref: String,
    val kind: String,
    val label: String,
    val name: String? = null,
    val value: String = "",
    val isPassword: Boolean = false,
    val payment: Boolean = false,
    val submit: Boolean = false,
    val href: String? = null,
)

data class BrowserDecision(
    val allowed: Boolean,
    val approvalRequired: Boolean = false,
    val code: String? = null,
)

object BrowserSecurityPolicy {
    private val dangerousSchemes =
        setOf(
            "javascript",
            "data",
            "file",
            "content",
            "intent",
            "blob",
            "about",
            "chrome",
            "android-app",
            "market",
            "mailto",
            "tel",
            "sms",
            "upi",
            "alipay",
            "weixin",
            "paypal",
        )
    private val paymentHost =
        Regex(
            "(?i)(^|[.\\-])(bank|banking|payment|payments|pay|checkout|wallet|billing|finance|fintech|paypal|alipay|venmo|cashapp)([.\\-]|$)"
        )
    private val financialDomains =
        setOf(
            "stripe.com",
            "squareup.com",
            "cash.app",
            "braintreegateway.com",
            "unionpay.com",
            "tenpay.com",
            "bankofamerica.com",
            "chase.com",
            "wellsfargo.com",
            "citi.com",
            "hsbc.com",
            "barclays.co.uk",
            "icbc.com.cn",
            "ccb.com",
            "cmbchina.com",
            "abchina.com",
            "boc.cn",
            "bankcomm.com",
            "psbc.com",
        )
    private val paymentText =
        Regex(
            "(?i)\\b(pay|payment|checkout|confirm payment|place order|purchase|bank transfer|credit card|debit card)\\b|支付|付款|转账|银行卡|結帳|结账"
        )
    private val passwordText =
        Regex("(?i)password|passwd|passcode|one[- ]?time[- ]?code|otp|pin|验证码|密码|口令")

    fun validateUrl(raw: String?): BrowserDecision {
        val value = raw?.trim().orEmpty()
        if (value.length > 4096 || '\\' in value || value.any(Char::isISOControl))
            return BrowserDecision(false, code = "BROWSER_URL_DENIED")
        val uri =
            runCatching { URI(value) }.getOrNull()
                ?: return BrowserDecision(false, code = "BROWSER_URL_DENIED")
        val scheme = uri.scheme?.lowercase()
        if (scheme !in setOf("http", "https") || scheme in dangerousSchemes)
            return BrowserDecision(false, code = "BROWSER_SCHEME_DENIED")
        if (
            uri.rawUserInfo != null ||
                uri.host.isNullOrBlank() ||
                uri.port !in -1..65535 ||
                uri.port == 0
        )
            return BrowserDecision(false, code = "BROWSER_URL_DENIED")
        if (SoulPersonaPolicy.reserved(value)) return BrowserDecision(false, code = SoulPersonaPolicy.RESERVED)
        if (isFinancialUrl(value))
            return BrowserDecision(false, code = "PAYMENT_BANK_HARD_DENIED")
        return BrowserDecision(true)
    }

    fun isFinancialUrl(value: String?): Boolean {
        val uri = runCatching { URI(value ?: return false) }.getOrNull() ?: return false
        return uri.host?.let(::isPaymentHost) == true || AppShortcutPolicy.isPaymentArgument(uri.path) ||
            AppShortcutPolicy.isPaymentArgument(uri.query)
    }

    fun isPaymentHost(host: String): Boolean {
        val domain = host.lowercase().trimEnd('.')
        return paymentHost.containsMatchIn(domain) ||
            financialDomains.any { domain == it || domain.endsWith("." + it) }
    }

    fun isPaymentText(text: String?): Boolean =
        !text.isNullOrBlank() &&
            (paymentText.containsMatchIn(text) || ActionSafetyPolicy.isPaymentText(text))

    fun isPasswordField(control: BrowserControl): Boolean =
        control.isPassword || passwordText.containsMatchIn(control.name.orEmpty())

    fun isPaymentControl(control: BrowserControl): Boolean =
        control.payment || isPaymentText(control.label)

    fun decide(
        mode: BrowserMode,
        action: BrowserAction,
        tab: BrowserTab? = null,
        control: BrowserControl? = null,
    ): BrowserDecision {
        if (tab?.url?.let(SoulPersonaPolicy::reserved) == true || control?.href?.let(SoulPersonaPolicy::reserved) == true)
            return BrowserDecision(false, code = SoulPersonaPolicy.RESERVED)
        if (isFinancialUrl(tab?.url) || isFinancialUrl(control?.href))
            return BrowserDecision(false, code = "PAYMENT_BANK_HARD_DENIED")
        if (control != null && isPasswordField(control))
            return BrowserDecision(false, code = "PASSWORD_FIELD_DENIED")
        if (control != null && isPaymentControl(control))
            return BrowserDecision(false, code = "PAYMENT_HARD_DENIED")
        if (
            action == BrowserAction.CLICK &&
                control != null &&
                (control.submit || ActionSafetyPolicy.isOutwardText(control.label))
        ) {
            return when (mode) {
                BrowserMode.UNATTENDED -> BrowserDecision(false, code = "UNATTENDED_SUBMIT_DENIED")
                BrowserMode.STRICT,
                BrowserMode.BALANCED ->
                    BrowserDecision(
                        true,
                        approvalRequired = true,
                        code = "FORM_SUBMIT_APPROVAL_REQUIRED",
                    )
                BrowserMode.FULL_ACCESS -> BrowserDecision(true)
            }
        }
        if (action == BrowserAction.UPLOAD) {
            return when (mode) {
                BrowserMode.UNATTENDED ->
                    BrowserDecision(false, code = "UNATTENDED_FILE_TRANSFER_DENIED")
                BrowserMode.STRICT,
                BrowserMode.BALANCED ->
                    BrowserDecision(
                        true,
                        approvalRequired = true,
                        code = "FILE_TRANSFER_APPROVAL_REQUIRED",
                    )
                BrowserMode.FULL_ACCESS -> BrowserDecision(true)
            }
        }
        return BrowserDecision(true)
    }

    fun validateWorkspacePath(raw: String?): String {
        val value = raw?.trim().orEmpty()
        val decoded =
            if ('%' in value)
                runCatching { java.net.URLDecoder.decode(value.replace("+", "%2B"), "UTF-8") }
                    .getOrDefault(value)
            else value
        require(!SoulPersonaPolicy.reserved(value) && !SoulPersonaPolicy.reserved(decoded)) {
            SoulPersonaPolicy.RESERVED
        }
        require(
            decoded == value ||
                decoded.replace('\\', '/').split('/').none { it == ".." || it == "." }
        ) {
            "BROWSER_PATH_DENIED"
        }
        require(value.isNotEmpty() && value.length <= 512) { "BROWSER_PATH_DENIED" }
        require(
            !value.startsWith("/") &&
                !value.startsWith("\\") &&
                !Regex("^[A-Za-z]:").containsMatchIn(value)
        ) {
            "BROWSER_PATH_DENIED"
        }
        val segments = value.replace('\\', '/').split('/')
        require(segments.all { runCatching { MediaPipeline.importName(it) }.isSuccess }) {
            "BROWSER_PATH_DENIED"
        }
        return segments.joinToString("/")
    }
}

/** Parse only the bounded DOM projection. Form values never enter a tool response. */
object BrowserPageExtractor {
    private fun JsonObject.text(key: String, limit: Int) =
        (get(key) as? JsonPrimitive)?.contentOrNull.orEmpty().take(limit)

    private fun JsonObject.flag(key: String) = (get(key) as? JsonPrimitive)?.booleanOrNull == true

    private fun cells(row: JsonElement?) =
        JsonArray(
            (row as? JsonArray).orEmpty().take(24).map {
                JsonPrimitive((it as? JsonPrimitive)?.contentOrNull.orEmpty().take(200))
            }
        )

    fun project(raw: String): JsonObject {
        require(raw.length <= 2_000_000) { "BROWSER_PAGE_TOO_LARGE" }
        val page = Json.parseToJsonElement(raw).jsonObject
        val url = page.text("url", 4096)
        require(BrowserSecurityPolicy.validateUrl(url).allowed) { "BROWSER_URL_DENIED" }
        val refs = mutableSetOf<String>()
        return buildJsonObject {
            put("url", url)
            put("documentId", page.text("documentId", 160).also { require(it.isNotEmpty()) })
            put("title", page.text("title", 240))
            put("text", page.text("text", 16000))
            put("loginWall", page.flag("loginWall"))
            put("captcha", page.flag("captcha"))
            putJsonArray("tables") {
                for (entry in page["tables"]!!.jsonArray.take(12)) addJsonObject {
                    val table = entry.jsonObject
                    put("headers", cells(table["headers"]))
                    put("rows", JsonArray(table["rows"]!!.jsonArray.take(80).map(::cells)))
                }
            }
            putJsonArray("controls") {
                for (entry in page["controls"]!!.jsonArray.take(250)) addJsonObject {
                    val c = entry.jsonObject
                    val secret =
                        c.flag("isPassword") ||
                            c.text("type", 32).equals("password", true) ||
                            c.text("autocomplete", 128).contains("password", true)
                    val ref = c.text("ref", 180)
                    require(ref.isNotEmpty() && refs.add(ref)) { "BROWSER_INVALID_REF" }
                    put("ref", ref)
                    put("kind", c.text("kind", 32))
                    put("type", c.text("type", 32))
                    put("isPassword", secret)
                    put("label", if (secret) "" else c.text("label", 240))
                    put("name", if (secret) "" else c.text("name", 240))
                    put("value", "")
                    put("submit", c.flag("submit"))
                    put("payment", c.flag("payment"))
                    for (field in listOf("href", "destination")) {
                        val address = c.text(field, 4096)
                        put(field, if (address.isEmpty()) JsonNull else JsonPrimitive(address))
                    }
                }
            }
        }
    }
}

class BrowserTakeoverMachine {
    enum class State {
        IDLE,
        NEEDS_USER,
        HANDED_OVER,
    }

    @Volatile
    var state: State = State.IDLE
        private set

    @Volatile
    var reason: String? = null
        private set

    @Synchronized
    fun requireUser(reason: String) {
        if (state != State.IDLE) return
        this.reason = reason
        state = State.NEEDS_USER
    }

    @Synchronized
    fun handOver() {
        if (state == State.NEEDS_USER) state = State.HANDED_OVER
    }

    @Synchronized
    fun returnToAgent() {
        if (state != State.HANDED_OVER) return
        reason = null
        state = State.IDLE
    }
}

interface BrowserToolHost {
    fun call(action: BrowserAction, call: ToolCall, approved: Boolean = false): ToolOutput
}

private val browserToolDefinitions =
    listOf(
        Triple(
            "browser_open",
            BrowserAction.OPEN,
            "Open a safe HTTPS or HTTP page in the controlled browser.",
        ),
        Triple(
            "browser_read_page",
            BrowserAction.READ_PAGE,
            "Read clean page text, tables and stable interactive control refs.",
        ),
        Triple("browser_click", BrowserAction.CLICK, "Click a browser control by stable ref."),
        Triple(
            "browser_type",
            BrowserAction.TYPE,
            "Type into a browser control that is not a credential field.",
        ),
        Triple("browser_scroll", BrowserAction.SCROLL, "Scroll the controlled browser page."),
        Triple(
            "browser_download_to_workspace",
            BrowserAction.DOWNLOAD,
            "Download the current page resource into the workspace.",
        ),
        Triple(
            "browser_upload_from_workspace",
            BrowserAction.UPLOAD,
            "Upload an approved workspace file into a page file picker.",
        ),
        Triple("browser_list_tabs", BrowserAction.LIST_TABS, "List controlled browser tabs."),
        Triple("browser_close_tab", BrowserAction.CLOSE_TAB, "Close a controlled browser tab."),
    )

fun browserAction(name: String): BrowserAction? =
    browserToolDefinitions.firstOrNull { it.first == name }?.second

private fun Triple<String, BrowserAction, String>.toolSpec(): ToolSpec {
    val properties = linkedMapOf<String, Map<String, Any?>>()
    val required = mutableListOf<String>()
    fun input(name: String, description: String, mandatory: Boolean = true) {
        properties[name] = mapOf("type" to "string", "description" to description)
        if (mandatory) required.add(name)
    }
    if (second != BrowserAction.LIST_TABS)
        input(
            "tabId",
            "Tab ID from the last response. Omit to use the active tab, or to create a tab when opening a URL.",
            false,
        )
    if (second == BrowserAction.OPEN) input("url", "HTTP or HTTPS address to open.")
    if (second in setOf(BrowserAction.CLICK, BrowserAction.TYPE, BrowserAction.UPLOAD))
        input("ref", "Control reference from browser_read_page in this tab.")
    if (second == BrowserAction.TYPE) input("text", "Text for a non-sensitive input field.")
    if (second == BrowserAction.SCROLL)
        properties["direction"] = mapOf("type" to "string", "enum" to listOf("up", "down"))
    if (second == BrowserAction.DOWNLOAD) {
        input("ref", "Download link reference from browser_read_page.", false)
        input("url", "HTTP or HTTPS file URL, when supplied in place of a link reference.", false)
        input("path", "Relative workspace path for the downloaded file.")
    }
    if (second == BrowserAction.UPLOAD)
        input("path", "Relative path of an existing workspace file for this file input.")
    return ToolSpec(
        first,
        third,
        mapOf(
            "type" to "object",
            "properties" to properties,
            "required" to required,
            "additionalProperties" to false,
        ),
    )
}

private class NamedBrowserTool(
    private val host: BrowserToolHost,
    private val definition: Triple<String, BrowserAction, String>,
) : AgentTool {
    // Browser work stays in the WebView lane. It must not acquire the phone/display seat.
    override val risk =
        if (
            definition.second == BrowserAction.READ_PAGE ||
                definition.second == BrowserAction.LIST_TABS
        )
            ToolRisk.READ
        else ToolRisk.WRITE
    override val spec = definition.toolSpec()

    override fun execute(call: ToolCall): ToolOutput = host.call(definition.second, call)

    override fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict): ToolOutput =
        host.call(definition.second, call, verdict.tier == ActionSafetyPolicy.Tier.REQUIRE_APPROVAL)
}

class BrowserTools(private val host: BrowserToolHost) {
    fun all(): List<AgentTool> = browserToolDefinitions.map { NamedBrowserTool(host, it) }
}

fun browserToolSpecs(): List<ToolSpec> = browserToolDefinitions.map { it.toolSpec() }
