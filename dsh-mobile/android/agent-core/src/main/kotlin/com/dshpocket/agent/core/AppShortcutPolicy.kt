package com.dshpocket.agent.core

import java.net.URI
import java.net.URISyntaxException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.text.Normalizer

/** Package-bound, read-only HTTPS shortcuts. A saved link must come from the target package's playbook. */
object AppShortcutPolicy {
    class Validated internal constructor(
        val packageName: String,
        val uri: String,
        val shortcutId: String?,
        /** An exact raw URL eligible for the playbook. Template results and URLs with queries are excluded. */
        val persistentRawCandidate: String?,
    )

    private const val MAX_QUERY_CODE_POINTS = 80
    private const val MAX_URL_LENGTH = 2048
    private const val HEX = "0123456789ABCDEF"
    private val packagePattern = Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")
    // The wire form is one argument. Spaces and a literal '+' are permitted only as encoded search data.
    private val urlCharacters = Regex("[A-Za-z0-9._~:/?=%-]+")
    private val dnsName = Regex("(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}")
    private val localLabels = setOf("localhost", "localdomain", "intranet", "internal")
    private val localSuffixes = localLabels + setOf(
        "local", "lan", "home", "corp", "private", "test", "example", "invalid", "onion", "arpa", "alt",
    )
    private val localDnsServices = setOf("nip.io", "sslip.io", "lvh.me", "localtest.me", "vcap.me", "xip.io")
    private val pathSegment = Regex("[\\p{L}\\p{M}\\p{N}._~-]+")
    private val queryCharacters = Regex("[\\p{L}\\p{M}\\p{N}\\p{So} .,_~+-]+")
    private val percentRun = Regex("(?:%[0-9a-fA-F]{2})++")
    private val camelCase = Regex("(?<=[a-z0-9])(?=[A-Z])")
    private val wordSeparators = Regex("[^\\p{L}\\p{N}]+")
    private val paymentTerms = listOf(
        "paypal", "venmo", "cashapp", "paytm", "unionpay", "upi", "wallet", "banking",
        "applepay", "googlepay", "wechatpay", "samsungpay", "gpay", "paynow", "banktransfer",
        "webpay", "cashier", "payout", "payouts", "bankcard", "cash app", "apple cash",
        "order", "orders", "ordering", "transfer", "transfers", "transferring", "收款", "收付款",
    )
    private val blockedTerms = listOf(
        "login", "log in", "signin", "sign in", "logout", "log out", "signout", "sign out", "signup", "sign up",
        "register", "account", "auth", "oauth", "oauth2", "sso", "authenticate", "authorization", "session",
        "password", "passwd", "passcode", "pwd", "username", "credential", "credentials", "token", "secret",
        "api key", "apikey", "otp", "pin", "bearer",
        "intent", "redirect", "redirection", "redir", "callback", "forward",
        "compose", "message", "comment", "call", "dial", "invite", "create", "subscribe", "unsubscribe",
        "edit", "update", "write", "remove", "erase", "reset", "revoke", "deactivate", "cart",
        "destroy", "wipe", "cancel", "disable", "terminate", "unlink", "follow", "unfollow", "download",
        "登录", "登陆", "登入", "注册", "账号", "账户", "认证", "密码", "密钥", "令牌", "验证码", "银行卡",
        "跳转", "重定向", "发消息", "私信", "创建", "订阅", "注销", "移除", "清空", "重置", "购物车",
    )
    private val redirectRoutes = listOf("return", "returnurl", "continue", "goto", "go", "jump", "out", "deeplink", "url", "target", "next")
    private val credentialFormat = Regex(
        """(?i)(?:\b(?:sk[-_][a-z0-9_-]{8,}|AIza[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]{8,}|github_pat_[a-z0-9_]{8,}|xox[abpors]-[a-z0-9_-]{8,}|AKIA[a-z0-9]{16}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]+)\b|(?<![0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9]))""",
    )

    private data class Routes(val home: String, val searchPrefix: String, val readOnlyLink: Regex? = null) {
        fun matches(uri: String): Boolean {
            if (uri == home || uri == home.removeSuffix("/") || readOnlyLink?.matches(uri) == true) return true
            if (!uri.startsWith(searchPrefix)) return false
            val encoded = uri.removePrefix(searchPrefix)
            val query = decodeComponent(encoded) ?: return false
            return isSafeQuery(query) && encodeComponent(query) == encoded
        }
    }

    private val routes = mapOf(
        "tv.danmaku.bili" to Routes(
            home = "https://www.bilibili.com/",
            searchPrefix = "https://search.bilibili.com/all?keyword=",
            readOnlyLink = Regex("https://www\\.bilibili\\.com/video/(?:BV[A-Za-z0-9]{10}|av[0-9]{1,12})/?"),
        ),
        "com.zhihu.android" to Routes(
            home = "https://www.zhihu.com/",
            searchPrefix = "https://www.zhihu.com/search?q=",
        ),
        "com.google.android.youtube" to Routes(
            home = "https://www.youtube.com/",
            searchPrefix = "https://www.youtube.com/results?search_query=",
            readOnlyLink = Regex("https://www\\.youtube\\.com/watch\\?v=[A-Za-z0-9_-]{11}"),
        ),
        "com.reddit.frontpage" to Routes(
            home = "https://www.reddit.com/",
            searchPrefix = "https://www.reddit.com/search/?q=",
            readOnlyLink = Regex("https://www\\.reddit\\.com/r/[A-Za-z0-9_]{3,21}/?"),
        ),
    )

    /** IDs accepted by [validate] for the exact package. Only `search` takes a query. */
    fun templateHints(packageName: String): List<String> =
        if (packageName in routes) listOf("home", "search") else emptyList()

    fun validate(
        packageName: String,
        shortcutId: String? = null,
        query: String? = null,
        url: String? = null,
        savedShortcuts: List<String> = emptyList(),
    ): Validated? {
        if (!isAllowedPackage(packageName)) return null
        if (url != null) {
            if (shortcutId != null || query != null) return null
            val parsed = parseHttps(url) ?: return null
            val persistent = url.takeIf { parsed.rawQuery == null }
            if (routes[packageName]?.matches(url) != true && (persistent == null || url !in savedShortcuts)) return null
            return Validated(packageName, url, null, persistent)
        }

        val app = routes[packageName] ?: return null
        val uri = when (shortcutId) {
            "home" -> app.home.takeIf { query == null }
            "search" -> query?.takeIf(::isSafeQuery)?.let { app.searchPrefix + encodeComponent(it) }
            else -> null
        } ?: return null
        if (parseHttps(uri) == null) return null
        return Validated(packageName, uri, shortcutId, null)
    }

    /** Structural and semantic storage check for a query-free, fragment-free HTTPS link. */
    fun isSafeHttps(url: String): Boolean = parseHttps(url)?.let { it.rawQuery == null } == true

    /** Recheck the package and URI before passing each as an argv element. [validate] supplies authorization. */
    fun isShellSafe(packageName: String, uri: String): Boolean {
        if (!isAllowedPackage(packageName)) return false
        val parsed = parseHttps(uri) ?: return false
        return parsed.rawQuery == null || routes[packageName]?.matches(uri) == true
    }

    private fun isAllowedPackage(packageName: String): Boolean =
        packageName.length <= 255 && packagePattern.matches(packageName) && !AppCatalog.isPaymentRestricted(packageName)

    private fun parseHttps(url: String): URI? {
        if (url.length > MAX_URL_LENGTH || !urlCharacters.matches(url)) return null
        val uri = try {
            URI(url)
        } catch (_: URISyntaxException) {
            return null
        }
        val host = uri.host ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.rawAuthority != host || !isPublicHostName(host)) return null

        val path = uri.rawPath.orEmpty().removePrefix("/").removeSuffix("/")
        if ("//" in uri.rawPath.orEmpty()) return null
        val segments = if (path.isEmpty()) emptyList() else path.split('/')
        val decoded = segments.map { segment ->
            val text = decodeComponent(segment) ?: return null
            val normalized = Normalizer.normalize(text, Normalizer.Form.NFKC)
            if (!pathSegment.matches(text) || !pathSegment.matches(normalized) || normalized == "." || normalized == "..") return null
            text
        }
        val destination = (listOf(host) + decoded).joinToString("/")
        if (BrowserSecurityPolicy.isFinancialUrl(url) || isPaymentArgument(url) || isBlockedText(destination)) return null
        if (decoded.any { segment ->
                val words = normalizedWords(segment)
                redirectRoutes.any { SensitiveWordMatch.matchesExactWord(words, it) }
            }
        ) return null
        return uri
    }

    // Recognize public-looking DNS names offline. Resolution and server behavior are outside this check.
    private fun isPublicHostName(host: String): Boolean {
        val name = host.lowercase()
        return name.length <= 253 && dnsName.matches(name) && name.substringAfterLast('.') !in localSuffixes &&
            name.split('.').none { it in localLabels || it.startsWith("xn--") } &&
            localDnsServices.none { name == it || name.endsWith(".$it") }
    }

    private fun isSafeQuery(query: String): Boolean {
        if (query.length > MAX_QUERY_CODE_POINTS * 2 || query.isBlank() ||
            query.codePointCount(0, query.length) > MAX_QUERY_CODE_POINTS || !queryCharacters.matches(query)
        ) return false
        val normalized = Normalizer.normalize(query, Normalizer.Form.NFKC)
        return queryCharacters.matches(normalized) && !isPaymentArgument(query) && !isBlockedText(query)
    }

    private fun normalizedWords(text: String): String = wordSeparators.replace(
        camelCase.replace(Normalizer.normalize(text, Normalizer.Form.NFKC), " "), " ",
    ).trim()

    private fun isBlockedText(text: String): Boolean {
        val words = normalizedWords(text)
        return ActionSafetyPolicy.isOutwardText(words) ||
            blockedTerms.any { SensitiveWordMatch.matchesExactWord(words, it) } ||
            credentialFormat.containsMatchIn(Normalizer.normalize(text, Normalizer.Form.NFKC))
    }

    /** Best-effort classification even when a field fails URI or query validation. */
    internal fun isPaymentArgument(value: String?): Boolean {
        var text = value ?: return false
        repeat(4) {
            val normalized = Normalizer.normalize(text, Normalizer.Form.NFKC)
            val words = normalizedWords(normalized)
            if (LocalActionUrlPolicy.isPaymentScheme(normalized) || ActionSafetyPolicy.isPaymentText(normalized) ||
                ActionSafetyPolicy.isPaymentText(words) || paymentTerms.any { SensitiveWordMatch.matchesExactWord(words, it) }
            ) return true
            val decoded = percentRun.replace(normalized) { decodeComponent(it.value, strictUtf8 = false) ?: it.value }
            if (decoded == normalized) return false
            text = decoded
        }
        return false
    }

    private fun decodeComponent(encoded: String, strictUtf8: Boolean = true): String? {
        if ('%' !in encoded) return encoded
        val bytes = ByteArray(encoded.length)
        var index = 0
        var count = 0
        while (index < encoded.length) {
            val char = encoded[index++]
            if (char == '%') {
                if (index + 1 >= encoded.length) return null
                val high = encoded[index++].digitToIntOrNull(16) ?: return null
                val low = encoded[index++].digitToIntOrNull(16) ?: return null
                bytes[count++] = (high * 16 + low).toByte()
            } else {
                if (char.code > 127) return null
                bytes[count++] = char.code.toByte()
            }
        }
        if (!strictUtf8) return bytes.decodeToString(0, count)
        return try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, count)).toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun encodeComponent(text: String): String = buildString {
        for (byte in text.toByteArray(Charsets.UTF_8)) {
            val value = byte.toInt() and 0xff
            val char = value.toChar()
            if (char in 'A'..'Z' || char in 'a'..'z' || char in '0'..'9' || char in "-._~") {
                append(char)
            } else {
                append('%').append(HEX[value ushr 4]).append(HEX[value and 15])
            }
        }
    }
}
