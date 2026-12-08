package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

/** R27.13: vision roles and the evidence ledger with its shared selection rule. */
class R2713VisionAndEvidenceTest {

    @Test fun describePromptFixesFourSectionsAndForbidsAdvice() {
        val prompt = VisionRoles.describePrompt()
        for (section in listOf("SCREEN:", "INTERACTIVE:", "NOTABLE:", "CLUES:")) {
            assertTrue(prompt.contains(section))
        }
        assertTrue(prompt.contains("Describe only"))
        assertTrue(prompt.contains("at most " + VisionRoles.MAX_INTERACTIVE_LINES))
        assertTrue(prompt.contains("at most " + VisionRoles.MAX_CLUE_LINES))
        assertTrue(prompt.contains("0.." + VisionRoles.COORDINATE_SPACE))
    }

    @Test fun locatePromptAsksForBoxAndSeenTextOrNull() {
        val prompt = VisionRoles.locatePrompt("搜索按钮")
        assertTrue(prompt.contains("bbox_2d"))
        assertTrue(prompt.contains("seen"))
        assertTrue(prompt.contains("null"))
    }

    @Test fun confirmPromptAnswersYesOrNoOnly() {
        val prompt = VisionRoles.confirmPrompt("搜索按钮")
        assertTrue(prompt.contains("yes or no"))
    }

    @Test fun visionRequestsCarryNoTools() {
        val request = VisionRoles.request(VisionRoles.Role.DESCRIBE, ModelImagePart("image/jpeg", "x"))
        assertTrue(request.tools.isEmpty())
        assertEquals(2, request.messages.size)
    }

    @Test fun protectedAndPaymentScreensNeverReachTheVisionModel() {
        assertEquals("PAYMENT_HARD_DENIED", VisionRoles.denialFor("com.eg.android.AlipayGphone", false, null, false))
        assertEquals("PROTECTED_SCREEN", VisionRoles.denialFor("app", true, "password field", false))
        assertEquals("PROTECTED_SCREEN", VisionRoles.denialFor("app", false, null, true))
        assertEquals("SCREEN_LOCKED", VisionRoles.denialFor("app", false, null, false, locked = true))
        assertNull(VisionRoles.denialFor("app", false, null, false))
    }

    @Test fun locateAnswerParsesBoxAndSeenText() {
        val located = VisionRoles.parseLocate("{\"bbox_2d\": [10, 20, 30, 40], \"seen\": \"搜索\"}")
        assertTrue(located.found)
        assertEquals(listOf(10, 20, 30, 40), located.box)
        assertEquals("搜索", located.seen)
    }

    @Test fun absentOrMalformedLocateAnswerIsNotFound() {
        for (raw in listOf("null", "", "not json", "{\"bbox_2d\": [1,2,3]}", "{\"bbox_2d\": [30,20,10,40]}")) {
            assertFalse(VisionRoles.parseLocate(raw).found)
        }
    }

    @Test fun confirmAnswerIsYesNoOrUnknown() {
        assertEquals(true, VisionRoles.parseConfirm("yes"))
        assertEquals(false, VisionRoles.parseConfirm("No."))
        assertNull(VisionRoles.parseConfirm("maybe"))
    }

    @Test fun describeAnswerIsSplitIntoTheFourSections() {
        val parsed = VisionRoles.parseDescribe(
            "SCREEN: 搜索结果页\nINTERACTIVE: - 搜索框 @ (10, 20); - 返回 @ (5, 5)\nNOTABLE: none\nCLUES: 有三条结果",
        )
        assertEquals("搜索结果页", parsed.screen)
        assertEquals(2, parsed.interactive.size)
        assertEquals("none", parsed.notable)
        assertEquals(1, parsed.clues.size)
        assertTrue(parsed.wellFormed)
    }

    @Test fun ledgerKeepsWhatWasReadAndDropsWhatTheAssistantTyped() {
        val ledger = EvidenceLedger()
        ledger.noteTyped("408")
        assertNotNull(ledger.record(EvidenceLedger.Source.SCREEN, "com.xingin.xhs", "笔记标题 作者甲 215赞"))
        assertNull(ledger.record(EvidenceLedger.Source.SCREEN, "com.xingin.xhs", "搜索框里是 408"))
        assertEquals(1, ledger.size())
    }

    @Test fun fileTheAssistantWroteIsNotEvidenceWhenReadBack() {
        val ledger = EvidenceLedger()
        ledger.noteWrittenPath("notes/research.md")
        assertNull(ledger.record(EvidenceLedger.Source.FILE, "notes/research.md", "自己写的内容"))
        assertNotNull(ledger.record(EvidenceLedger.Source.FILE, "uploads/user.md", "用户给的内容"))
    }

    @Test fun inputBoxContentAfterTakeoverIsNotEvidence() {
        val ledger = EvidenceLedger()
        ledger.noteTakeover()
        assertNull(ledger.record(EvidenceLedger.Source.SCREEN, "app", "输入框里的字", fromInputField = true))
        ledger.noteTakeover(false)
        assertNotNull(ledger.record(EvidenceLedger.Source.SCREEN, "app", "输入框里的字", fromInputField = true))
    }

    @Test fun entriesAreRedactedAndTruncatedPerSource() {
        val ledger = EvidenceLedger()
        val entry = ledger.record(EvidenceLedger.Source.SCREEN, "app", "手机号 13800138000 邮箱 a@b.com")
        assertNotNull(entry)
        assertFalse(entry!!.text.contains("13800138000"))
        assertFalse(entry.text.contains("a@b.com"))
        val long = ledger.record(EvidenceLedger.Source.SCREEN, "app", "x".repeat(5_000))
        assertEquals(EvidenceLedger.limitFor(EvidenceLedger.Source.SCREEN), long!!.text.length)
    }

    @Test fun sameOriginalTextKeepsOnlyTheMostRecentEntry() {
        val ledger = EvidenceLedger()
        ledger.record(EvidenceLedger.Source.SCREEN, "app", "同样的原文")
        ledger.record(EvidenceLedger.Source.SCREEN, "app", "同样的原文")
        assertEquals(1, ledger.size())
    }

    @Test fun ledgerIsCappedOldestFirst() {
        val ledger = EvidenceLedger(maxEntries = 3)
        repeat(6) { index -> ledger.record(EvidenceLedger.Source.SCREEN, "app", "条目 " + index) }
        assertEquals(3, ledger.size())
        assertTrue(ledger.entries().none { it.text == "条目 0" })
    }

    @Test fun selectionTakesFactEntriesOriginEntriesAndRecentEntries() {
        val ledger = EvidenceLedger()
        ledger.record(EvidenceLedger.Source.SCREEN, "com.xingin.xhs", "笔记标题 作者甲")
        ledger.record(EvidenceLedger.Source.WEB, "example.com", "无关内容")
        ledger.record(EvidenceLedger.Source.SCREEN, "com.ss.android.ugc.aweme", "视频标题 作者乙")
        val selected = AnswerGrounding.select(ledger, "作者甲的笔记标题来自小红书 com.xingin.xhs")
        assertTrue(selected.any { it.origin == "com.xingin.xhs" })
        assertTrue(selected.isNotEmpty())
    }

    @Test fun verifierAndPredictiveCheckShareLedgerAndSelection() {
        val ledger = EvidenceLedger()
        ledger.record(EvidenceLedger.Source.SCREEN, "com.xingin.xhs", "笔记标题 作者甲 215赞")
        val answer = "笔记标题 作者甲"
        val verified = AnswerGrounding.verify(ledger, answer)
        val predicted = AnswerGrounding.predictiveCheck(ledger, answer)
        assertEquals(verified.entriesUsed.map { it.id }, predicted.entriesUsed.map { it.id })
        assertTrue(verified.grounded)
        assertTrue(predicted.grounded)
    }

    @Test fun claimWithNoEvidenceIsUngrounded() {
        val ledger = EvidenceLedger()
        ledger.record(EvidenceLedger.Source.SCREEN, "app", "屏幕上有搜索框")
        val check = AnswerGrounding.verify(ledger, "第一条笔记的作者是紫砂")
        assertFalse(check.grounded)
        assertTrue(check.unsupported.isNotEmpty())
    }
}