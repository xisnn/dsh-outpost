package com.dshpocket.agent.core

import com.dshpocket.agent.core.SomOverlayPlanner.Bounds
import com.dshpocket.agent.core.SomOverlayPlanner.Element
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SomOverlayPlannerTest {
    @Test
    fun `uniform scaling clips partly visible elements and accounts for aspect fit`() {
        val elements = listOf(Element("n4", Bounds(-30, 100, 140, 850), text = "Title"))
        val scaled = SomOverlayPlanner.plan(elements, 400, 800, 200, 400)
        assertEquals(Bounds(0, 50, 70, 400), scaled.marks.single().outline)
        val fitted = SomOverlayPlanner.plan(elements, 400, 800, 240, 400)
        assertEquals(Bounds(20, 50, 90, 400), fitted.marks.single().outline)
        assertTrue(SomOverlayPlanner.plan(elements, 0, 800, 200, 400).marks.isEmpty())
    }

    @Test
    fun `password invisible empty offscreen and anonymous passive elements are omitted`() {
        val bounds = Bounds(10, 50, 200, 100)
        val elements = listOf(
            Element("n1", bounds, hintText = "private", editable = true, isPassword = true),
            Element("n2", bounds, text = "hidden", clickable = true, visible = false),
            Element("n3", Bounds(100, 100, 100, 130), text = "zero"),
            Element("n4", Bounds(400, 500, 500, 600), text = "offscreen"),
            Element("n5", bounds, scrollable = true),
            Element("n6", bounds, text = "A product title"),
        )
        val plan = SomOverlayPlanner.plan(elements, 360, 640, 360, 640)
        assertEquals(listOf("n6"), plan.marks.map { it.id })
        assertEquals("n6 [文本] A product title", plan.legend)
    }

    @Test
    fun `overlapping candidates favor actionable node and labels stay inside without collisions`() {
        val elements = listOf(
            Element("n1", Bounds(0, 0, 360, 640), text = "Container", clickable = true, scrollable = true),
            Element("n2", Bounds(280, 20, 360, 55), text = "Search"),
            Element("n3", Bounds(280, 20, 360, 55), hintText = "Search\nproducts", editable = true),
            Element("n4", Bounds(282, 21, 360, 55), text = "Skip", clickable = true),
            Element("n5", Bounds(282, 22, 360, 56), text = "Home", clickable = true),
        )
        val plan = SomOverlayPlanner.plan(elements, 360, 640, 360, 640)
        assertEquals(setOf("n3", "n4", "n5"), plan.marks.map { it.id }.toSet())
        assertTrue(plan.legend.contains("n3 [输入框] Search products"))
        val labels = plan.marks.map { it.label }
        for ((index, label) in labels.withIndex()) {
            assertTrue(label.left >= 0 && label.top >= 0 && label.right <= 360 && label.bottom <= 640)
            assertFalse(labels.take(index).any { it.overlaps(label, gap = 2) })
        }
    }

    @Test
    fun `mark and legend caps preserve exact snapshot IDs one for one`() {
        val elements = (1..70).map { index ->
            val x = (index % 7) * 130
            val y = (index / 7) * 120 + 40
            Element("n${index + 12}", Bounds(x, y, x + 100, y + 70), text = "Product", clickable = true)
        }
        val capped = SomOverlayPlanner.plan(elements, 1_000, 1_400, 1_000, 1_400)
        assertEquals(SomOverlayPlanner.MAX_MARKS, capped.marks.size)
        val long = SomOverlayPlanner.plan(elements.map { it.copy(text = "商品".repeat(50)) }, 1_000, 1_400, 1_000, 1_400)
        assertTrue(long.marks.isNotEmpty() && long.marks.size < SomOverlayPlanner.MAX_MARKS)
        assertTrue(long.legend.length <= SomOverlayPlanner.MAX_LEGEND_CHARS)
        assertEquals(long.marks.map { it.id }, long.legend.lines().map { it.substringBefore(' ') })
        assertTrue(long.marks.all { mark -> elements.any { it.id == mark.id } })
    }

    @Test
    fun `SoM IDs become actionable only after a model turn and only if marked`() {
        ScreenGuard.reset()
        try {
            ScreenGuard.publish("old")
            ScreenGuard.beginModelTurn()
            ScreenGuard.publish("new", setOf("n3", "n7"))
            assertTrue(ScreenGuard.isStaleForElement("new", "n7"))
            ScreenGuard.beginModelTurn()
            assertFalse(ScreenGuard.isStaleForElement("new", "n7"))
            assertTrue(ScreenGuard.isStaleForElement("new", "n1"))
            ScreenGuard.publish("new")
            assertTrue(ScreenGuard.isStaleForElement("new", "n1"))
            ScreenGuard.beginModelTurn()
            assertFalse(ScreenGuard.isStaleForElement("new", "n1"))
        } finally {
            ScreenGuard.reset()
        }
    }

    @Test
    fun `changing only hint or resource ID invalidates the screen fingerprint`() {
        val element = ScreenGuard.ElementSig("n1", "", "", "EditText", "10 50 200 100", "editable")
        fun fingerprint(sig: ScreenGuard.ElementSig) = ScreenGuard.fingerprint("pkg", 0, false, false, listOf(sig))
        val original = fingerprint(element)
        assertFalse(original == fingerprint(element.copy(hintText = "Search")))
        assertFalse(original == fingerprint(element.copy(resourceId = "et_search")))
    }
}
