package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatingQuickCardEngineTest {
    @Test fun `summary parses bounded structured points and fenced json`() {
        val result = FloatingQuickCardEngine.parse(FloatingQuickCardKind.SUMMARY,
            "```json\n{\"title\":\"项目同步\",\"points\":[\"完成设计\",\"周三评审\",\"验证码 123456\",\"完成设计\"]}\n```")!!
        assertEquals("项目同步", result.title)
        assertEquals(listOf("完成设计", "周三评审"), result.points)
    }
    @Test fun `todo parses due and safe reminder while plain text falls back`() {
        val result = FloatingQuickCardEngine.parse(FloatingQuickCardKind.TODO,
            "{\"todos\":[{\"title\":\"回复评审\",\"dueText\":\"明天下午\",\"remindAfterSeconds\":3600},{}]}")!!
        assertEquals(QuickCardTodo("回复评审", "明天下午", 3600), result.todos.single())
        assertEquals(listOf("整理材料", "发出邀请"), FloatingQuickCardEngine.parse(
            FloatingQuickCardKind.TODO, "1. 整理材料\n2. 发出邀请")!!.todos.map { it.title })
        assertNull(FloatingQuickCardEngine.parse(FloatingQuickCardKind.SUMMARY, ""))
    }
    @Test fun `requests are single turn and carry only current capture batch`() {
        val request = FloatingQuickCardEngine.buildRequest(FloatingQuickCardKind.SUMMARY,
            listOf(CollectedScreen("app", "聊天", "本轮摘要", java.io.File("unused"))))
        assertNull(request.sessionId)
        assertTrue(request.tools.isEmpty())
        assertEquals(2, request.messages.size)
        assertTrue(request.messages.last().let { it is AgentMessage.User && it.text.contains("本轮摘要") })
    }
}
