package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class R2781CapsuleOpticsAndCleanCopyTest {

    @Test
    fun `native capsule optics computes concentric end caps and asymmetric horizontal padding across heights`() {
        val heights = listOf(24, 28, 32, 36, 40, 44)
        for (h in heights) {
            val textOnly = CapsuleOptics.compute(h, CapsuleOptics.LayoutKind.TEXT_ONLY)
            val leadIcon = CapsuleOptics.compute(h, CapsuleOptics.LayoutKind.LEADING_ICON, leadingGlyph = "＋")
            val leadCircle = CapsuleOptics.compute(
                h,
                CapsuleOptics.LayoutKind.LEADING_CIRCLE,
                leadingSizeDp = (h * 0.65f).toInt(),
            )
            val trailIcon = CapsuleOptics.compute(h, CapsuleOptics.LayoutKind.TRAILING_ICON, trailingGlyph = "▸")
            val both = CapsuleOptics.compute(
                h,
                CapsuleOptics.LayoutKind.BOTH,
                leadingSlot = CapsuleOptics.EndSlot.CIRCLE,
                leadingSizeDp = (h * 0.6f).toInt(),
                trailingSlot = CapsuleOptics.EndSlot.ICON,
                trailingGlyph = "›",
            )

            assertEquals("H=$h text-only symmetric", textOnly.paddingStartDp, textOnly.paddingEndDp)
            assertTrue("H=$h text-only >= 10dp", textOnly.paddingStartDp >= 10)

            assertEquals(textOnly.paddingEndDp, leadIcon.paddingEndDp)
            val leadDiff = leadIcon.paddingEndDp - leadIcon.paddingStartDp
            assertTrue("H=$h leading-icon diff=$leadDiff in 2..4", leadDiff in 2..4)

            assertEquals(textOnly.paddingStartDp, trailIcon.paddingStartDp)
            val trailDiff = trailIcon.paddingStartDp - trailIcon.paddingEndDp
            assertTrue("H=$h trailing-icon diff=$trailDiff in 2..4", trailDiff in 2..4)

            assertTrue("H=$h concentric inset >= 2", leadCircle.paddingStartDp >= 2)
            assertNotNull(leadCircle.leadingInnerRadiusDp)
            assertEquals(
                CapsuleOptics.concentricInnerRadiusDp(h, leadCircle.paddingStartDp),
                leadCircle.leadingInnerRadiusDp!!,
                0.01f,
            )
            assertTrue("H=$h leading-circle tighter on circle side", leadCircle.paddingStartDp < leadCircle.paddingEndDp)

            assertTrue("H=$h both independent ends", both.paddingStartDp >= 2 && both.paddingEndDp >= 6)
            assertTrue("H=$h gap in 4..8", textOnly.gapDp in 4..8)
        }

        assertTrue(CapsuleOptics.glyphOpticalOffset("▸").txDp > 0f)
        assertTrue(CapsuleOptics.glyphOpticalOffset("›").txDp > 0f)
        assertTrue(CapsuleOptics.glyphOpticalOffset("‹").txDp < 0f)
        assertTrue(CapsuleOptics.glyphOpticalOffset("▾").tyDp > 0f)
        assertTrue(CapsuleOptics.glyphOpticalOffset("▴").tyDp < 0f)
    }

    @Test
    fun `empty session card builder stays memory-grounded silently with zero explicit memory jargon`() {
        val payload = EmptySessionCardBuilder.build(
            isBuddy = true,
            name = "青岚",
            personaEnabled = true,
            personaText = "温润随行",
            topics = listOf(
                EmptySessionCardBuilder.TopicInput(
                    title = "项目与决定",
                    body = "- 集合地点：南门咖啡馆周六上午九点",
                ),
                EmptySessionCardBuilder.TopicInput(
                    title = "习惯与偏好",
                    body = "- 饮品：少冰燕麦拿铁",
                ),
            ),
            memories = listOf(
                EmptySessionCardBuilder.MemoryInput(
                    key = "发布计划",
                    value = "下周三完成验收回归",
                    kind = "project",
                    pinned = true,
                ),
                EmptySessionCardBuilder.MemoryInput(
                    key = "周末安排",
                    value = "去湖边骑行十公里",
                    kind = "fact",
                ),
            ),
        )
        assertTrue(payload.hasMemory)
        assertTrue(payload.cards.size in 2..3)
        val json = payload.toJsonObject().toString()
        assertTrue(json.contains("\"version\":${EmptySessionCardBuilder.CACHE_VERSION}"))
        assertTrue(EmptySessionCardBuilder.CACHE_VERSION >= 2)

        val forbidden = listOf("基于记忆", "基于我之前记下", "结合我之前记录", "记忆建议", "来自记忆", "记下", "留下的习惯")
        val allUserFacing = buildList {
            add(payload.collapsedTitle)
            add(payload.collapsedPreview)
            for (c in payload.cards) {
                add(c.title)
                add(c.reason)
                add(c.ctaLabel)
                add(c.prompt)
                add(c.badge)
            }
        }
        for (text in allUserFacing) {
            for (bad in forbidden) {
                assertFalse("unexpected memory jargon '$bad' in '$text'", text.contains(bad))
            }
        }
        // Still grounded in scoped facts silently
        assertTrue(allUserFacing.any { "验收回归" in it || "南门咖啡馆" in it || "少冰燕麦拿铁" in it })
    }
}
