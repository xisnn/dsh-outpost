package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class SemanticDreamTest {
    @Test fun buildRequestIncludesDateCardsAndFiltersPrivateOrExcludedTurns() {
        val cards = listOf(
            SemanticDream.Card("习惯与偏好", "- 饮品：喜欢喝乌龙茶", "无糖"),
            SemanticDream.Card("SOUL.md", "不应进入做梦输入"),
            SemanticDream.Card("敏感卡", "- 密码：secret123"),
        )
        val turns = listOf(
            SemanticDream.Turn("user", "家里没有智能家居，以后搜资料优先用小爱。", 100L),
            SemanticDream.Turn("user", "我的密码是 Abc12345!", 101L),
            SemanticDream.Turn("user", "这条标记为排除记忆。", 102L, excludeFromMemory = true),
            SemanticDream.Turn("assistant", "记下了，以后搜资料优先用小爱。", 103L),
            SemanticDream.Turn("user", "请修改 SOUL.md 的口吻。", 104L),
        )
        val request = SemanticDream.buildRequest("2026-12-07", cards, turns)
        assertNotNull(request)
        assertTrue(request!!.tools.isEmpty())
        assertNull(request.sessionId)
        val userText = (request.messages.last() as AgentMessage.User).text
        assertTrue(userText.contains("todayIsoDate: 2026-12-07"))
        assertTrue(userText.contains("习惯与偏好"))
        assertTrue(userText.contains("家里没有智能家居，以后搜资料优先用小爱"))
        assertFalse(userText.contains("SOUL.md"))
        assertFalse(userText.contains("Abc12345"))
        assertFalse(userText.contains("排除记忆"))
    }

    @Test fun buildRequestReturnsNullWhenNoSafeUserTurnsExist() {
        val turns = listOf(
            SemanticDream.Turn("assistant", "你好", 10L),
            SemanticDream.Turn("user", "验证码是 884210", 20L),
            SemanticDream.Turn("user", "隐私对话", 30L, excludeFromMemory = true),
        )
        assertNull(SemanticDream.buildRequest("2026-12-07", emptyList(), turns))
    }

    @Test fun parsePlanToleratesCodeFenceAndRejectsSoulOrSensitiveActions() {
        val raw = """
            ```json
            {
              "actions": [
                {
                  "op": "upsert",
                  "topic": "工具与分工",
                  "key": "资料检索偏好",
                  "value": "家里无智能家居，搜资料优先使用小爱",
                  "pin": "搜资料优先用小爱"
                },
                {
                  "op": "upsert",
                  "topic": "SOUL.md",
                  "key": "口吻",
                  "value": "强行改成高冷"
                },
                {
                  "op": "upsert",
                  "topic": "账号",
                  "key": "登录密码",
                  "value": "P@ssw0rd123"
                },
                {
                  "op": "temporal_update",
                  "topic": "项目与决定",
                  "key": "发布计划",
                  "value": "R27.9 已于 2026-12-05 完成"
                },
                {
                  "op": "conflict_resolve",
                  "topic": "习惯与偏好",
                  "key": "饮品",
                  "value": "现改喝美式咖啡"
                },
                {
                  "op": "remove",
                  "topic": "临时提醒",
                  "key": "今晚买菜"
                }
              ]
            }
            ```
        """.trimIndent()

        val plan = SemanticDream.parsePlan(raw)
        assertNotNull(plan)
        assertEquals(4, plan!!.actions.size)
        assertEquals(listOf(
            SemanticDream.Op.UPSERT,
            SemanticDream.Op.TEMPORAL_UPDATE,
            SemanticDream.Op.CONFLICT_RESOLVE,
            SemanticDream.Op.REMOVE,
        ), plan.actions.map { it.op })
        assertTrue(plan.actions.none { SoulPersonaPolicy.reserved(it.topic) || SoulPersonaPolicy.reserved(it.value) })
        assertTrue(plan.actions.none { it.key.contains("密码") })
    }

    @Test fun parsePlanReturnsNullForNonJsonOrMissingActionsToTriggerFallback() {
        assertNull(SemanticDream.parsePlan("好的，我已经帮你整理好了。"))
        assertNull(SemanticDream.parsePlan("{\"summary\":\"no actions array\"}"))
        assertNull(SemanticDream.parsePlan(""))
        val empty = SemanticDream.parsePlan("{\"actions\":[]}")
        assertNotNull(empty)
        assertTrue(empty!!.actions.isEmpty())
    }

    @Test fun applyPlanHandlesAllFourOperationsAndProtectsWithheldCards() {
        val existing = listOf(
            SemanticDream.Card("习惯与偏好", "- 饮品：喜欢喝乌龙茶\n- 作息：23点睡", "无糖"),
            SemanticDream.Card("项目与决定", "- 发布计划：下周发布 R27.9"),
            SemanticDream.Card("临时提醒", "- 今晚买菜：记得买番茄"),
            SemanticDream.Card("受保护卡", "- 条目：原样保留"),
        )
        val plan = SemanticDream.Plan(
            listOf(
                SemanticDream.Action(SemanticDream.Op.UPSERT, "工具与分工", "资料检索偏好", "家里无智能家居，搜资料优先使用小爱", pin = "搜资料优先用小爱"),
                SemanticDream.Action(SemanticDream.Op.CONFLICT_RESOLVE, "习惯与偏好", "饮品", "现改喝冰美式"),
                SemanticDream.Action(SemanticDream.Op.TEMPORAL_UPDATE, "项目与决定", "发布计划", "R27.9 已于 2026-12-05 完成"),
                SemanticDream.Action(SemanticDream.Op.REMOVE, "临时提醒", "今晚买菜"),
                SemanticDream.Action(SemanticDream.Op.UPSERT, "受保护卡", "条目", "试图篡改"),
            ),
        )

        val result = SemanticDream.applyPlan(existing, plan, protectedTitles = setOf("受保护卡"))
        assertEquals(4, result.appliedCount)
        assertEquals(1, result.skippedCount)
        assertTrue("临时提醒" in result.removedTitles)
        val byTitle = result.cards.associateBy { it.title }
        assertNull(byTitle["临时提醒"])
        assertEquals("- 资料检索偏好：家里无智能家居，搜资料优先使用小爱", byTitle.getValue("工具与分工").body)
        assertEquals("搜资料优先用小爱", byTitle.getValue("工具与分工").pin)
        assertTrue(byTitle.getValue("习惯与偏好").body.contains("- 饮品：现改喝冰美式"))
        assertFalse(byTitle.getValue("习惯与偏好").body.contains("乌龙茶"))
        assertTrue(byTitle.getValue("习惯与偏好").body.contains("- 作息：23点睡"))
        assertEquals("- 发布计划：R27.9 已于 2026-12-05 完成", byTitle.getValue("项目与决定").body)
        assertEquals("- 条目：原样保留", byTitle.getValue("受保护卡").body)
    }

    @Test fun applyPlanIsIdempotentOnRepeatedIdenticalFact() {
        val existing = listOf(SemanticDream.Card("工具与分工", "- 资料检索偏好：搜资料优先用小爱", "小爱优先"))
        val plan = SemanticDream.Plan(
            listOf(SemanticDream.Action(SemanticDream.Op.UPSERT, "工具与分工", "资料检索偏好", "搜资料优先用小爱", pin = "小爱优先")),
        )
        val result = SemanticDream.applyPlan(existing, plan)
        assertEquals(0, result.appliedCount)
        assertEquals(1, result.skippedCount)
        assertTrue(result.changes.isEmpty())
    }
}
