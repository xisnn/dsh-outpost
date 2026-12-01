package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ElementRelocatorTest {
    private fun element(id: String, text: String = "", description: String = "", className: String = "android.widget.TextView",
                        resourceId: String = "", editable: Boolean = false, password: Boolean = false,
                        centerX: Int = 100, centerY: Int = 200) =
        ElementRelocator.Element(id, text, description, className, resourceId, editable, password, centerX, centerY)

    @Test
    fun uniqueLabelMatchWithinBoundedShiftRelocates() {
        val published = listOf(element("n1", text = "推荐"), element("n2", text = "热门视频标题"))
        val live = listOf(element("n1", text = "推荐"), element("n3", text = "热门视频标题", centerY = 260))
        assertEquals("n3", ElementRelocator.relocate("com.example.feed", "com.example.feed", published, live, "n2"))
    }

    @Test
    fun resourceIdIdentifiesTheControlEvenWhenTheLabelChanged() {
        val published = listOf(element("n4", text = "旧标题", resourceId = "video_title"))
        val live = listOf(element("n2", text = "新标题", resourceId = "video_title", centerX = 180, centerY = 240))
        assertEquals("n2", ElementRelocator.relocate("com.example.feed", "com.example.feed", published, live, "n4"))
    }

    @Test
    fun ambiguousOrDistantMatchesFailClosed() {
        val published = listOf(element("n2", text = "热门视频标题"))
        val ambiguous = listOf(element("n3", text = "热门视频标题"), element("n4", text = "热门视频标题", centerY = 230))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", published, ambiguous, "n2"))
        val distant = listOf(element("n3", text = "热门视频标题", centerY = 200 + ElementRelocator.MAX_SHIFT_PX + 50))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", published, distant, "n2"))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", published, emptyList(), "n2"))
    }

    @Test
    fun packageChangeUnknownIdAndRiskyTargetsNeverRelocate() {
        val published = listOf(element("n2", text = "标题"))
        val live = listOf(element("n2", text = "标题"))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.other.app", published, live, "n2"))
        assertNull(ElementRelocator.relocate(null, null, published, live, "n2"))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", published, live, "n9"))
        val editable = listOf(element("n2", text = "标题", editable = true))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", editable, live, "n2"))
        val password = listOf(element("n2", text = "标题", password = true))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", password, live, "n2"))
        val liveEditable = listOf(element("n2", text = "标题", editable = true))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", published, liveEditable, "n2"))
    }

    @Test
    fun labelOnlyMatchRequiresTheSameRole() {
        val published = listOf(element("n2", text = "标题", className = "android.widget.TextView"))
        val live = listOf(element("n2", text = "标题", className = "android.widget.Button"))
        assertNull(ElementRelocator.relocate("com.example.feed", "com.example.feed", published, live, "n2"))
        val descriptionMatch = listOf(element("n5", text = "别的", description = "标题"))
        assertEquals("n5", ElementRelocator.relocate("com.example.feed", "com.example.feed", published, descriptionMatch, "n2"))
    }
}
