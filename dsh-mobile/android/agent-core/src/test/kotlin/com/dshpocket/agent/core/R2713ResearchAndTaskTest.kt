package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

/** R27.13: research orchestration, task card and the run record. */
class R2713ResearchAndTaskTest {

    @Test fun researchRunsInTheFixedPhaseOrder() {
        assertEquals(
            listOf(
                ResearchCollector.Phase.INTENT,
                ResearchCollector.Phase.LAUNCH,
                ResearchCollector.Phase.SEARCH,
                ResearchCollector.Phase.BROWSE,
                ResearchCollector.Phase.DETAIL,
                ResearchCollector.Phase.EVIDENCE,
                ResearchCollector.Phase.DELIVERY,
            ),
            ResearchCollector.ORDER,
        )
        val plan = ResearchCollector.plan("com.xingin.xhs", "408")
        assertEquals(ResearchCollector.Phase.LAUNCH, plan.next(ResearchCollector.Phase.INTENT))
        assertNull(plan.next(ResearchCollector.Phase.DELIVERY))
    }

    @Test fun researchIntentIsRecognised() {
        assertTrue(ResearchCollector.isResearchIntent("帮我搜一下小红书上的 408 资料"))
        assertTrue(ResearchCollector.isResearchIntent("research this topic"))
        assertFalse(ResearchCollector.isResearchIntent("今天天气怎么样"))
    }

    @Test fun readOnlyBoundaryNamesEveryRefusedAction() {
        val boundary = ResearchCollector.readOnlyBoundary()
        for (word in listOf("点赞", "评论", "关注", "转发", "分享", "私信", "下载", "踩", "AI 解析", "继续追问")) {
            assertTrue(word, boundary.contains(word))
        }
    }

    @Test fun researchUsesTheRequestingSessionAndKeepsItsIdentityOnRetry() {
        val owner = requireNotNull(ResearchCollector.conversationSession("original-chat"))
        val item = ResearchCollector.Item("标题一", "作者甲", "com.xingin.xhs", 1)
        val message = ResearchCollector.conversationMessage(owner, "run", "408", listOf(item), item.source)
        val retry = ResearchCollector.conversationMessage(owner, "run", "408", listOf(item.copy(evidenceId = 2)), item.source)
        val newRequest = ResearchCollector.conversationMessage(owner, "new-run", "408", listOf(item), item.source)
        assertEquals("original-chat", message.sessionId)
        assertEquals(message.anchor, retry.anchor)
        assertNotEquals(message.anchor, newRequest.anchor)
        assertNull(ResearchCollector.conversationSession("system-quick-inbox"))
        assertNull(ResearchCollector.conversationSession(null))
        assertTrue(message.excludeFromMemory)
        assertTrue(message.text.contains("标题一"))
        assertTrue(message.text.contains("作者甲"))
    }

    @Test fun floatingCollectionUsesTheQuickInboxAcrossRetriesAndSessionSwitches() {
        val card = FloatingQuickCard(FloatingQuickCardKind.SUMMARY, "总结", listOf("内容"), emptyList())
        val first = ResearchCollector.floatingMessage(card, "来源", "button-press")
        val retry = ResearchCollector.floatingMessage(card.copy(title = "重试"), "来源", "button-press")
        val second = ResearchCollector.floatingMessage(card, "来源", "second-press")
        assertEquals("system-quick-inbox", first.sessionId)
        assertEquals(first.sessionId, retry.sessionId)
        assertEquals(first.anchor, retry.anchor)
        assertNotEquals(first.anchor, second.anchor)
        assertTrue(first.excludeFromMemory)
        assertTrue(first.text.contains("内容"))
    }

    @Test fun detailReadingTakesTitleAndAuthorFromTheDetailPage() {
        val (title, author) = ResearchCollector.detailReading(listOf("作者：紫砂", "看到这种简历都是直接进垃圾桶的", "215赞"))
        assertEquals("紫砂", author)
        assertEquals("看到这种简历都是直接进垃圾桶的", title)
    }

    @Test fun foregroundStateHasSixValuesAndMapsTheWaitingStates() {
        assertEquals(6, TaskCard.Foreground.entries.size)
        assertEquals(TaskCard.Foreground.NEEDS_YOU, TaskCard.foregroundOf(TaskCard.Underlying.WAITING_TAKEOVER))
        assertEquals(TaskCard.Foreground.NEEDS_YOU, TaskCard.foregroundOf(TaskCard.Underlying.WAITING_INPUT))
        assertEquals(TaskCard.Foreground.NEEDS_YOU, TaskCard.foregroundOf(TaskCard.Underlying.WAITING_CONFIRM))
        assertEquals(TaskCard.Foreground.RUNNING, TaskCard.foregroundOf(TaskCard.Underlying.RUNNING))
        assertEquals(TaskCard.Foreground.QUEUED, TaskCard.foregroundOf(TaskCard.Underlying.QUEUED))
        assertEquals("在办", TaskCard.FOREGROUND_LABELS[TaskCard.Foreground.RUNNING])
    }

    @Test fun taskCardIsNotDrawnInTheConversationUnlessTheUserIsNeeded() {
        assertFalse(TaskCard.drawsInConversation(TaskCard.Underlying.RUNNING))
        assertFalse(TaskCard.drawsInConversation(TaskCard.Underlying.DONE))
        assertTrue(TaskCard.drawsInConversation(TaskCard.Underlying.WAITING_CONFIRM))
    }

    @Test fun stopControlShowsOnlyWhileBusyWithAnEmptyInputBox() {
        assertTrue(TaskCard.stopVisible(busy = true, composerEmpty = true))
        assertFalse(TaskCard.stopVisible(busy = true, composerEmpty = false))
        assertFalse(TaskCard.stopVisible(busy = false, composerEmpty = true))
    }

    @Test fun boardListsCriteriaAndConfirmsThemOneByOne() {
        val board = TaskCard.Board("收集 408 资料", TaskCard.criteriaFrom("搜小红书 408；读前三条标题与作者；写进收集箱"), startedAt = 0L)
        assertEquals(3, board.criteria().size)
        board.confirm(1, "evidence #1")
        assertEquals(1, board.confirmedCount())
        assertFalse(board.allConfirmed())
        board.confirm(2)
        board.confirm(3)
        assertTrue(board.allConfirmed())
        assertEquals("done", board.rows().first().state)
    }

    @Test fun boardCarriesPhaseStepAndTimer() {
        val board = TaskCard.Board("任务", listOf("一条"), startedAt = 0L)
        board.enterPhase(2)
        board.advanceStep()
        assertEquals(2, board.phase())
        assertEquals(1, board.step())
        assertEquals(5L, board.elapsedSeconds(5_400L))
        assertTrue(board.header(5_400L).contains("第 1 步"))
        assertTrue(board.header(5_400L).contains("5s"))
    }

    @Test fun afterAStopTheBoardAccountsForWhatWasAlreadyDone() {
        val board = TaskCard.Board("任务", listOf("读标题", "读作者", "写收集箱"), startedAt = 0L)
        board.advanceStep()
        board.confirm(1)
        val summary = board.stopSummary()
        assertTrue(summary.contains("已停止"))
        assertTrue(summary.contains("读标题"))
        assertTrue(summary.contains("读作者"))
        assertTrue(summary.contains("第 1 步"))
    }

    @Test fun timelineRecordsSpeechToolDurationGuardVerdictAndConfirmation() {
        val trail = RunAuditTrail.Trail()
        trail.add(
            step = 1,
            tag = RunAuditTrail.Tag.TOOL,
            at = 1_000L,
            said = "先搜索 408",
            tool = "phone_tap",
            durationMs = 350L,
            guard = "none",
            verdict = "ok",
            confirmation = "none",
            screenshotId = "shot1",
        )
        val entry = trail.entries().single()
        assertEquals("phone_tap", entry.tool)
        assertEquals(350L, entry.durationMs)
        assertEquals("shot1", entry.screenshotId)
        val line = entry.toJsonLine()
        assertTrue(line.contains("\"tool\":\"phone_tap\""))
        assertTrue(line.contains("\"durationMs\":350"))
        assertTrue(line.contains("\"screenshotId\":\"shot1\""))
    }

    @Test fun approvalDecisionsAreRecordedOneByOne() {
        val trail = RunAuditTrail.Trail()
        trail.approval(1, "phone_tap", "APPROVED")
        trail.approval(2, "phone_share", "REJECTED")
        assertEquals(2, trail.entries().count { it.tag == RunAuditTrail.Tag.APPROVAL })
    }

    @Test fun secretsAndPasswordsAreStoredAsAsterisks() {
        val trail = RunAuditTrail.Trail()
        trail.add(1, RunAuditTrail.Tag.SPEECH, said = "password: hunter2 手机号 13800138000")
        val said = trail.entries().single().said.orEmpty()
        assertFalse(said.contains("hunter2"))
        assertFalse(said.contains("13800138000"))
        assertTrue(said.contains(RunAuditTrail.MASK))
    }

    @Test fun replayOffersHalfNormalAndDoubleSpeedAndIsSeekable() {
        val trail = RunAuditTrail.Trail()
        trail.add(1, RunAuditTrail.Tag.TOOL, screenshotId = "shot1")
        trail.add(2, RunAuditTrail.Tag.TOOL, screenshotId = "shot2")
        val replay = RunAuditTrail.replay(trail.screenshots())
        assertEquals(listOf("shot1", "shot2"), replay.screenshotIds)
        assertEquals(listOf(0.5, 1.0, 2.0), replay.speeds)
        assertTrue(replay.seekable)
        assertFalse(RunAuditTrail.replay(emptyList()).seekable)
    }

    @Test fun exportContainsRunRecordAndLogs() {
        val manifest = RunAuditTrail.exportManifest()
        assertTrue(manifest.files.contains("run.jsonl"))
        assertTrue(manifest.files.contains("logs/"))
        val trail = RunAuditTrail.Trail()
        trail.add(1, RunAuditTrail.Tag.TOOL, tool = "phone_screen")
        assertEquals(1, trail.toJsonl().lines().size)
    }
}