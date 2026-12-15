package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class SplashSkipPolicyTest {
    private val pkg = "dev.rurea.fixture"
    private val id = "$pkg:id/tour_end"
    private val frame = SplashBounds(0, 0, 400, 800)
    private val badge = SplashBounds(305, 30, 380, 70)
    private val config = QuickPassConfig(enabled = true, scope = QuickPassScope.ALWAYS)
    private val root = QuickPassNode(bounds = frame)
    private val icon = QuickPassNode(parent = 0, bounds = badge, resourceId = "$pkg:id/splash_skip", clickable = true)
    private fun match(vararg nodes: QuickPassNode, ids: List<String> = emptyList(), c: QuickPassConfig = config) =
        QuickPassEngine().match(c, QuickPassScreen(pkg, 0, listOf(root) + nodes, rememberedIds = ids), null, 0)

    @Test fun queryOrderAndOwnedIconOrExactText() {
        assertEquals(listOf(id, icon.resourceId), SplashSkipPolicy.queryIds(pkg, listOf(id, icon.resourceId)).take(2))
        assertEquals("memory", match(icon.copy(resourceId = id), ids = listOf(id))?.source)
        assertEquals("common-id", match(icon)?.source)
        for (label in listOf("SKIP", "关闭广告", "跳过 3s", "跳過", "關閉廣告")) assertEquals("text", match(icon.copy(text = label, resourceId = id))?.source)
        assertNull(match(icon.copy(text = "查看详情"), ids = listOf(icon.resourceId)))
        assertNull(match(icon.copy(resourceId = "other.app:id/splash_skip")))
        assertNull(match(icon.copy(resourceId = "$pkg:id/close")))
        assertNull(match(icon, c = config.copy(disabledTemplates = setOf("generic_skip"))))
    }

    @Test fun wideLabeledBannerAndSensitiveInputIdBlockClicks() {
        assertNull(match(icon.copy(text = "跳过", bounds = SplashBounds(0, 4, 400, 50))))
        assertNull(match(icon, root.copy(editable = true, resourceId = "$pkg:id/verification_code")))
        assertFalse(SplashSkipPolicy.confirmsDeparture(false, 500)); assertFalse(SplashSkipPolicy.confirmsDeparture(true, 140))
        assertTrue(SplashSkipPolicy.confirmsDeparture(true, 1200)); assertFalse(SplashSkipPolicy.confirmsDeparture(true, 30_001))
    }

    @Test fun geometryRejectsCenterOutsideLargeAndEmpty() {
        assertTrue(badge.badgeIn(frame)); assertTrue(SplashBounds(2, 720, 80, 770).badgeIn(frame))
        for (bad in listOf(frame, SplashBounds(0,0,200,60), SplashBounds(120,300,160,350), SplashBounds(-1,0,20,20),
            SplashBounds(0,0,0,10), SplashBounds(2,2,30,300), SplashBounds(340,780,380,810))) {
            assertFalse(bad.badgeIn(frame)); assertNull(match(icon.copy(bounds = bad)))
        }
        assertFalse(badge.badgeIn(SplashBounds(0,0,0,0)))
    }

    @Test fun rejectsUnsafeAncestorsAndPagesForGestureAndId() {
        val silent = icon.copy(clickable = false, parent = 1)
        for (bad in listOf(root.copy(checkable = true), root.copy(editable = true), root.copy(text = "授权"), root.copy(resourceId = "$pkg:id/sendMessage"),
            root.copy(clickable = true), root.copy(enabled = false))) assertNull(match(bad, silent))
        for (sensitive in listOf(root.copy(password = true), root.copy(text = "输入验证码"), root.copy(hint = "Password"))) assertNull(match(icon, sensitive))
        assertNull(match(icon.copy(enabled = false))); assertNull(match(icon, icon.copy(resourceId = id, text = "skip")))
        assertNull(match(icon, c = config.copy(excludedPackages = setOf(pkg)))); assertNull(match(icon, c = config.copy(scope = QuickPassScope.TASK_ONLY)))
    }

    @Test fun nearestSafeClickableAncestorAndGestureOnlyBadge() {
        val outer = icon.copy(resourceId = "", text = "Skip")
        val child = icon.copy(parent = 2, clickable = false, text = "Skip")
        assertEquals(1, match(outer, root.copy(parent = 1, bounds = badge), child)?.clickIndex)
        assertEquals(1, match(icon.copy(clickable = false))?.clickIndex)
        assertNull(match(icon.copy(clickable = false, bounds = frame)))
    }

    @Test fun windowGateRejectsEveryProtectedBoundary() {
        fun allows(c: QuickPassConfig = config, name: String = pkg, task: Int? = 2, display: Int = 2, current: Boolean = true,
            bound: String? = null, protected: Boolean = false, blocked: Boolean = false, locked: Boolean = false) =
            SplashSkipPolicy.allowsWindow(c,name,task,display,current,bound,protected,blocked,locked)
        assertTrue(allows()); assertFalse(allows(c = config.copy(enabled = false)))
        for (name in listOf("com.android.systemui", "com.android.launcher3", "com.dshpocket", "com.example.bank")) assertFalse(allows(name = name))
        assertFalse(allows(protected = true)); assertFalse(allows(blocked = true)); assertFalse(allows(locked = true))
        val task = config.copy(scope = QuickPassScope.TASK_ONLY)
        assertFalse(allows(task, task = null)); assertFalse(allows(task, display = 0)); assertFalse(allows(task, current = false))
        assertFalse(allows(task, bound = "com.other")); assertTrue(allows(task)); assertTrue(allows(task, bound = pkg))
        assertFalse(allows(c = config.copy(excludedPackages = setOf(pkg))))
    }

    @Test fun gesturePointRejectsCoveringSiblingsAndUnsafeOuterReceivers() {
        fun safe(parent: QuickPassNode, vararg others: QuickPassNode) = SplashSkipPolicy.clearGesturePoint(
            QuickPassScreen(pkg, 0, listOf(root, parent.copy(parent = 0), icon.copy(parent = 1)) + others), 2, badge)
        assertTrue(safe(root)); assertTrue(safe(root.copy(clickable = true, bounds = badge)))
        for (bad in listOf(root.copy(clickable = true), root.copy(checkable = true), root.copy(editable = true),
            root.copy(resourceId = "$pkg:id/pay"), root.copy(text = "发送"))) assertFalse(safe(bad))
        assertFalse(safe(root,icon.copy(clickable = false))); assertTrue(safe(root,root.copy(bounds = SplashBounds(5,5,45,45))))
    }

    @Test fun retryOnlyIfSameSafeControlAndAtMostTwice() {
        fun decide(same: Boolean, present: Boolean, identity: Boolean, safe: Boolean, count: Int) = SplashSkipPolicy.followUp(same,present,identity,safe,count).name
        assertEquals("FINISH",decide(true,false,false,false,2))
        assertEquals("STOP",decide(false,false,true,true,0)); assertEquals("STOP",decide(false,true,true,true,0))
        assertEquals("STOP",decide(true,true,false,true,0)); assertEquals("STOP",decide(true,true,true,false,0))
        for (n in 0..1) assertEquals("GESTURE",decide(true,true,true,true,n))
        assertEquals("STOP",decide(true,true,true,true,2))
    }

    @Test fun memoryPersistsThreePerAppPromotesAndNeverExports() {
        val disk = mutableMapOf<String,String>()
        fun open() = QuickPassStore(disk::get, { k,v -> disk[k] = v })
        val store = open(); val m = store.splashMemory
        for (name in listOf("a","b","c","a","d")) m.confirm(pkg,"$pkg:id/$name",pkg,true,0)
        assertEquals(listOf("d","a","c").map { "$pkg:id/$it" },open().splashMemory.ids(pkg))
        assertTrue(m.confirm("com.other", "com.other:id/a", "com.other",true,0)); assertEquals(2,m.snapshot().size)
        assertFalse(store.exportRules().contains(":id/")); assertEquals(setOf("splashSkipIds"),disk.keys)
        m.clear(); assertTrue(open().splashMemory.snapshot().isEmpty()); assertFalse(m.confirm(pkg,id,pkg,true,0))
    }

    @Test fun incompleteOrForeignVerificationNeverLearns() {
        val m = SplashSkipMemory({ "malformed" }, {})
        assertFalse(m.confirm(pkg,id,"com.store",true,0)); assertFalse(m.confirm(pkg,id,pkg,false,0))
        for (bad in listOf("", "foreign.app:id/skip", "$pkg:id/sendMessage", "$pkg:id/../../oops")) assertFalse(m.confirm(pkg,bad,pkg,true,0))
        assertTrue(m.snapshot().isEmpty())
    }
}
