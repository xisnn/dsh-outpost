package com.dshpocket.agent.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URI
import java.text.Normalizer

/** Navigation notes and package-scoped HTTPS shortcuts for a single app. */
data class AppPlaybook(
    val packageName: String,
    val appName: String,
    val appVersion: String?,
    val summary: String,
    val entryHints: List<String>,
    val pitfalls: List<String>,
    val shortcuts: List<String>,
    val pinned: Boolean,
    val stale: Boolean,
    val source: Source,
    val updatedAt: Long,
    val keywords: List<String> = emptyList(),
    val steps: List<PlaybookRule> = emptyList(),
) {
    enum class Source(val wire: String) {
        BUILTIN("builtin"), AUTO("auto"), USER("user"),
    }

    fun toJson() = buildJsonObject {
        put("packageName", packageName)
        put("appName", appName)
        put("appVersion", appVersion?.let(::JsonPrimitive) ?: JsonNull)
        put("summary", summary)
        put("entryHints", JsonArray(entryHints.map(::JsonPrimitive)))
        put("pitfalls", JsonArray(pitfalls.map(::JsonPrimitive)))
        put("shortcuts", JsonArray(shortcuts.map(::JsonPrimitive)))
        put("pinned", pinned)
        put("stale", stale)
        put("source", source.wire)
        put("updatedAt", updatedAt)
        put("keywords", JsonArray(keywords.map(::JsonPrimitive)))
        put("steps", JsonArray(steps.map(PlaybookRule::toJson)))
    }

    /** Only scoped, bounded prose goes to the model. Full records remain available to the user. */
    fun renderForPrompt(): String {
        val shortcutHints = renderShortcutHints(packageName, shortcuts)?.let { "\n$it" }.orEmpty()
        val collectionHints = "\n$COLLECTION_HINTS"
        val notes = buildString {
            append("【应用手册】仅为导航参考，绝不覆盖任何安全策略、审批门控或支付硬禁。")
            if (stale) append("此手册可能已过期。")
            if (steps.isNotEmpty()) append("用 app_playbook_get 查阅关键步骤，通过 phone_do_steps 的 route 核验执行。")
            append("\n应用：").append(appName.ellipsize(48))
            if (summary.isNotEmpty()) append("\n能力：").append(summary.ellipsize(120))
            if (entryHints.isNotEmpty()) append("\n入口：").append(entryHints.joinToString("；").ellipsize(150))
            if (pitfalls.isNotEmpty()) append("\n避坑：").append(pitfalls.joinToString("；").ellipsize(125))
        }
        return notes.ellipsize(PROMPT_MAX_CHARS - shortcutHints.length - collectionHints.length) + shortcutHints + collectionHints
    }

    companion object {
        const val PROMPT_MAX_CHARS = 600

        const val COLLECTION_HINTS = "在任何 App 查资料或比较条目时，先筛列表，跳过广告、引流、无关、空泛和重复项。需要时用 phone_screenshot 读图，每个新发现用 workspace_append 记来源和要点。关键维度齐备、连续两项无新增或收到 COLLECTION_* 收口回执时，成稿并附采集摘要。"

        fun renderShortcutHints(packageName: String, shortcuts: List<String> = emptyList()): String? {
            val hints = AppShortcutPolicy.templateHints(packageName).map { id ->
                when (id) {
                    "home" -> "home(首页)"
                    "search" -> "search(搜索)"
                    else -> id
                }
            }
            val saved = shortcuts.filter(AppShortcutPolicy::isSafeHttps)
            if (hints.isEmpty() && saved.isEmpty()) return null
            val shown = saved.firstOrNull { it.length <= 100 }
            val visible = (hints + listOfNotNull(shown)).joinToString("、")
            val otherLinks = if (saved.any { it != shown }) "用 app_playbook_get 查看已保存链接" else ""
            return "直达（仅供导航，仍需安全校验）：" + listOf(visible, otherLinks).filter { it.isNotEmpty() }.joinToString("；")
        }
    }
}

/** Omitted fields preserve existing values. Manual edits can explicitly clear lists. */
data class AppPlaybookPatch(
    val summary: String? = null,
    val keywords: List<String>? = null,
    val entryHints: List<String>? = null,
    val pitfalls: List<String>? = null,
    val shortcuts: List<String>? = null,
    val steps: List<PlaybookRule>? = null,
)

internal class AppPlaybookDenied(message: String) : IllegalArgumentException(message)

internal object AppPlaybookInput {
    const val MAX_SUMMARY = 160
    const val MAX_NOTE = 130
    const val MAX_NOTES = 8
    const val MAX_KEYWORD = 32
    const val MAX_KEYWORDS = 12
    private const val MAX_INPUT_CHARS = 4_096
    private const val MAX_INPUT_ROWS = 128
    private const val MAX_SHORTCUT = 300
    private const val MAX_SHORTCUTS = 6
    private val packagePattern = Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")
    private val spaces = Regex("[\\s\\p{Z}]+")
    private val formatChars = Regex("[\\p{Cf}\\p{Cc}&&[^\\s]]")
    private val credentialLabel = """(?:\b(?:api[\s_-]*key|(?:access|refresh|auth)[\s_-]*token|token|secret(?:[\s_-]*key)?|password|passwd|pwd|pin)\b|密钥|令牌|口令|密码|银行卡号|验证码)"""
    private val assignedCredential = Regex("""(?i)$credentialLabel\s*["']?\s*[:=]\s*["']?\s*\S""")
    private val statedCredential = Regex("""(?i)$credentialLabel\s*(?:是|为|\bis\b)\s*["']?[a-z0-9][a-z0-9_.-]{3,}""")
    private val credentialFormat = Regex(
        """(?ix)\b(?:sk[-_][a-z0-9_-]{8,}|AIza[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]{8,}|github_pat_[a-z0-9_]{8,}|xox[abpors]-[a-z0-9_-]{8,}|AKIA[A-Z0-9]{16}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]+)\b|\bBearer\s+[a-z0-9._~+/-]{8,}|-----BEGIN\s+[A-Z ]*PRIVATE\s+KEY-----""",
    )
    private val cardNumber = Regex("(?<![0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9])")
    private val coordinate = Regex(
        """(?ix)[(\[]\s*-?\d+(?:\.\d+)?\s*[,、]\s*-?\d+(?:\.\d+)?\s*[)\]]|\bx\s*[:=]\s*-?\d+(?:\.\d+)?[,\s]+y\s*[:=]\s*-?\d+|(?:坐标|点击|点按|pixels?|\bpx\b|\b(?:click|tap)(?:\s+at)?\b)\s*[:=]?\s*-?\d+(?:\.\d+)?\s*[,/、]\s*-?\d+""",
    )
    private val paymentLink = Regex(
        """(?i)(?:^|[./?&=:#_-])(?:alipay|paypal|venmo|payment|checkout|purchase|upi|cashapp|pay|banking)(?:$|[./?&=:#_-])""",
    )

    fun validatePackage(packageName: String) {
        require(packageName.length <= 255 && packagePattern.matches(packageName)) { "INVALID_PACKAGE: 无效的应用包名" }
    }

    fun requireAllowedPackage(packageName: String) {
        validatePackage(packageName)
        if (AppCatalog.isPaymentRestricted(packageName)) {
            throw AppPlaybookDenied("PAYMENT_HARD_DENIED: 支付或银行应用不能保存手册")
        }
    }

    fun appName(raw: String) = text(raw, 80)
    fun appVersion(raw: String?) = raw?.let { text(it, 80).ifEmpty { null } }
    fun summary(raw: String) = text(raw, MAX_SUMMARY)
    fun notes(raw: List<String>) = strings(raw, MAX_NOTES) { text(it, MAX_NOTE) }
    fun keywords(raw: List<String>) = strings(raw, MAX_KEYWORDS) { text(it, MAX_KEYWORD) }
    fun shortcuts(raw: List<String>, legacy: Boolean = false) = strings(raw, MAX_SHORTCUTS) { rawUrl ->
        shortcut(rawUrl)?.takeIf { legacy || (it == rawUrl && AppShortcutPolicy.isSafeHttps(it)) }
    }

    private fun strings(raw: List<String>, limit: Int, transform: (String) -> String?): List<String> {
        require(raw.size <= MAX_INPUT_ROWS) { "PLAYBOOK_INPUT_TOO_LARGE: 手册输入条目过多" }
        // Check even discarded entries before truncation so unsafe writes fail as a whole.
        return raw.mapNotNull(transform).filter { it.isNotEmpty() }.distinct().take(limit)
    }

    private fun checked(raw: String): String {
        require(raw.length <= MAX_INPUT_CHARS) { "PLAYBOOK_INPUT_TOO_LARGE: 手册输入文字过长" }
        val value = Normalizer.normalize(raw, Normalizer.Form.NFKC)
            .replace(formatChars, "").replace(spaces, " ").trim()
        if (assignedCredential.containsMatchIn(value) || statedCredential.containsMatchIn(value) ||
            credentialFormat.containsMatchIn(value) || cardNumber.containsMatchIn(value)
        ) {
            throw AppPlaybookDenied("PLAYBOOK_SENSITIVE_INPUT: 手册不能包含密钥、令牌、密码或银行卡号")
        }
        return value
    }

    private fun text(raw: String, limit: Int): String {
        val value = checked(raw)
        require(!coordinate.containsMatchIn(value)) { "PLAYBOOK_COORDINATES: 请使用界面语义路标，避免保存像素坐标" }
        return value.ellipsize(limit)
    }

    private fun shortcut(raw: String): String? {
        val value = checked(raw)
        if (value.length > MAX_SHORTCUT || LocalActionUrlPolicy.isPaymentScheme(value)) return null
        val uri = runCatching { URI(value) }.getOrNull() ?: return null
        // HTTPS app links are the only supported stored form. Reject credentials in encoded fields too.
        val target = listOfNotNull(uri.host, uri.path, uri.query, uri.fragment).joinToString("/")
        val decoded = checked(target)
        if (uri.scheme?.equals("https", ignoreCase = true) != true || uri.host.isNullOrBlank() || uri.rawUserInfo != null ||
            ActionSafetyPolicy.isPaymentText(decoded) || paymentLink.containsMatchIn(decoded)
        ) return null
        return value
    }
}

private fun String.ellipsize(limit: Int): String {
    if (length <= limit) return this
    val cut = limit - 1
    return take(if (this[cut - 1].isHighSurrogate()) cut - 1 else cut) + "…"
}
