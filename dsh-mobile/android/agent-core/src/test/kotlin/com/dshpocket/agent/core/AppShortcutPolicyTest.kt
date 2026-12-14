package com.dshpocket.agent.core

import com.dshpocket.agent.core.ActionSafetyPolicy.ActionContext
import com.dshpocket.agent.core.ActionSafetyPolicy.ApprovalMode
import com.dshpocket.agent.core.ActionSafetyPolicy.Tier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppShortcutPolicyTest {
    private val bilibili = "tv.danmaku.bili"
    private val youtube = "com.google.android.youtube"
    private val reddit = "com.reddit.frontpage"
    private val unknownApp = "com.example.reader"
    private val paymentApp = "com.eg.android.AlipayGphone"
    private val savedArticle = "https://example.org/articles/guide"
    private val searchPrefix = "https://www.youtube.com/results?search_query="

    @Test
    fun `search templates encode UTF-8 with RFC3986 escapes and never produce a storage candidate`() {
        val shortcut = requireNotNull(AppShortcutPolicy.validate(youtube, "search", "猫 C++"))
        assertEquals(youtube, shortcut.packageName)
        assertEquals("search", shortcut.shortcutId)
        assertEquals("${searchPrefix}%E7%8C%AB%20C%2B%2B", shortcut.uri)
        assertNull(shortcut.persistentRawCandidate)
        assertFalse(AppShortcutPolicy.isSafeHttps(shortcut.uri))
        assertTrue(AppShortcutPolicy.isShellSafe(youtube, shortcut.uri))
        assertFalse(AppShortcutPolicy.isShellSafe(bilibili, shortcut.uri))

        val biliSearch = requireNotNull(AppShortcutPolicy.validate(bilibili, "search", "猫"))
        assertEquals("https://search.bilibili.com/all?keyword=%E7%8C%AB", biliSearch.uri)
        assertTrue(AppShortcutPolicy.isShellSafe(bilibili, biliSearch.uri))
    }

    @Test
    fun `home and search hints are scoped to the exact package`() {
        assertEquals(listOf("home", "search"), AppShortcutPolicy.templateHints(bilibili))
        assertEquals(listOf("home", "search"), AppShortcutPolicy.templateHints(youtube))
        assertEquals(listOf("home", "search"), AppShortcutPolicy.templateHints(reddit))
        val zhihu = "com.zhihu.android"
        assertEquals(listOf("home", "search"), AppShortcutPolicy.templateHints(zhihu))
        val zhihuSearch = "https://www.zhihu.com/search?q=%E7%8C%AB"
        assertEquals(zhihuSearch, AppShortcutPolicy.validate(zhihu, "search", "猫")?.uri)
        assertNull(AppShortcutPolicy.validate(youtube, url = zhihuSearch))
        assertEquals(emptyList<String>(), AppShortcutPolicy.templateHints(unknownApp))
        assertEquals(emptyList<String>(), AppShortcutPolicy.templateHints(paymentApp))
        assertEquals(emptyList<String>(), AppShortcutPolicy.templateHints("$youtube.extra"))
        val home = requireNotNull(AppShortcutPolicy.validate(bilibili, "home"))
        assertEquals("https://www.bilibili.com/", home.uri)
        assertEquals("home", home.shortcutId)
        assertNull(home.persistentRawCandidate)
    }

    @Test
    fun `ambiguous inputs and unsupported templates fail closed`() {
        assertNull(AppShortcutPolicy.validate(youtube))
        assertNull(AppShortcutPolicy.validate(youtube, query = "cats"))
        assertNull(AppShortcutPolicy.validate(youtube, "other"))
        assertNull(AppShortcutPolicy.validate(unknownApp, "search", "cats"))
        assertNull(AppShortcutPolicy.validate(youtube, "home", ""))
        assertNull(AppShortcutPolicy.validate(youtube, "search"))
        assertNull(AppShortcutPolicy.validate(youtube, "home", url = "https://www.youtube.com/"))
        assertNull(AppShortcutPolicy.validate(youtube, query = "", url = "https://www.youtube.com/"))
    }

    @Test
    fun `search validates length and rejects unsafe text before encoding`() {
        for (query in listOf("海".repeat(80), "🐈".repeat(80), "Go tutorial", "Inspect payload")) {
            assertTrue(query, AppShortcutPolicy.validate(youtube, "search", query) != null)
        }
        for (query in listOf(
            "", "  ", "海".repeat(81), "🐈".repeat(81), "cat\ndog", "cat\tdog", "cat​dog",
            "cat;whoami", "cat\$(whoami)", "cat&redirect=evil", "cat%20dog", "cat／dog", "\uD800",
            "SignIn", "delete account", "comment", "share", "authorize", "发消息", "充值",
            "order status", "transfer", "wechatpay", "p%61y", "ｐａｙ", "sk-abcdefghijk",
        )) {
            assertNull(query, AppShortcutPolicy.validate(youtube, "search", query))
        }
    }

    @Test
    fun `raw links require exact saved membership or a strict package route`() {
        val watch = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        val video = "https://www.bilibili.com/video/BV1xx411c7mD/"
        val search = "${searchPrefix}white%20cats"
        val saved = requireNotNull(AppShortcutPolicy.validate(unknownApp, url = savedArticle, savedShortcuts = listOf(savedArticle)))
        assertEquals(unknownApp, saved.packageName)
        assertEquals(savedArticle, saved.uri)
        assertNull(saved.shortcutId)
        assertEquals(savedArticle, saved.persistentRawCandidate)
        assertTrue(AppShortcutPolicy.isSafeHttps(savedArticle))
        assertTrue(AppShortcutPolicy.isShellSafe(unknownApp, savedArticle))
        assertNull(AppShortcutPolicy.validate(unknownApp, url = savedArticle))
        assertNull(AppShortcutPolicy.validate(unknownApp, url = "$savedArticle/", savedShortcuts = listOf(savedArticle)))
        assertNull(AppShortcutPolicy.validate(unknownApp, url = savedArticle, savedShortcuts = listOf("HTTPS://example.org/articles/guide")))

        for (url in listOf(watch, search)) {
            val validated = requireNotNull(AppShortcutPolicy.validate(youtube, url = url))
            assertNull(validated.shortcutId)
            assertNull(validated.persistentRawCandidate)
            assertTrue(AppShortcutPolicy.isShellSafe(youtube, url))
            assertFalse(AppShortcutPolicy.isSafeHttps(url))
            assertNull(AppShortcutPolicy.validate(bilibili, url = url, savedShortcuts = listOf(url)))
        }
        assertEquals(video, AppShortcutPolicy.validate(bilibili, url = video)?.persistentRawCandidate)
        assertNull(AppShortcutPolicy.validate(youtube, url = video))
    }

    @Test
    fun `reddit allows public search and community routes for its own package`() {
        val search = "https://www.reddit.com/search/?q=cat%20photos"
        val community = "https://www.reddit.com/r/Android/"
        assertEquals(search, AppShortcutPolicy.validate(reddit, "search", "cat photos")?.uri)
        assertEquals(search, AppShortcutPolicy.validate(reddit, url = search)?.uri)
        assertEquals(community, AppShortcutPolicy.validate(reddit, url = community)?.persistentRawCandidate)
        assertNull(AppShortcutPolicy.validate(youtube, url = community))
        assertNull(AppShortcutPolicy.validate(reddit, url = "${community}submit"))
        assertNull(AppShortcutPolicy.validate(reddit, url = "$search&redirect=evil"))
    }

    @Test
    fun `raw route parameters have a single unambiguous wire form`() {
        val invalid = listOf(
            "https://www.youtube.com/random", "https://www.youtube.com/results", "https://www.youtube.com@evil.example.org/",
            "https://www.youtube.com.evil.example.org/results?search_query=cats",
            "https://www.youtube.com/results?keyword=cats", "https://www.youtube.com/watch?v=abc",
            "https://www.youtube.com/watch?v=payment1234",
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1", "${searchPrefix}cats&search_query=dogs",
            "${searchPrefix}cats&next=https://attacker.example.org/", "${searchPrefix}cats%26next%3Devil",
            "${searchPrefix}cats%2520dogs", "${searchPrefix}cats+dogs", "${searchPrefix}cats dogs",
            "${searchPrefix}%63ats", "${searchPrefix}cats%2fdogs", "${searchPrefix}cats%00", "${searchPrefix}%C0%AF",
            "${searchPrefix}cats#dog", "${searchPrefix}cats#", searchPrefix,
        )
        for (url in invalid) assertNull(url, AppShortcutPolicy.validate(youtube, url = url))
        for (url in invalid.filter { '?' in it }) assertFalse(url, AppShortcutPolicy.isShellSafe(youtube, url))
    }

    @Test
    fun `stored content has no query or fragment and unsafe legacy entries remain unusable`() {
        val unsafe = listOf(
            "$savedArticle?", "$savedArticle?keyword=cats", "$savedArticle#", "$savedArticle#heading",
            "https://example.org/articles/white cats", "https://example.org/articles/white%20cats",
            "https://example.org/articles/a%2Fb", "https://example.org/articles/a%5Cb", "https://example.org/articles/%252F",
            "https://example.org/articles/%2e%2e/home", "https://example.org/articles/%EF%BC%8E%EF%BC%8E/home",
            "https://example.org/articles//home", "https://example.org/articles/%00", "https://example.org/articles/%0A",
            "https://example.org/articles/%FF", "https://example.org/articles/%E7%8C", "https://example.org/articles/%2",
            "https://example.org/a;b", "https://example.org/a\"b", "https://example.org/a|b", "https://example.org/a%E2%80%AEb",
            "https://example.org/oauth/start", "https://example.org/%6Cogin", "https://example.org/actions/deleteAccount",
            "https://example.org/account/reset", "https://example.org/%E5%8F%91%E6%B6%88%E6%81%AF", "https://example.org/redirect/read",
            "https://example.org/actions/comment", "https://example.org/actions/%73hare", "https://example.org/authorize",
            "https://example.org/go/other.example.org", "https://example.org/articles/sk-abcdefghijk", "https://example.org/articles/pay-now",
        )
        for (url in unsafe) {
            assertFalse(url, AppShortcutPolicy.isSafeHttps(url))
            assertFalse(url, AppShortcutPolicy.isShellSafe(unknownApp, url))
            assertNull(url, AppShortcutPolicy.validate(unknownApp, url = url, savedShortcuts = unsafe))
        }
        val article = "https://example.org/articles/%E7%8C%AB"
        assertTrue(AppShortcutPolicy.isSafeHttps(article))
        assertEquals(article, AppShortcutPolicy.validate(unknownApp, url = article, savedShortcuts = listOf(article))?.uri)
    }

    @Test
    fun `private hosts IP literals credentials and non-HTTPS schemes fail every check`() {
        val unsafe = listOf(
            "http://example.org/", "file:///tmp/file", "intent://example.org/", "alipays://example.org/",
            "https://reader@example.org/", "https://reader%40example.org/", "https://example.org:443/",
            "https://localhost/", "https://app.local/", "https://corp.internal/", "https://corp/", "https://example.org./",
            "https://127.0.0.1/", "https://169.254.169.254/", "https://0177.0.0.1/", "https://2130706433/", "https://[::1]/",
            "https://localhost.example.org/", "https://127.0.0.1.nip.io/", "https://foo.localtest.me/",
        )
        for (url in unsafe) {
            assertFalse(url, AppShortcutPolicy.isSafeHttps(url))
            assertFalse(url, AppShortcutPolicy.isShellSafe(youtube, url))
            assertNull(url, AppShortcutPolicy.validate(youtube, url = url, savedShortcuts = listOf(url)))
        }
    }

    @Test
    fun `package syntax and payment restrictions apply to both validation and execution checks`() {
        for (pkg in listOf("", "-n", "$youtube;id", "$youtube -n", "$youtube\n", "com..example", paymentApp, "${paymentApp.lowercase()}.extra")) {
            assertNull(pkg, AppShortcutPolicy.validate(pkg, url = savedArticle, savedShortcuts = listOf(savedArticle)))
            assertFalse(pkg, AppShortcutPolicy.isShellSafe(pkg, savedArticle))
        }
    }

    private fun context(mode: ApprovalMode) = ActionContext(
        toolName = "app_shortcut_open",
        risk = ToolRisk.PHONE,
        arguments = mapOf("package" to youtube, "shortcutId" to "search", "query" to "cats"),
        targetPackage = youtube,
        approvalMode = mode,
        shortcutValidated = true,
        targetInstalled = true,
    )

    @Test
    fun `strict mode always requires shortcut approval and balanced needs both verified facts`() {
        val strict = context(ApprovalMode.STRICT)
        val balanced = context(ApprovalMode.BALANCED)
        val autonomous = ActionSafetyPolicy.evaluate(balanced)
        assertEquals(Tier.AUTONOMOUS, autonomous.tier)
        assertEquals("BALANCED_SHORTCUT_OPEN_AUTONOMOUS", autonomous.code)
        val approvalContexts = listOf(
            strict, strict.copy(risk = ToolRisk.READ), balanced.copy(shortcutValidated = false),
            balanced.copy(targetInstalled = false), balanced.copy(risk = ToolRisk.READ),
            balanced.copy(arguments = balanced.arguments + ("requireApproval" to true)),
            ActionContext("app_shortcut_open", ToolRisk.READ, approvalMode = ApprovalMode.BALANCED),
        )
        for (ctx in approvalContexts) {
            val verdict = ActionSafetyPolicy.evaluate(ctx)
            assertEquals(Tier.REQUIRE_APPROVAL, verdict.tier)
            assertEquals("SHORTCUT_OPEN_APPROVAL", verdict.code)
        }
    }

    @Test
    fun `balanced respects target and screen sensitivity`() {
        val ctx = context(ApprovalMode.BALANCED)
        for (sensitive in listOf(
            ctx.copy(sensitivePackage = true), ctx.copy(sensitiveScreenPackage = true),
            ctx.copy(screenSensitive = true), ctx.copy(screenSensitiveReason = "private screen"), ctx.copy(targetPassword = true),
        )) {
            val verdict = ActionSafetyPolicy.evaluate(sensitive)
            assertEquals(Tier.REQUIRE_APPROVAL, verdict.tier)
            assertEquals("SHORTCUT_OPEN_APPROVAL", verdict.code)
        }
    }

    @Test
    fun `payment outranks mode and validation for both URL and query`() {
        for (mode in ApprovalMode.entries) {
            val ctx = context(mode)
            val unverified = ctx.copy(shortcutValidated = false, targetInstalled = false)
            val paymentContexts = listOf(
                ctx.copy(arguments = ctx.arguments + ("package" to " ${paymentApp.lowercase()}.extra ")),
                ctx.copy(targetPackage = paymentApp), ctx.copy(screenPackage = paymentApp),
                ctx.copy(screenSensitiveReason = "payment screen"), ctx.copy(targetText = "去付款"),
                unverified.copy(arguments = unverified.arguments + ("url" to "UPI://transfer")),
                unverified.copy(arguments = unverified.arguments + ("url" to "https://example.org/%2570%2561%2579")),
                unverified.copy(arguments = unverified.arguments + ("url" to "https://example.org/%FF%70%61%79")),
                unverified.copy(arguments = unverified.arguments + ("url" to "https://paypal.me/invalid url")),
                unverified.copy(arguments = unverified.arguments + ("url" to "https://cash.app/")),
                unverified.copy(arguments = mapOf("url" to savedArticle, "query" to "%E6%94%AF%E4%BB%98")),
                unverified.copy(arguments = mapOf("url" to savedArticle, "query" to "ｐａｙｐａｌ")),
                unverified.copy(arguments = mapOf("query" to "alipays://")),
                unverified.copy(arguments = mapOf("query" to "order status")),
                unverified.copy(arguments = mapOf("url" to "https://example.org/%74ransfer")),
                unverified.copy(arguments = mapOf("query" to "wechatpay")),
                unverified.copy(arguments = mapOf("url" to "https://example.org/wechat%20pay")),
            )
            for (payment in paymentContexts) {
                val verdict = ActionSafetyPolicy.evaluate(payment)
                assertEquals(payment.toString(), Tier.HARD_DENY, verdict.tier)
                assertEquals("PAYMENT_HARD_DENIED", verdict.code)
            }
        }
    }
}
