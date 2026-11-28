package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CollectionBudgetGuardTest {
    private val scroll = ToolCall("scroll", "phone_scroll", mapOf("direction" to "down"))
    private val tap = ToolCall("tap", "phone_tap", mapOf("element" to "n1"))
    private val back = ToolCall("back", "phone_key", mapOf("key" to "back"))
    private val page = screen("post")

    @Test
    fun blocksThirteenthSampleEvenWhenNotesKeepArriving() {
        val guard = CollectionBudgetGuard("Collect posts", 32)
        repeat(12) { index ->
            assertNull(guard.before(tap, 1, screen("listing-$index")))
            guard.after(tap, ToolStatus.OK, screen("listing-$index"), screen("post-$index"))
            append(guard, "source $index")
        }
        assertEquals("COLLECTION_SAMPLE_LIMIT", guard.before(tap, 2, page)?.code)
        assertNull(guard.before(back, 2, page))
    }

    @Test
    fun pageScrollCapSurvivesReadsAndResetsAfterNavigation() {
        val guard = CollectionBudgetGuard("Browse", 32)
        repeat(5) { index ->
            val before = screen("scroll-$index")
            val nextIndex = index + 1
            val after = screen("scroll-$nextIndex")
            assertNull(guard.before(scroll, 2, before))
            guard.after(scroll, ToolStatus.OK, before, after)
            guard.after(ToolCall("observe", "phone_screen"), ToolStatus.OK, after, after)
        }
        val bottom = screen("scroll-5")
        assertEquals("COLLECTION_PAGE_SCROLL_LIMIT", guard.before(scroll, 2, bottom)?.code)
        guard.after(back, ToolStatus.OK, bottom, screen("listing"))
        assertNull(guard.before(scroll, 3, screen("listing")))
    }

    @Test
    fun unchangedAndFailedScrollsTriggerStructuredStall() {
        val guard = CollectionBudgetGuard("Browse", 32)
        assertNull(guard.before(scroll, 1, page))
        guard.after(scroll, ToolStatus.OK, page, page)
        assertNull(guard.before(scroll, 2, page))
        guard.after(scroll, ToolStatus.ERROR, page, null)
        val block = guard.before(scroll, 3, page)
        assertEquals("COLLECTION_SCROLL_STALLED", block?.code)
        assertTrue(block!!.content().contains("\"sampleActions\":2"))
        assertTrue(block.instruction.contains("Go back"))
        assertNull(guard.before(tap, 3, page))
    }

    @Test
    fun onlyDistinctSuccessfullyAppendedNotesResetLossThreshold() {
        val guard = CollectionBudgetGuard("Browse", 32)
        append(guard, "Existing note")
        repeat(8) { index -> assertNull(guard.before(tap, index + 1, page)) }
        append(guard, "  Existing\n note ")
        append(guard, "Failed note", ToolStatus.ERROR)
        assertEquals("COLLECTION_NO_NEW_NOTES", guard.before(tap, 9, page)?.code)
        append(guard, "New note")
        assertNull(guard.before(tap, 10, page))
    }

    @Test
    fun rejectsGoingDeeperInRepeatedPostsUsingTrustedSignatures() {
        val guard = CollectionBudgetGuard("Browse", 32)
        val listing = screen("listing")
        repeat(3) {
            assertNull(guard.before(tap, 3, listing))
            guard.after(tap, ToolStatus.OK, listing, page)
            guard.after(back, ToolStatus.OK, page, listing)
        }
        assertEquals("COLLECTION_REPEATED_PAGE", guard.before(scroll, 3, page)?.code)
        assertNull(guard.before(back, 3, page))
    }

    @Test
    fun wrapUpRejectsContentNavigationAndLeavesDeliveryAvailable() {
        val guard = CollectionBudgetGuard("采集多篇资料并发送到微信", 32)
        assertFalse(guard.wrapUpDue(28))
        assertNull(guard.before(scroll, 27, page))
        assertTrue(guard.wrapUpDue(28))
        val block = guard.before(tap, 28, page)
        assertEquals("COLLECTION_WRAP_UP_RESERVED", block?.code)
        assertEquals(4, block?.stepsRemaining)
        assertNotNull(guard.before(ToolCall("open", "phone_open", mapOf("package" to "com.zhihu.android")), 29, page))
        assertNull(guard.before(tap, 29, CollectionBudgetGuard.Screen(WeChatFileTransfer.PACKAGE, "send")))
        for (tool in listOf("workspace_read", "workspace_append", "workspace_write", "doc_create_word", "workspace_export_public", "phone_share_file")) {
            assertNull(guard.before(ToolCall("wrap", tool), 31, page))
        }
    }

    private fun screen(fingerprint: String) = CollectionBudgetGuard.Screen("com.xingin.xhs", fingerprint)

    private fun append(guard: CollectionBudgetGuard, content: String, status: ToolStatus = ToolStatus.OK) {
        guard.after(ToolCall("note", "workspace_append", mapOf("content" to content)), status, null, null)
    }
}
