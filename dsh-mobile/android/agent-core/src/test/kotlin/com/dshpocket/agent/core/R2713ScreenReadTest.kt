package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

/** R27.13: incremental screen receipts, tree-quality text reading, fallback and screenshot history. */
class R2713ScreenReadTest {

    private fun node(path: String, text: String = "", windowId: Int = 7, bounds: String = "0,0,10,10") =
        ScreenTreeDiff.Node(path = path, windowId = windowId, text = text, bounds = bounds)

    @Test fun unchangedScreenProducesNoChanges() {
        val before = listOf(node("w7/0", "首页"), node("w7/0/2", "搜索"))
        assertTrue(ScreenTreeDiff.diff(before, before).isEmpty)
    }

    @Test fun changedNodeReportsOnlyChangedAttributes() {
        val before = listOf(node("w7/0/2", "搜索"))
        val after = listOf(node("w7/0/2", "搜索", bounds = "0,0,20,20"))
        val changes = ScreenTreeDiff.diff(before, after)
        assertEquals(1, changes.updated.size)
        assertNull(changes.updated[0].subtree)
        assertEquals(setOf("bounds"), changes.updated[0].props.keys)
        assertTrue(changes.removed.isEmpty())
    }

    @Test fun newNodeCarriesItsWholeSubtreeAndRemovedReportsRootsOnly() {
        val before = listOf(node("w7/0", "首页"), node("w7/0/1", "旧"))
        val after = listOf(node("w7/0", "首页"), node("w7/1", "新"), node("w7/1/0", "子"))
        val changes = ScreenTreeDiff.diff(before, after)
        assertEquals(listOf("w7/0/1"), changes.removed)
        val added = changes.updated.single()
        assertEquals("w7/1", added.path)
        assertEquals(listOf("w7/1", "w7/1/0"), added.subtree?.map { it.path })
    }

    @Test fun pathsAreWindowAndChildIndexes() {
        assertEquals("w7/0/2", ScreenTreeDiff.pathOf(7, listOf(0, 2)))
        assertEquals("w3", ScreenTreeDiff.pathOf(3, emptyList()))
    }

    @Test fun fullTreeIsGroupedByWindow() {
        val json = ScreenTreeDiff.fullTreeJson(listOf(node("w7/0", "a", 7), node("w9/0", "b", 9)))
        assertEquals(setOf("w7", "w9"), json.keys)
    }

    @Test fun treeGoodEnoughOrProtectedMeansNoTextRead() {
        val good = TreeQuality.assess(TreeQuality.Input("app", labels = listOf("a", "b", "c"), nodeCount = 3))
        assertEquals(TreeQuality.Decision.SUFFICIENT, good.decision)
        assertFalse(good.readsText)
        for (protected in listOf(
            TreeQuality.Input("app", denial = "SENSITIVE_SCREEN"),
            TreeQuality.Input("app", hasPasswordNode = true),
            TreeQuality.Input("app", paymentPackage = true),
            TreeQuality.Input("app", protectedScreen = true),
        )) {
            assertEquals(TreeQuality.Decision.PROTECTED, TreeQuality.assess(protected).decision)
            assertFalse(TreeQuality.assess(protected).readsText)
        }
    }

    @Test fun thinOrPixelOnlyTreeReadsTextFirst() {
        val thin = TreeQuality.assess(TreeQuality.Input("app", labels = listOf("a"), nodeCount = 2))
        assertEquals(TreeQuality.Decision.UNCERTAIN, thin.decision)
        assertTrue(thin.readsText)
        val video = TreeQuality.assess(TreeQuality.Input("app", labels = listOf("a", "b", "c"), nodeCount = 3, pixelOnlySurface = true))
        assertEquals(TreeQuality.Decision.UNCERTAIN, video.decision)
    }

    @Test fun threeNewLinesMakeTheReadingPartial() {
        val lines = listOf(
            ScreenOcrFallbackPolicy.Line("标题一", ScreenOcrFallbackPolicy.Region(0, 0, 100, 20)),
            ScreenOcrFallbackPolicy.Line("标题二", ScreenOcrFallbackPolicy.Region(0, 30, 100, 50)),
            ScreenOcrFallbackPolicy.Line("标题三", ScreenOcrFallbackPolicy.Region(0, 60, 100, 80)),
        )
        val supplement = TreeQuality.merge(listOf("首页"), lines)
        assertEquals(3, supplement.addedLines)
        assertEquals(TreeQuality.Status.PARTIAL, supplement.status)
    }

    @Test fun textReadOnlyFillsWhatTheTreeLacksAndDropsBadLines() {
        val lines = listOf(
            ScreenOcrFallbackPolicy.Line("首页", ScreenOcrFallbackPolicy.Region(0, 0, 100, 20)),
            ScreenOcrFallbackPolicy.Line("新标题", ScreenOcrFallbackPolicy.Region(0, 30, 100, 50)),
            ScreenOcrFallbackPolicy.Line("|||", ScreenOcrFallbackPolicy.Region(0, 60, 100, 80)),
            ScreenOcrFallbackPolicy.Line("密码框里的字", ScreenOcrFallbackPolicy.Region(0, 90, 100, 110)),
        )
        val supplement = TreeQuality.merge(
            listOf("首页"),
            lines,
            listOf(ScreenOcrFallbackPolicy.Region(0, 85, 100, 115)),
        )
        assertEquals(listOf("新标题"), supplement.visibleText)
        assertEquals(TreeQuality.Status.OK, supplement.status)
    }

    @Test fun emptyTreeIsReadTwiceBeforeItCountsAsEmpty() {
        assertTrue(ScreenReadFallback.needsReread(empty = true, attemptsSoFar = 1))
        assertFalse(ScreenReadFallback.needsReread(empty = true, attemptsSoFar = 2))
        assertFalse(ScreenReadFallback.needsReread(empty = false, attemptsSoFar = 1))
        assertEquals("empty", ScreenReadFallback.emptyStatus(2))
        assertEquals("retry", ScreenReadFallback.emptyStatus(1))
    }

    @Test fun unreadableWindowWithScreenshotGoesVisualWithoutRelaunching() {
        val plan = ScreenReadFallback.plan(treeGoodEnough = false, windowReadable = false, screenshotAvailable = true)
        assertEquals(ScreenReadFallback.Route.VISION, plan.route)
        assertTrue(plan.note.contains("do not launch the app again"))
        val blocked = ScreenReadFallback.plan(treeGoodEnough = false, windowReadable = false, screenshotAvailable = false)
        assertEquals(ScreenReadFallback.Route.STOP, blocked.route)
    }

    @Test fun everyTextReadFailureHasANamedStatus() {
        assertEquals(TreeQuality.Status.EMPTY, TreeQuality.statusOfFailure("no_active_window"))
        assertEquals(TreeQuality.Status.ILLEGIBLE, TreeQuality.statusOfFailure("black_frame"))
        assertEquals(TreeQuality.Status.TIMEOUT, TreeQuality.statusOfFailure("recognition_timeout"))
        assertEquals(TreeQuality.Status.UNAVAILABLE, TreeQuality.statusOfFailure("not_connected"))
        assertEquals(TreeQuality.Status.FAILED, TreeQuality.statusOfFailure("native_crash"))
    }

    @Test fun boxMissingFromTreeIsTappedThenPastedAndCheckedBeforeAndAfter() {
        val plan = ScreenReadFallback.pastePlan(inputInTree = false)
        assertTrue(plan.tapFirst)
        assertTrue(plan.useClipboard)
        assertTrue(plan.verifyBeforeAfter)
        assertEquals("tap_then_clipboard_paste", plan.method)
        val inTree = ScreenReadFallback.pastePlan(inputInTree = true)
        assertFalse(inTree.useClipboard)
    }

    @Test fun pasteIsConfirmedByTheTextReadAfterTyping() {
        assertTrue(ScreenReadFallback.verifyPaste("", "搜索 408", "408").applied)
        assertFalse(ScreenReadFallback.verifyPaste("搜索", "搜索", "408").applied)
        assertFalse(ScreenReadFallback.verifyPaste("", "搜索 409", "408").applied)
    }

    @Test fun videoAndLiveScreensAreNeverPaused() {
        assertTrue(ScreenReadFallback.refusesPause("暂停视频，按钮"))
        assertTrue(ScreenReadFallback.refusesPause("Pause video"))
        assertFalse(ScreenReadFallback.refusesPause("搜索"))
        assertTrue(ScreenReadFallback.mediaWaitPlan(4_000L).note.contains("never paused"))
    }

    @Test fun screenshotIsAttachedOnlyWhenTheTreeIsNotEnough() {
        assertFalse(ScreenshotHistory.shouldAttach(treeGoodEnough = true, protectedScreen = false, paymentPackage = false))
        assertTrue(ScreenshotHistory.shouldAttach(treeGoodEnough = false, protectedScreen = false, paymentPackage = false))
        assertFalse(ScreenshotHistory.shouldAttach(treeGoodEnough = false, protectedScreen = true, paymentPackage = false))
        assertFalse(ScreenshotHistory.shouldAttach(treeGoodEnough = false, protectedScreen = false, paymentPackage = true))
        assertEquals("tool_call", ScreenshotHistory.CAPTURE_TRIGGER)
    }

    @Test fun oldestScreenshotsBecomePlaceholdersAndRecentOnesStayRecallable() {
        val history = ScreenshotHistory.History(maxImages = 2)
        val first = history.add(ModelImagePart("image/jpeg", "a"))
        val second = history.add(ModelImagePart("image/jpeg", "b"))
        val third = history.add(ModelImagePart("image/jpeg", "c"))
        assertEquals(2, history.liveCount())
        assertEquals(1, history.placeholderCount())
        assertNull(history.recall(first))
        assertEquals("b", history.recall(second)?.base64Data)
        assertEquals("c", history.recall(third)?.base64Data)
        assertEquals(listOf(first, second, third), history.ids())
    }
}