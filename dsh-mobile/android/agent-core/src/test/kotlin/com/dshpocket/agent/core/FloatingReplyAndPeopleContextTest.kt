package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.charset.StandardCharsets
import java.nio.file.Files

class FloatingReplyAndPeopleContextTest {
    @get:Rule
    val tempDir = TemporaryFolder()

    @Test
    fun `extracts chat contact name from top bar while filtering status bar and chrome noise`() {
        val nodes = listOf(
            ChatHeaderContactExtractor.HeaderNode(text = "09:41", left = 24, top = 12, right = 120, bottom = 52),
            ChatHeaderContactExtractor.HeaderNode(text = "5G", left = 840, top = 12, right = 900, bottom = 52),
            ChatHeaderContactExtractor.HeaderNode(text = "86%", left = 920, top = 12, right = 1000, bottom = 52),
            ChatHeaderContactExtractor.HeaderNode(text = "返回", clickable = true, resourceId = "btn_back", left = 16, top = 90, right = 110, bottom = 180),
            ChatHeaderContactExtractor.HeaderNode(text = "(3)", left = 115, top = 105, right = 170, bottom = 165),
            ChatHeaderContactExtractor.HeaderNode(
                text = "张哥 (3)",
                className = "android.widget.TextView",
                resourceId = "chat_title",
                left = 220,
                top = 96,
                right = 560,
                bottom = 172,
            ),
            ChatHeaderContactExtractor.HeaderNode(text = "对方正在输入...", left = 220, top = 174, right = 480, bottom = 210),
            ChatHeaderContactExtractor.HeaderNode(text = "聊天信息", clickable = true, resourceId = "btn_more", left = 960, top = 90, right = 1056, bottom = 180),
            ChatHeaderContactExtractor.HeaderNode(text = "今晚一起加班吗？", left = 120, top = 620, right = 780, bottom = 700),
        )

        val extracted = ChatHeaderContactExtractor.extract(nodes, screenWidth = 1080, screenHeight = 2400, appLabel = "微信")
        assertEquals("张哥", extracted)
    }

    @Test
    fun `returns null when top bar only contains app name or generic status labels`() {
        val nodes = listOf(
            ChatHeaderContactExtractor.HeaderNode(text = "微信", left = 400, top = 100, right = 680, bottom = 170),
            ChatHeaderContactExtractor.HeaderNode(text = "14:20", left = 20, top = 10, right = 120, bottom = 50),
            ChatHeaderContactExtractor.HeaderNode(text = "搜索", left = 860, top = 100, right = 950, bottom = 170),
            ChatHeaderContactExtractor.HeaderNode(text = "99+", left = 720, top = 100, right = 790, bottom = 170),
        )
        assertNull(ChatHeaderContactExtractor.extract(nodes, 1080, 2400, appLabel = "微信"))
    }

    @Test
    fun `verified title wins over a short message near the top of the viewport`() {
        val title = headerNode("小红", "com.test:id/chatTitle")
        val nearbyMessage = headerNode("我到了", "com.test:id/title").copy(heading = true, top = 85)
        assertEquals("小红", ChatHeaderContactExtractor.extract(listOf(nearbyMessage, title), 1080, 2400))
    }

    @Test
    fun `body text and heading styled quotes do not select a contact without a title`() {
        val list = ChatHeaderContactExtractor.region(ChatHeaderContactExtractor.Region.UNKNOWN, "", "RecyclerView", true, true)
        val quote = ChatHeaderContactExtractor.region(ChatHeaderContactExtractor.Region.UNKNOWN, "reply_preview", "FrameLayout", false, false)
        val nodes = listOf(
            headerNode("我到了"),
            headerNode("引用昵称", "chat_title").copy(region = quote, heading = true),
            headerNode("列表昵称", "conversation_title").copy(region = list, heading = true),
        )
        assertNull(ChatHeaderContactExtractor.extract(nodes, 1080, 2400))
    }

    @Test
    fun `conflicting verified titles leave contact selection to the user`() {
        val nodes = listOf(headerNode("小红", "chat_title"), headerNode("小陈", "conversation_title"))
        assertNull(ChatHeaderContactExtractor.extract(nodes, 1080, 2400))
    }

    @Test
    fun `a single title in an identified toolbar works without a title resource ID`() {
        val toolbar = ChatHeaderContactExtractor.region(
            ChatHeaderContactExtractor.Region.UNKNOWN, "", "androidx.appcompat.widget.Toolbar", false, false,
        )
        val nodes = listOf(headerNode("小红").copy(region = toolbar), headerNode("明天见"))
        assertEquals("小红", ChatHeaderContactExtractor.extract(nodes, 1080, 2400))
    }

    @Test
    fun `manual contact selection contributes style without the contact identity or facts`() {
        val selected = PersonContextRecord(
            id = "selected", displayName = "小蓝", aliases = listOf("蓝同学"), relationship = "同事",
            toneNote = "用短句回复", styleSummary = "先说结论", recentFacts = listOf("周末一起去看展"),
        )
        val request = FloatingReplyPrompt.buildRequest(selected, null, emptyList(), emptyList(), styleOnly = true)
        val prompt = (request.messages.last() as AgentMessage.User).text
        for (style in listOf("同事", "用短句回复", "先说结论")) assertTrue(style in prompt)
        for (personalData in listOf("小蓝", "蓝同学", "周末一起去看展")) assertFalse(personalData in prompt)
    }

    private fun headerNode(text: String, resourceId: String = "") = ChatHeaderContactExtractor.HeaderNode(
        text = text, resourceId = resourceId, className = "android.widget.TextView",
        left = 240, top = 96, right = 800, bottom = 164,
    )

    @Test
    fun `parses structured 3-option JSON replies and strips markdown code fences`() {
        val raw = """
            ```json
            {
              "candidates": [
                {"tone": "温和", "text": "好的张哥，我把手头这部分收尾就看。"},
                {"tone": "干脆", "text": "收到，10分钟后发你确认版。"},
                {"tone": "轻松", "text": "没问题呀，马上安排上～"}
              ],
              "factSummary": "约好了今晚发新版方案给张哥确认"
            }
            ```
        """.trimIndent()
        val parsed = FloatingReplyPrompt.parse(raw)
        assertNotNull(parsed)
        assertEquals(3, parsed!!.candidates.size)
        assertEquals("温和", parsed.candidates[0].tone)
        assertEquals("收到，10分钟后发你确认版。", parsed.candidates[1].text)
        assertEquals("轻松", parsed.candidates[2].tone)
        assertEquals("约好了今晚发新版方案给张哥确认", parsed.factSummary)
    }

    @Test
    fun `falls back cleanly to numbered lines when model omits JSON wrapper`() {
        val raw = """
            1. 【温和】妈妈别担心，我今晚按时吃饭。
            2. 干脆：收到，周末就回家看你。
            3. 轻松：哈哈知道啦，已经煮好面了！
        """.trimIndent()
        val parsed = FloatingReplyPrompt.parse(raw)
        assertNotNull(parsed)
        assertEquals(3, parsed!!.candidates.size)
        assertEquals("温和", parsed.candidates[0].tone)
        assertEquals("妈妈别担心，我今晚按时吃饭。", parsed.candidates[0].text)
        assertEquals("干脆", parsed.candidates[1].tone)
        assertEquals("轻松", parsed.candidates[2].tone)
        assertNull(parsed.factSummary)
    }

    @Test
    fun `drops sensitive factSummary right at reply parse time`() {
        val raw = """
            {
              "candidates": [
                {"tone": "温和", "text": "好的我马上核对一下。"},
                {"tone": "干脆", "text": "收到，我确认下。"},
                {"tone": "轻松", "text": "好嘞，我这就看。"}
              ],
              "factSummary": "对方发来验证码 482910 并要求转账 500 元"
            }
        """.trimIndent()
        val parsed = FloatingReplyPrompt.parse(raw)
        assertNotNull(parsed)
        assertEquals(3, parsed!!.candidates.size)
        assertNull(parsed.factSummary)
    }

    @Test
    fun `lightweight request carries zero tools, null sessionId, and strictly isolated single-person context`() {
        val mom = PersonContextRecord(
            id = "p-mom",
            displayName = "妈妈",
            relationship = "家人",
            toneNote = "报喜不报忧，语气温柔",
            recentFacts = listOf("周日中午约好回家吃饺子"),
        )
        val req = FloatingReplyPrompt.buildRequest(
            person = mom,
            fallbackContactName = null,
            screenSummaries = listOf("妈妈：今晚记得多穿点衣服"),
            images = listOf(ModelImagePart("image/jpeg", "AAAA")),
            regenerateSeed = 1,
        )
        assertTrue(req.tools.isEmpty())
        assertNull(req.sessionId)
        val userMsg = req.messages.filterIsInstance<AgentMessage.User>().single()
        assertTrue(userMsg.text.contains("妈妈"))
        assertTrue(userMsg.text.contains("家人"))
        assertTrue(userMsg.text.contains("周日中午约好回家吃饺子"))
        assertTrue(userMsg.text.contains("换一批"))
        assertEquals(1, userMsg.images.size)
    }

    @Test
    fun `people context store enforces strict per-person isolation between contacts`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("people.json"))
        val mom = store.upsert(
            displayName = "妈妈",
            relationship = "家人",
            toneNote = "温柔耐心，多报平安",
            recentFacts = listOf("周日回家吃排骨汤"),
            now = 1000L,
        )
        val boss = store.upsert(
            displayName = "张哥",
            relationship = "同事",
            toneNote = "简短干脆，先说结论",
            aliases = listOf("张经理"),
            recentFacts = listOf("周五下午评审发布方案"),
            now = 2000L,
        )

        val momCard = store.isolatedPromptCardFor(personId = mom.id)
        assertTrue(momCard.contains("妈妈"))
        assertTrue(momCard.contains("周日回家吃排骨汤"))
        assertFalse(momCard.contains("张哥"))
        assertFalse(momCard.contains("发布方案"))

        val bossCard = store.isolatedPromptCardFor(contactName = "张经理")
        assertTrue(bossCard.contains("张哥"))
        assertTrue(bossCard.contains("周五下午评审发布方案"))
        assertFalse(bossCard.contains("妈妈"))
        assertFalse(bossCard.contains("排骨汤"))
        assertEquals(boss.id, store.findByName("张哥 (3)")?.id)
    }

    @Test
    fun `rejects sensitive facts and caps recentFacts at 6 with deduplication`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("people-facts.json"))
        val person = store.upsert(displayName = "小周", relationship = "朋友", now = 100L)

        // Sensitive facts must NEVER be persisted.
        val sensitiveSamples = listOf(
            "验证码是 839201 别告诉别人",
            "支付密码改成 123456 了",
            "银行卡号 6222021234567890123",
            "刚才转账 350 元给房东",
            "买咖啡花了 ¥28.5",
            "手机号 13812345678 换了",
            "sk-abcdef1234567890 secret token",
        )
        for (sample in sensitiveSamples) {
            assertFalse("Sensitive fact must be rejected: $sample", store.recordFact(personId = person.id, rawFact = sample))
        }
        assertTrue(store.findById(person.id)!!.recentFacts.isEmpty())

        // Normal facts are stored, deduplicated, and capped at 6 newest.
        for (i in 1..8) {
            assertTrue(store.recordFact(personId = person.id, rawFact = "约定第 $i 次周末去爬香山", now = 1000L + i))
        }
        // Duplicate of item 8 should not increase count or create duplicate entry.
        assertTrue(store.recordFact(personId = person.id, rawFact = "约定第 8 次周末去爬香山。", now = 2000L))

        val facts = store.findById(person.id)!!.recentFacts
        assertEquals(PeopleContextPolicy.MAX_RECENT_FACTS, facts.size)
        assertFalse(facts.any { it.contains("第 1 次") || it.contains("第 2 次") })
        assertEquals("约定第 8 次周末去爬香山。", facts.last())
    }

    @Test
    fun `honors autoRecordFacts toggle and supports deleteFact, clearFacts, and deletePerson`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("people-toggle.json"))
        val person = store.upsert(displayName = "林姐", relationship = "客户", now = 100L)

        store.setAutoRecordFacts(false)
        assertFalse(store.recordFact(personId = person.id, rawFact = "下周三上午开需求对齐会"))
        assertTrue(store.findById(person.id)!!.recentFacts.isEmpty())

        store.setAutoRecordFacts(true)
        assertTrue(store.recordFact(personId = person.id, rawFact = "下周三上午开需求对齐会"))
        assertTrue(store.recordFact(personId = person.id, rawFact = "偏好简洁要点式汇报"))
        assertEquals(2, store.findById(person.id)!!.recentFacts.size)

        store.deleteFact(person.id, 0)
        assertEquals(listOf("偏好简洁要点式汇报"), store.findById(person.id)!!.recentFacts)

        store.clearFacts(person.id)
        assertTrue(store.findById(person.id)!!.recentFacts.isEmpty())

        assertTrue(store.deletePerson(person.id))
        assertNull(store.findById(person.id))
    }

    @Test
    fun `exportJson and restoreJson round-trip cleanly and quarantine corrupt storage`() {
        val file = tempDir.root.toPath().resolve("people-backup.json")
        val store = PeopleContextStore(file)
        store.upsert(displayName = "阿明", relationship = "朋友", toneNote = "轻松幽默", recentFacts = listOf("喜欢手冲咖啡"))
        store.setAutoRecordFacts(false)
        val exported = store.exportJson()

        val restoredFile = tempDir.root.toPath().resolve("people-restored.json")
        val restored = PeopleContextStore(restoredFile)
        restored.restoreJson(exported)
        assertFalse(restored.autoRecordFacts())
        assertEquals("阿明", restored.findByName("阿明")?.displayName)
        assertEquals(listOf("喜欢手冲咖啡"), restored.findByName("阿明")?.recentFacts)

        // Corrupt file is quarantined instead of crashing.
        Files.writeString(restoredFile, "{corrupt json", StandardCharsets.UTF_8)
        assertTrue(restored.list().isEmpty())
    }

    @Test
    fun `window safety policy blocks own app, locked screen, payment apps, blocked apps, and sensitive windows`() {
        assertFalse(SafeChatInputPolicy.ALLOW_AUTO_SEND)
        assertEquals(
            SafeChatInputPolicy.FillSafetyBlock.OWN_APP,
            SafeChatInputPolicy.evaluateWindow("com.dshpocket", "com.dshpocket", true, false, false, false),
        )
        assertEquals(
            SafeChatInputPolicy.FillSafetyBlock.SCREEN_LOCKED,
            SafeChatInputPolicy.evaluateWindow("com.tencent.mm", "com.dshpocket", true, false, true, false),
        )
        assertEquals(
            SafeChatInputPolicy.FillSafetyBlock.PAYMENT_OR_SENSITIVE_APP,
            SafeChatInputPolicy.evaluateWindow("com.eg.android.AlipayGphone", "com.dshpocket", true, false, false, false),
        )
        assertEquals(
            SafeChatInputPolicy.FillSafetyBlock.BLOCKED_APP,
            SafeChatInputPolicy.evaluateWindow("com.tencent.mm", "com.dshpocket", false, false, false, false),
        )
        assertEquals(
            SafeChatInputPolicy.FillSafetyBlock.SENSITIVE_WINDOW,
            SafeChatInputPolicy.evaluateWindow("com.tencent.mm", "com.dshpocket", true, false, false, true),
        )
        assertNull(
            SafeChatInputPolicy.evaluateWindow("com.tencent.mm", "com.dshpocket", true, false, false, false),
        )
    }

    @Test
    fun `input selector rejects password, masked, payment, and search fields while selecting bottom chat box`() {
        val candidates = listOf(
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "top_search",
                hintText = "搜索聊天记录",
                className = "android.widget.EditText",
                resourceId = "et_search",
                editable = true,
                enabled = true,
                visible = true,
                left = 40,
                top = 120,
                right = 1000,
                bottom = 220,
            ),
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "pwd_field",
                hintText = "请输入密码",
                className = "android.widget.EditText",
                editable = true,
                enabled = true,
                visible = true,
                isPassword = true,
                left = 40,
                top = 1800,
                right = 900,
                bottom = 1920,
            ),
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "otp_field",
                hintText = "短信验证码",
                className = "android.widget.EditText",
                resourceId = "input_verify_code",
                editable = true,
                enabled = true,
                visible = true,
                left = 40,
                top = 1900,
                right = 900,
                bottom = 2020,
            ),
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "chat_composer",
                hintText = "发消息...",
                className = "android.widget.EditText",
                resourceId = "chat_input",
                editable = true,
                enabled = true,
                visible = true,
                left = 120,
                top = 2160,
                right = 880,
                bottom = 2280,
            ),
        )
        val picked = SafeChatInputPolicy.selectSafeChatInput(candidates, screenHeight = 2400)
        assertNotNull(picked)
        assertEquals("chat_composer", picked!!.id)
    }

    @Test
    fun `input selector returns null when only password or top search inputs exist`() {
        val unsafeOnly = listOf(
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "search",
                hintText = "搜索",
                className = "androidx.appcompat.widget.SearchView",
                editable = true,
                enabled = true,
                visible = true,
                left = 30,
                top = 140,
                right = 1000,
                bottom = 240,
            ),
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "pwd",
                editable = true,
                enabled = true,
                visible = true,
                isPassword = true,
                left = 30,
                top = 1900,
                right = 1000,
                bottom = 2020,
            ),
            SafeChatInputPolicy.EditableNodeCandidate(
                id = "pay_amount",
                hintText = "输入转账金额",
                paymentTarget = true,
                editable = true,
                enabled = true,
                visible = true,
                left = 30,
                top = 1800,
                right = 1000,
                bottom = 1920,
            ),
        )
        assertNull(SafeChatInputPolicy.selectSafeChatInput(unsafeOnly, screenHeight = 2400))
    }

    @Test
    fun `quickTagRelationship updates existing person or creates new contact cleanly`() {
        val store = PeopleContextStore(tempDir.root.toPath().resolve("people-quick.json"))
        val created = store.quickTagRelationship("张哥 (2)", "同事", now = 500L)
        assertEquals("张哥", created.displayName)
        assertEquals("同事", created.relationship)

        val updated = store.quickTagRelationship("张哥", "领导", now = 900L)
        assertEquals(created.id, updated.id)
        assertEquals("领导", updated.relationship)
        assertEquals(1, store.list().size)
    }
}
