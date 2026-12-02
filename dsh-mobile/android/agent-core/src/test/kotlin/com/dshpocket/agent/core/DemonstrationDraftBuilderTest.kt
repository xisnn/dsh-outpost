package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class DemonstrationDraftBuilderTest {
    private val pkg = "org.example.reader"
    private val draft = DemonstrationDraftBuilder.build("Find saved articles", listOf(
        DemonstrationStep(DemonstrationAction.OPEN, pkg, "Reader"),
        DemonstrationStep(DemonstrationAction.CLICK, pkg, "Favorites"),
        DemonstrationStep(DemonstrationAction.INPUT, pkg, "Search"),
        DemonstrationStep(DemonstrationAction.SCROLL, pkg, ""),
    ))

    @Test fun createsSemanticEditableDraftWithProvenance() {
        assertEquals("demonstrated", draft.source)
        assertEquals("Find saved articles", draft.goal)
        assertTrue(draft.steps[2].text.contains("Search"))
        assertTrue(draft.steps[3].text.contains("未命名控件"))
        val updated = DemonstrationDraftBuilder.edit(draft, listOf("Open reader", null, "Search for the article", ""))
        assertEquals(listOf("Open reader", "Search for the article"), updated.steps.map { it.text })
        assertTrue(updated.steps.all { it.packageName == pkg })
    }

    @Test fun rejectsUnconfirmedGoalAndInvalidReview() {
        for (goal in listOf("", "   ", "x".repeat(121), "验证码 １２３４５６", "Bearer testfixture123")) {
            assertTrue(runCatching { DemonstrationDraftBuilder.goal(goal) }.isFailure)
        }
        for (edits in listOf(emptyList(), List(4) { null }, listOf("Find password", null, null, null),
            listOf("tap (20, 40)", null, null, null), listOf("x".repeat(161), null, null, null))) {
            assertTrue(runCatching { DemonstrationDraftBuilder.edit(draft, edits) }.isFailure)
        }
    }
}
