package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AppPlaybookExploreTest {
    @get:Rule val temp = TemporaryFolder()
    private val target = "dev.rurea.catalogfixture"
    private val installed = AppCatalog.InstalledApp(target, "Catalog Fixture", "12.1")
    private val rednote = AppCatalog.InstalledApp("com.xingin.xhs", "小红书", "8.4")

    @Test fun `the eighteen curated guides and WPS alias validate as installed references`() {
        val packages = listOf(
            "com.xingin.xhs", "com.tencent.mm", "tv.danmaku.bili", "com.zhihu.android", "com.ss.android.ugc.aweme",
            "com.taobao.taobao", "com.jingdong.app.mall", "com.sankuai.meituan", "com.dianping.v1", "com.autonavi.minimap",
            "com.sina.weibo", "com.douban.frodo", "com.taobao.idlefish", "com.netease.cloudmusic", "com.alibaba.android.rimet",
            "com.ss.android.lark", "cn.wps.moffice_eng", "com.tencent.mobileqq",
        )
        val books = AppPlaybookStore(temp.root).list(packages.map { AppCatalog.InstalledApp(it, it) })
        assertEquals(18, books.size)
        assertEquals(packages.toSet(), books.map { it.packageName }.toSet())
        for (book in books) {
            assertEquals(AppPlaybook.Source.BUILTIN, book.source)
            assertNull(book.appVersion)
            assertFalse(book.stale || book.pinned)
            assertEquals(book.summary, AppPlaybookInput.summary(book.summary))
            assertEquals(book.entryHints, AppPlaybookInput.notes(book.entryHints))
            assertEquals(book.pitfalls, AppPlaybookInput.notes(book.pitfalls))
            assertEquals(book.keywords, AppPlaybookInput.keywords(book.keywords))
            assertEquals(book.shortcuts, AppPlaybookInput.shortcuts(book.shortcuts))
            assertTrue(book.shortcuts.isNotEmpty())
            val values = listOf(book.summary) + book.entryHints + book.pitfalls + book.keywords
            assertTrue(values.none(ActionSafetyPolicy::isPaymentText))
            assertTrue(values.none { it.contains(Regex("密码|令牌|验证码|银行卡|坐标")) })
        }
        val wps = books.single { it.packageName == "cn.wps.moffice_eng" }
        val alias = AppPlaybookSeeds.forInstalled(AppCatalog.InstalledApp("cn.wps.moffice", "WPS"))
        assertEquals(wps.copy(packageName = "cn.wps.moffice"), alias)
    }

    @Test fun `only installed seeds resolve and user pinned auto and fallback follow source precedence`() {
        val store = AppPlaybookStore(temp.root)
        val seed = store.list(listOf(rednote, installed)).single()
        assertTrue(store.list().isEmpty())
        assertNull(store.get(rednote.packageName))
        assertFalse(store.delete(rednote.packageName))
        val get = AppPlaybookGetTool(store) { listOf(rednote) }
        assertTrue(get.execute(ToolCall("get", "app_playbook_get", mapOf("package" to rednote.packageName))).content.contains("\"builtin\""))
        assertEquals(AppCatalog.Source.BUILTIN, store.searchCatalog(null, listOf(rednote)).single().source)
        val patch = AppPlaybookPatch(summary = "浏览公开笔记", entryHints = listOf("发现"))
        val learned = store.save(rednote, patch, AppPlaybook.Source.AUTO)
        assertEquals(learned, store.getInstalled(rednote))
        assertTrue(store.getInstalled(rednote.copy(appVersion = "9.0"))!!.stale)
        val pinned = store.setPinned(rednote.packageName, true)
        assertThrows(AppPlaybookDenied::class.java) { store.save(rednote, patch, AppPlaybook.Source.AUTO) }
        assertTrue(pinned.pinned)
        val manual = store.save(rednote, patch.copy(summary = "我的笔记手册"), AppPlaybook.Source.USER)
        assertEquals(manual, store.getInstalled(rednote))
        assertEquals(AppCatalog.Source.USER, store.searchCatalog(null, listOf(rednote)).single().source)
        store.setPinned(rednote.packageName, false)
        assertThrows(AppPlaybookDenied::class.java) { store.save(rednote, patch, AppPlaybook.Source.AUTO) }
        assertTrue(store.delete(rednote.packageName))
        assertEquals(seed, store.getInstalled(rednote))
        store.save(rednote, patch, AppPlaybook.Source.AUTO)
        assertTrue(store.delete(rednote.packageName))
        assertEquals(seed, store.getInstalled(rednote))
        val pinnedSeed = store.setPinned(rednote.packageName, true, rednote)
        assertEquals(seed.summary, pinnedSeed.summary)
        assertEquals(AppPlaybook.Source.USER, pinnedSeed.source)
        assertTrue(pinnedSeed.pinned)
    }

    @Test fun `only exact package tools Back and verified read-only navigation are autonomous`() {
        val base = context("phone_tap").copy(targetText = "首页", targetResolved = true, targetClickable = true)
        for (text in listOf("首页", "分类", "搜索", "跳过广告", "关闭弹窗", "Categories", "Back")) {
            assertEquals(text, ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(base.copy(targetText = text)).tier)
        }
        for (text in listOf("点赞", "关注", "收藏", "评论", "发帖", "发送", "发消息", "发布", "分享", "转发", "下单", "购买",
            "支付", "充值", "加购", "删除", "卸载", "登录", "注册", "验证码", "退出", "授权", "同意", "允许权限", "保存", "修改",
            "提交", "呼叫", "Send message", "Like", "Opt in", "Place Order", "Unknown", "")) {
            denied(base.copy(targetText = text))
        }
        denied(base.copy(targetDescription = "分享"))
        denied(base.copy(targetResourceId = "nav_sendMessage"))
        denied(base.copy(targetEditable = true))
        denied(base.copy(targetPassword = true))
        denied(base.copy(targetCheckable = true))
        denied(base.copy(targetResolved = false))
        denied(base.copy(targetClickable = false))
        denied(base.copy(screenVerified = false))
        denied(base.copy(screenSensitive = true))
        denied(base.copy(arguments = mapOf("requireApproval" to true)))
        for (name in listOf("phone_type", "phone_tap_xy", "phone_open_url", "phone_share_file", "phone_clipboard_write",
            "phone_handoff", "phone_remind", "app_shortcut_open", "workspace_write", "mcp_tool")) denied(context(name))
        for (name in listOf("phone_open", "app_playbook_get", "app_playbook_save")) {
            denied(context(name, mapOf("package" to "dev.other")))
            allowed(context(name, mapOf("package" to target)).copy(screenPackage = "dev.other"))
        }
        for (name in listOf("phone_screen", "phone_screenshot", "phone_scroll", "phone_tap")) {
            denied(context(name, mapOf("direction" to "down")).copy(screenPackage = "com.android.permissioncontroller"))
        }
        allowed(context("phone_screen"))
        allowed(context("phone_screenshot"))
        allowed(context("phone_scroll", mapOf("direction" to "down")))
        denied(context("phone_scroll", mapOf("direction" to "forward")))
        allowed(context("phone_key", mapOf("key" to "back")).copy(screenPackage = "dev.other"))
        denied(context("phone_key", mapOf("key" to "home")))
        denied(context("phone_key", mapOf("key" to "recents")))
        assertEquals("PAYMENT_HARD_DENIED", ActionSafetyPolicy.evaluate(
            context("phone_open", mapOf("package" to "com.eg.android.AlipayGphone")),
        ).code)
        assertEquals("PAYMENT_HARD_DENIED", ActionSafetyPolicy.evaluate(
            context("phone_screen").copy(explorePackage = "com.eg.android.AlipayGphone"),
        ).code)
    }

    @Test fun `step screenshot scroll and login wall limits are independent`() {
        val shots = ExploreBudgetGuard()
        repeat(3) { assertTrue(shots.nextStep()); assertNull(shots.reserve("phone_screenshot", null)) }
        assertTrue(shots.nextStep())
        assertEquals("EXPLORE_SCREENSHOT_LIMIT", shots.reserve("phone_screenshot", null))
        val scrolls = ExploreBudgetGuard()
        repeat(2) { assertTrue(scrolls.nextStep()); assertNull(scrolls.reserve("phone_scroll", "home")) }
        assertTrue(scrolls.nextStep())
        assertEquals("EXPLORE_SCROLL_LIMIT", scrolls.reserve("phone_scroll", "home"))
        assertTrue(scrolls.nextStep())
        assertNull(scrolls.reserve("phone_scroll", "categories"))
        assertTrue(scrolls.nextStep())
        scrolls.foundLoginWall()
        assertTrue(scrolls.saving)
        assertEquals("EXPLORE_SAVE_REQUIRED", scrolls.reserve("phone_key", null))
        val steps = ExploreBudgetGuard()
        repeat(7) { assertTrue(steps.nextStep()); assertFalse(steps.saving) }
        repeat(3) {
            assertTrue(steps.nextStep())
            assertTrue(steps.saving)
            assertEquals("EXPLORE_SAVE_REQUIRED", steps.reserve("phone_screen", "home"))
            assertNull(steps.reserve("app_playbook_save", null))
        }
        assertEquals(10, steps.step)
        assertFalse(steps.nextStep())
    }

    @Test fun `only a structured target save ends the run successfully and clears staleness`() {
        val store = AppPlaybookStore(temp.root)
        store.save(installed.copy(appVersion = "11.0"), AppPlaybookPatch(summary = "旧版"), AppPlaybook.Source.AUTO)
        assertTrue(store.getInstalled(installed)!!.stale)
        val offered = mutableListOf<List<String>>()
        val trace = mutableListOf<String>()
        val read = tool("phone_screen") { ToolOutput(ToolStatus.OK, "{}") }
        val save = AppPlaybookSaveTool(store, { listOf(installed) }, requireStructure = true)
        val model = object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                offered += request.tools.map(ToolSpec::name)
                val call = when (offered.size) {
                    1 -> ToolCall("read", "phone_screen")
                    in 2..7 -> return ModelReply.Text("手册已完成")
                    8 -> ToolCall("late", "phone_screen")
                    9 -> ToolCall("invalid", "app_playbook_save", mapOf("package" to target))
                    else -> ToolCall("save", "app_playbook_save", structured())
                }
                return ModelReply.Calls(listOf(call))
            }
        }
        val result = AppPlaybookExplorer(model, listOf(read, save, tool("phone_type") { error("unexpected") }),
            { call, _ -> context(call.name, call.arguments) }, { AppPlaybookExplorer.Page("home") },
            { false }, { _, _ -> }, { _, _, _, code -> trace += code },
        ).run(target)
        assertEquals("SAVED", result)
        assertEquals(10, offered.size)
        assertTrue(offered.flatten().none { it == "phone_type" })
        assertEquals(List(3) { listOf("app_playbook_save") }, offered.takeLast(3))
        assertEquals(listOf("OK", "EXPLORE_SAVE_REQUIRED", "EMPTY_PLAYBOOK", "OK"), trace)
        val saved = AppPlaybookStore(temp.root).get(target)!!
        assertEquals("12.1", saved.appVersion)
        assertFalse(saved.stale)
        assertEquals(AppPlaybook.Source.AUTO, saved.source)
    }

    @Test fun `login wall is recorded and model prose or a batched tool reply can never claim success`() {
        val store = AppPlaybookStore(temp.root)
        val save = AppPlaybookSaveTool(store, { listOf(installed) }, requireStructure = true)
        val reply = ToolCall("save", "app_playbook_save", structured())
        var attempts = 0
        val engine = AppPlaybookExplorer(object : ModelClient {
            override fun complete(request: ModelRequest): ModelReply {
                assertEquals(listOf("app_playbook_save"), request.tools.map(ToolSpec::name))
                return when (++attempts) {
                    1 -> ModelReply.Text("已保存")
                    2 -> ModelReply.Calls(listOf(reply, reply))
                    else -> ModelReply.Calls(listOf(reply))
                }
            }
        }, listOf(save), { call, _ -> context(call.name, call.arguments) },
            { AppPlaybookExplorer.Page("login", loginWall = true) }, { false }, { _, _ -> }, { _, _, _, _ -> },
        )
        assertEquals("SAVED", engine.run(target))
        assertEquals(3, attempts)
        assertTrue(store.get(target)!!.pitfalls.contains("部分功能需先登录"))
        assertEquals("PAYMENT_HARD_DENIED", engine.run("com.eg.android.AlipayGphone"))
    }

    private fun structured() = mapOf(
        "package" to target, "summary" to "浏览分类", "keywords" to listOf("目录"),
        "entryHints" to listOf("分类页"), "pitfalls" to listOf("核对标题"),
    )

    private fun tool(name: String, action: () -> ToolOutput) = object : AgentTool {
        override val spec = ToolSpec(name, name)
        override val risk = ToolRisk.READ
        override fun execute(call: ToolCall) = action()
    }

    private fun context(name: String, args: Map<String, Any?> = emptyMap()) = ActionSafetyPolicy.ActionContext(
        name, ToolRisk.PHONE, args, screenPackage = target, explorePackage = target, screenVerified = true,
    )

    private fun allowed(ctx: ActionSafetyPolicy.ActionContext) {
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, ActionSafetyPolicy.evaluate(ctx).tier)
    }

    private fun denied(ctx: ActionSafetyPolicy.ActionContext) {
        val verdict = ActionSafetyPolicy.evaluate(ctx)
        assertEquals(ctx.toString(), ActionSafetyPolicy.Tier.HARD_DENY, verdict.tier)
        assertEquals(ActionSafetyPolicy.EXPLORE_WRITE_DENIED, verdict.code)
    }
}
