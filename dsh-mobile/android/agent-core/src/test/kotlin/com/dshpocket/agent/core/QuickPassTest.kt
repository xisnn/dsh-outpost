package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class QuickPassTest {
    private val enabled = QuickPassConfig(enabled = true, scope = QuickPassScope.ALWAYS)
    private val pkg = "dev.example.fixture"

    private fun label(text: String, parent: Int? = null) = QuickPassNode(parent = parent, text = text)
    private fun button(text: String) = QuickPassNode(text = text, clickable = true)
    private fun screen(vararg nodes: QuickPassNode) = QuickPassScreen(pkg, 0, nodes.toList())
    private fun rule(vararg nodes: QuickPassNode) = QuickPassEngine().match(enabled, screen(*nodes), null, 0)?.rule?.id

    @Test fun skipIsShortExactAndClickable() {
        for (text in listOf("跳过", "Skip", "跳过 3", "3s 跳过", "跳过(3)", "跳过 3s")) {
            assertEquals(text, "generic_skip", rule(button(text)))
        }
        for (text in listOf("这段引导可以跳过", "点此跳过", "跳过选择并继续", "跳过验证并付款", "跳过并登录", "跳过删除", "Skip now", " Skip 123")) {
            assertNull(text, rule(button(text)))
        }
        assertNull(rule(label("跳过")))
        assertNull(rule(button("跳过").copy(enabled = false)))
        assertNull(rule(button("Skip"), button("Skip")))
        assertNull(rule(button("这段正文描述如何跳过设置").copy(description = "Skip")))
        assertNull(rule(button("这是可点正文"), label("Skip", 0)))
        val wrapped = screen(button(""), label("Skip", 0))
        assertEquals(0, QuickPassEngine().match(enabled, wrapped, null, 0)?.clickIndex)
        assertNull(rule(button(""), label("包装", 0), label("Skip", 1)))
    }

    @Test fun updateAndYouthRequireSeparateContext() {
        for (text in listOf("以后再说", "暂不更新", "下次再说", "忽略此版本", "Not now", "Later")) {
            assertEquals(text, "generic_update_later", rule(label("发现新版本"), button(text)))
            assertNull(text, rule(button(text)))
        }
        for (context in listOf("青少年模式", "未成年人保护", "护眼模式")) {
            assertEquals("generic_youth_notice", rule(label(context), button("我知道了")))
            assertEquals("generic_youth_notice", rule(label(context), button("知道了")))
        }
        assertNull(rule(label("一般通知"), button("我知道了")))
        assertNull(rule(label("青少年模式"), button("我知道了并同意")))
        assertNull(rule(label("发现新版本"), button("下次再说并安装")))
    }

    @Test fun sensitivePagesAndUnsafeControlFamiliesCannotClick() {
        val engine = QuickPassEngine()
        for (packageName in listOf("dev.example.bank", "dev.example.wallet", "com.android.systemui", "com.dshpocket")) {
            assertNull(engine.match(enabled, screen(button("Skip")).copy(packageName = packageName), null, 0))
        }
        for (node in listOf(label("Password"), label("输入验证码"), label("请输入银行卡号"),
            label("付款方式"), label("").copy(password = true), button("Skip").copy(password = true))) {
            assertNull(rule(button("Skip"), node))
        }
        assertNull(engine.match(enabled, screen(button("Skip")).copy(sensitive = true), null, 0))
        assertNull(rule(button("确认支付"), label("Skip", 0)))
        assertNull(rule(button(""), label("Skip", 0), label("发送", 0)))
        assertNull(rule(button("Skip").copy(description = "Confirm")))
        assertNull(rule(button("Skip").copy(resourceId = "dev.example.fixture:id/sendMessage")))
        assertNull(rule(button("Skip").copy(checkable = true)))
        assertEquals("generic_skip", rule(button("确认支付"), button("跳过验证并付款"), button("发送"), button("Skip")))
    }

    @Test fun scopeAndExclusionsAreCheckedBeforeMatching() {
        val engine = QuickPassEngine()
        val task = QuickPassConfig(enabled = true)
        val primary = screen(button("Skip"))
        val secondary = primary.copy(displayId = 7)
        assertFalse(QuickPassConfig().enabled)
        assertEquals(QuickPassScope.TASK_ONLY, QuickPassConfig().scope)
        assertNull(engine.match(QuickPassConfig(), primary, 0, 0))
        assertNull(engine.match(task, primary, null, 0))
        assertNull(engine.match(task, primary, -1, 0))
        assertNull(engine.match(task, primary, 7, 0))
        assertNull(engine.match(task, secondary, 0, 0))
        assertNotNull(engine.match(task, primary, 0, 0))
        assertNotNull(engine.match(task, secondary, 7, 0))
        assertNotNull(engine.match(enabled, primary, null, 0))
        assertNotNull(engine.match(enabled, secondary, null, 0))
        assertNull(engine.match(enabled.copy(excludedPackages = setOf(pkg)), primary, null, 0))
    }

    @Test fun successfulClicksThrottleBothScreenAndRule() {
        val engine = QuickPassEngine()
        val skip = screen(button("跳过 3"))
        val otherRule = screen(label("发现新版本"), button("Later"))
        val first = requireNotNull(engine.match(enabled, skip, null, 1_000))
        assertNotNull(engine.match(enabled, skip, null, 1_001))
        engine.recordClick(skip, first, 1_000)
        assertNull(engine.match(enabled, skip.copy(displayId = 7), null, 2_799))
        assertNull(engine.match(enabled, otherRule, null, 2_799))
        assertNotNull(engine.match(enabled, otherRule.copy(displayId = 7), null, 2_799))
        assertNotNull(engine.match(enabled, skip, null, 2_800))
    }

    @Test fun customRulesMatchExactTextOrOwnedIdAndRespectContextAndEnablement() {
        val custom = QuickPassRule("local", "关闭导览", resourceId = "$pkg:id/hide_tour", context = "欢迎", packageName = pkg)
        val target = button("关闭").copy(resourceId = "$pkg:id/hide_tour")
        val config = enabled.copy(customRules = listOf(QuickPassRule.validate(custom)), disabledTemplates = setOf("generic_skip"))
        val engine = QuickPassEngine()
        assertNull(engine.match(config, screen(button("Skip")), null, 0))
        assertNull(engine.match(config, screen(target), null, 0))
        assertNull(engine.match(config, screen(label("欢迎"), target).copy(packageName = "dev.example.other"), null, 0))
        assertNull(engine.match(config, screen(label("欢迎"), target.copy(description = "发送")), null, 0))
        assertEquals("local", engine.match(config, screen(label("欢迎回来"), target), null, 0)?.rule?.id)
        val exact = custom.copy(resourceId = null, text = "关闭导览", context = null)
        assertNull(engine.match(config.copy(customRules = listOf(exact)), screen(button("关闭导览并继续")), null, 0))
        assertNull(engine.match(config.copy(customRules = listOf(exact.copy(enabled = false))), screen(button("关闭导览")), null, 0))
    }

    @Test fun importRejectsProtectedTargetsAndInvalidRuleBundlesAtomically() {
        val store = QuickPassStore()
        val good = """{"id":"local","name":"导览","text":"关闭导览"}"""
        fun bundle(items: String) = """{"version":1,"rules":[$items]}"""
        for (text in listOf("确认支付", "转账", "确认", "同意", "允许", "授权", "密码", "验证码", "删除", "卸载", "发送", "下单", "发 送", "ＡＬＬＯＷ")) {
            assertThrows(IllegalArgumentException::class.java) { store.importRules(bundle("$good," + good.replace("local", "bad").replace("关闭导览", text))) }
        }
        for (json in listOf(
            bundle(good.dropLast(1) + """, "packageName":"dev.example.bank"}"""),
            bundle(good.replace("\"text\":\"关闭导览\"", "\"resourceId\":\"dev.example.wallet:id/close\"")),
            bundle(good.replace("\"text\":\"关闭导览\"", "\"resourceId\":\"dev.example.fixture:id/confirmPayment\"")),
            bundle(good + "," + good), bundle(List(51) { good }.joinToString(",")),
            bundle(good.replace("关闭导览", "关".repeat(33))), bundle(good.dropLast(1) + """, "enabled":"true"}"""),
            bundle(good).replace("\"version\":1", "\"version\":\"1\""), "[{}]", "{".repeat(8),
        )) {
            assertThrows(json, IllegalArgumentException::class.java) { store.importRules(json) }
        }
        assertTrue(store.config().customRules.isEmpty())
        assertEquals(1, store.validateImport(bundle(good)))
        assertTrue(store.config().customRules.isEmpty())
        assertEquals(1, store.importRules(bundle(good)))
        assertEquals(1, store.importRules(store.exportRules()))
        assertEquals("关闭导览", store.config().customRules.single().text)
        assertThrows(IllegalArgumentException::class.java) { store.importRules(bundle(good.replace("关闭导览", "关闭提示"))) }
    }

    @Test fun reloadPreservesSettingsAndBoundedLogWithDailyCount() {
        val disk = mutableMapOf<String, String>()
        fun open() = QuickPassStore(disk::get, { key, value -> disk[key] = value }, setOf("dev.example.launcher"))
        val store = open()
        store.update(true, QuickPassScope.ALWAYS)
        store.setRuleEnabled("generic_update_later", false)
        store.upsert(QuickPassRule("local", "导览", "关闭导览"))
        store.setRuleEnabled("local", false)
        store.setExcluded(pkg, true)
        store.setExcluded("dev.example.launcher", false)
        repeat(35) { store.record("2026-11-30", QuickPassTrigger(it.toLong(), pkg, "夹具", "local", "导览", "关闭导览")) }
        val restored = open()
        assertEquals(store.config(), restored.config())
        assertTrue("dev.example.launcher" in restored.config().excludedPackages)
        assertEquals(35, restored.activity("2026-11-30").todayCount)
        assertEquals((34L downTo 5L).toList(), restored.activity("2026-11-30").recent.map { it.timeMs })
        assertEquals(0, restored.activity("2026-12-01").todayCount)
        restored.record("2026-12-01", restored.activity("2026-12-01").recent.first().copy(timeMs = 36))
        assertEquals(1, restored.activity("2026-12-01").todayCount)
        restored.clearActivity()
        assertEquals(QuickPassStore.Activity(emptyList(), 0), open().activity("2026-12-01"))
        restored.removeRule("local")
        assertTrue(open().config().customRules.isEmpty())
    }
}
