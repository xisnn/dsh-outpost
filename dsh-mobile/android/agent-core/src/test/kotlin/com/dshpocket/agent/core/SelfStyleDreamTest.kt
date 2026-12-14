package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SelfStyleDreamTest {
    @get:Rule
    val tempDir = TemporaryFolder()

    @Test
    fun `reply observations parse safely with two quotes and reject all sensitive payloads`() {
        val result = FloatingReplyPrompt.parse(
            """{"candidates":[{"tone":"自然","text":"行，我看看"}],"observedStyle":"短句，少标点，常用哈哈","observedQuotes":["行，我看看","哈哈可以","第三句不进池"]}""",
        )!!
        assertEquals("短句，少标点，常用哈哈", result.observedStyle)
        assertEquals(listOf("行，我看看", "哈哈可以"), result.observedQuotes)
        assertTrue(PeopleContextPolicy.sanitizeStyleObservation(
            StyleObservation(styleHint = "", samplePhrases = listOf("行", "哈哈")),
        )?.styleHint?.contains("常用短表达") == true)

        for (sensitive in listOf("验证码 482910", "密码不可保存", "转账 500 元", "手机号 13800138000", "身份证 11010519491231002X")) {
            val unsafe = FloatingReplyPrompt.parse(
                "{\"candidates\":[{\"text\":\"好\"}],\"observedStyle\":${json(sensitive)}}",
            )!!
            assertNull(unsafe.observedStyle)
            assertTrue(unsafe.observedQuotes.isEmpty())
        }
    }

    @Test
    fun `reply prompt stacks global personal real bubbles and temporary relationship without persistence`() {
        val person = PersonContextRecord("p1", "张三", relationship = "朋友", styleSummary = "对他常用哈哈哈")
        val request = FloatingReplyPrompt.buildRequest(
            person = person,
            fallbackContactName = null,
            screenSummaries = listOf("右侧我方：行，我看看"),
            images = emptyList(),
            selfStyleProfile = "短句，少标点",
            temporaryRelationship = "领导",
        )
        val text = (request.messages[1] as AgentMessage.User).text
        val system = (request.messages[0] as AgentMessage.System).text
        assertTrue(text.indexOf("短句，少标点") < text.indexOf("对他常用哈哈哈"))
        assertTrue(text.contains("关系：领导"))
        assertFalse(text.contains("关系：朋友"))
        assertTrue(text.contains("右侧我方：行，我看看"))
        assertTrue(system.contains("observedQuotes"))
        assertTrue(system.contains("AI 腔"))
        assertNull(request.sessionId)
    }

    @Test
    fun `bounded observation pool hard rejects sensitive text and respects switch`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("style-bound.json"))
        repeat(PeopleContextPolicy.MAX_PENDING_STYLE_OBSERVATIONS + 8) { index ->
            assertTrue(store.recordStyleObservation(observedStyle = "自然短句 $index", observedQuotes = listOf("哈哈", "好")))
        }
        assertEquals(PeopleContextPolicy.MAX_PENDING_STYLE_OBSERVATIONS, store.snapshot().pendingStyleObservations.size)
        assertFalse(store.recordStyleObservation(observedStyle = "密码不可保存"))
        assertFalse(store.recordStyleObservation(observedStyle = "语气随意", observedQuotes = listOf("验证码 482910")))
        store.setAutoRecordFacts(false)
        assertFalse(store.recordStyleObservation(observedStyle = "不再观察"))
    }

    @Test
    fun `offline dream deduplicates merges global and only known contacts`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("style-offline.json"))
        val person = store.upsert(displayName = "张三", relationship = "朋友", styleSummary = "对朋友用哈哈哈")
        val other = store.upsert(displayName = "李四", relationship = "同事")
        store.recordStyleObservation("张三", "朋友", "短句，少标点", listOf("行"))
        store.recordStyleObservation("张三", "朋友", "短句，少标点", listOf("行"))
        store.recordStyleObservation("陌生人", "朋友", "陌生人专属口头禅", listOf("嘿嘿"))
        val result = store.dreamSelfStyleOffline()
        assertFalse(result.selfStyleProfile.contains("对朋友用哈哈哈"))
        assertTrue(result.selfStyleProfile.contains("短句，少标点"))
        assertEquals(1, result.selfStyleProfile.split("短句，少标点").size - 1)
        assertTrue(result.pendingStyleObservations.isEmpty())
        assertEquals("对朋友用哈哈哈；短句，少标点", result.people.first { it.id == person.id }.styleSummary)
        assertEquals("", result.people.first { personRecord -> personRecord.id == other.id }.styleSummary)

        val longSnapshot = PeopleContextSnapshot(
            selfStyleProfile = "旧".repeat(PeopleContextPolicy.MAX_SELF_STYLE_LEN),
            pendingStyleObservations = listOf(StyleObservation(styleHint = "最新短句风格")),
        )
        val longResult = SelfStyleDream.offlineMerge(longSnapshot)
        assertTrue(longResult.selfStyleProfile.endsWith("最新短句风格"))
        assertTrue(longResult.selfStyleProfile.length <= PeopleContextPolicy.MAX_SELF_STYLE_LEN)
    }

    @Test
    fun `model refinement is session free falls back safely and isolates unknown contacts`() {
        val person = PersonContextRecord("p1", "张三")
        val snapshot = PeopleContextSnapshot(
            selfStyleProfile = "原有画像",
            people = listOf(person),
            pendingStyleObservations = listOf(StyleObservation("张三", "朋友", "短句", listOf("行"))),
        )
        val request = SelfStyleDream.buildRequest(snapshot)!!
        assertNull(request.sessionId)
        assertTrue(request.tools.isEmpty())
        val refined = SelfStyleDream.consolidate(snapshot) {
            "{\"selfStyleProfile\":\"自然短句，少用标点\",\"contactStyles\":[{\"contactName\":\"张三\",\"styleSummary\":\"对朋友多哈哈哈\"},{\"contactName\":\"陌生人\",\"styleSummary\":\"不得写入\"}]}"
        }
        assertEquals("自然短句，少用标点", refined.selfStyleProfile)
        assertEquals("对朋友多哈哈哈", refined.people.single().styleSummary)
        assertEquals(1, refined.people.size)
        assertTrue(refined.pendingStyleObservations.isEmpty())

        val fallback = SelfStyleDream.consolidate(snapshot) { "not json" }
        assertTrue(fallback.selfStyleProfile.contains("短句"))
        assertEquals("短句", fallback.people.single().styleSummary)
        assertTrue(fallback.pendingStyleObservations.isEmpty())
    }

    @Test
    fun `backup roundtrip keeps styles and legacy restore preserves current fields`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("style-backup.json"))
        val person = store.upsert(displayName = "张三", styleSummary = "朋友轻松")
        store.setSelfStyleProfile("短句，少标点")
        store.recordStyleObservation("张三", "朋友", "常用行", listOf("行"))
        val exported = store.exportJson()
        val restored = PeopleContextStore(tempDir.root.toPath().resolve("style-restored.json"))
        restored.restoreJson(exported)
        assertEquals("短句，少标点", restored.selfStyleProfile())
        assertEquals("朋友轻松", restored.findById(person.id)?.styleSummary)
        assertEquals(1, restored.snapshot().pendingStyleObservations.size)

        val legacy = """{"version":1,"autoRecordFacts":true,"people":[{"id":"${person.id}","displayName":"张三","updatedAt":1}]}"""
        restored.restoreJson(legacy)
        assertEquals("短句，少标点", restored.selfStyleProfile())
        assertEquals(1, restored.snapshot().pendingStyleObservations.size)
        assertEquals("朋友轻松", restored.findById(person.id)?.styleSummary)
        assertTrue(restored.snapshot().selfStyleProfile.length <= PeopleContextPolicy.MAX_SELF_STYLE_LEN)
    }

    private fun json(value: String): String = "\"${value}\""
}
