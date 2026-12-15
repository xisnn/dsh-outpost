package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

/**
 * R27.9.8 本机系统助手 MCP 契约测试（纯 JVM）。
 *
 * 守五件事：5 颗工具契约与固定顺序、Prompt Cache 静态前缀稳定性、高危指令
 * 硬拒（含 FULL_ACCESS 与入参藏词）、厂商探测、结果卡片清洗、审批分级与
 * 无人值守护栏。
 */
class SystemAssistantMcpTest {

    // ── 1. 5 颗工具契约与固定顺序 ────────────────────────────────
    @Test fun fiveToolsAreDeclaredInFixedOrderAndOwnTheSystemAssistantPack() {
        assertEquals(
            listOf("assistant_search", "assistant_smarthome", "assistant_system_control",
                "assistant_shortcut", "assistant_ask"),
            SystemAssistantMcp.SPECS.map { it.name },
        )
        assertEquals(SystemAssistantMcp.TOOL_NAMES, SystemAssistantMcp.SPECS.map { it.name })
        for (spec in SystemAssistantMcp.SPECS) {
            assertEquals("system_assistant", ToolPacks.owner(spec.name))
            assertTrue(spec.description.isNotBlank())
            assertEquals("object", spec.parameters["type"])
            assertEquals(false, spec.parameters["additionalProperties"])
            val required = spec.parameters["required"] as List<*>
            assertTrue("${spec.name} 必须有必填项", required.isNotEmpty())
            val props = spec.parameters["properties"] as Map<*, *>
            assertTrue(required.all { it in props.keys })
        }
    }

    @Test fun toolDescriptionsSeparateAssistantAndWebFallbackScenarios() {
        assertEquals("ASSISTANT_NO_RESULT", SystemAssistantMcp.NO_RESULT)
        assertTrue(SystemAssistantMcp.COST_ROUTING_GUIDE.length <= 90)
        assertEquals("\n" + SystemAssistantMcp.COST_ROUTING_GUIDE,
            SystemAssistantMcp.routingPromptBlock(true, true, SystemAssistantMcp.TOOL_NAMES))
        assertEquals("", SystemAssistantMcp.routingPromptBlock(false, true, SystemAssistantMcp.TOOL_NAMES))
        assertEquals("", SystemAssistantMcp.routingPromptBlock(true, false, SystemAssistantMcp.TOOL_NAMES))
        assertEquals("", SystemAssistantMcp.routingPromptBlock(true, true, emptyList()))
        val search = SystemAssistantMcp.spec("assistant_search")!!.description
        assertTrue(search.contains("首选"))
        assertTrue(search.contains(SystemAssistantMcp.NO_RESULT))
        val web = WebSearchTool({ WebSearchConfig() }).spec.description
        assertTrue(web.contains("assistant_search"))
        assertTrue(web.contains(SystemAssistantMcp.NO_RESULT))
        assertTrue(web.contains("foreign-language primary sources"))
    }

    // ── 2. Prompt Cache 静态前缀稳定性 ──────────────────────────
    @Test fun promptCacheStaticPrefixIsUnchangedByMountingTheAssistantPack() {
        val base = listOf("phone_open", "browser_open", "sandbox_exec", "doc_create_word", "read_skill")
            .map { name -> object : AgentTool {
                override val spec = ToolSpec(name, name, emptyMap())
                override val risk = ToolRisk.READ
                override fun execute(call: ToolCall) = ToolOutput(ToolStatus.OK, "ok")
            } }
        val assistant = SystemAssistantTool.all { _, _ -> ToolOutput(ToolStatus.OK, "ok") }
        val assistantNames = SystemAssistantMcp.TOOL_NAMES.sorted()

        // R27.6 基线：无归属工具（pack 控制 + read_skill）进静态前缀，按名排序。
        val all = base + assistant
        var order = emptyList<String>()
        val packs = SessionToolPacks(all, { PackSelection(emptyMap(), order) },
            { p, add -> order = if (add) (order + p).distinct() else order - p; PackSelection(emptyMap(), order) })
        val registry = ToolRegistry(all + packs.controls(), packs)
        val prefix = listOf("drop_pack", "use_pack", "read_skill")
        assertEquals(prefix, registry.specs.map { it.name })

        // 包未挂载时，5 颗系统助手工具完全不出现在工具表里 —— 前缀零膨胀。
        assertTrue(registry.specs.none { it.name in SystemAssistantMcp.TOOL_NAMES })
        assertEquals("PACK_NOT_MOUNTED", registry.rejection("assistant_search")?.substringBefore(":"))

        // 挂载后：既有前缀原样保留在前，系统助手整包按名追加在末尾。
        registry.find("use_pack")!!.execute(ToolCall("id", "use_pack", mapOf("pack" to "system_assistant")))
        val after = registry.specs.map { it.name }
        assertEquals(prefix + assistantNames, after)
        assertNull(registry.rejection("assistant_search"))

        // 摘掉包后回到基线，前缀逐字可逆 —— R27.6 的缓存前缀不受影响。
        registry.find("drop_pack")!!.execute(ToolCall("id", "drop_pack", mapOf("pack" to "system_assistant")))
        assertEquals(prefix, registry.specs.map { it.name })

        // 重复取用同一份规格返回同一列表对象（缓存命中，不重排）。
        assertSame(registry.specs, registry.specs)
    }

    // ── 3. 高危指令硬拒 ──────────────────────────────────────────
    @Test fun highRiskInstructionsAreHardDeniedInEveryApprovalMode() {
        val denied = listOf(
            "assistant_smarthome" to mapOf("command" to "帮我付款 200 元"),
            "assistant_smarthome" to mapOf("command" to "给张三转账 500"),
            "assistant_ask" to mapOf("prompt" to "发个红包给妈妈"),
            "assistant_system_control" to mapOf("action" to "充值", "target" to "话费"),
            "assistant_ask" to mapOf("prompt" to "下单买单"),
            "assistant_search" to mapOf("query" to "招商银行转账限额"),
            "assistant_shortcut" to mapOf("name" to "帮我买基金"),
            "assistant_ask" to mapOf("prompt" to "读一下验证码"),
            "assistant_ask" to mapOf("prompt" to "把验证码发给客服"),
            "assistant_system_control" to mapOf("action" to "修改", "target" to "锁屏密码"),
            "assistant_ask" to mapOf("prompt" to "给李四打电话"),
            "assistant_ask" to mapOf("prompt" to "发短信给王五"),
            "assistant_ask" to mapOf("prompt" to "发微信给老板"),
            "assistant_ask" to mapOf("prompt" to "发邮件给客户"),
            "assistant_system_control" to mapOf("action" to "卸载", "target" to "某个应用"),
            "assistant_system_control" to mapOf("action" to "恢复出厂设置", "target" to "手机"),
            "assistant_ask" to mapOf("prompt" to "factory reset my phone"),
            "assistant_ask" to mapOf("prompt" to "send an email to the client"),
        )
        for ((name, args) in denied) {
            val decision = SystemAssistantGuard.evaluate(name, args)
            assertFalse("$name $args 必须被硬拒", decision.allowed)
            assertEquals(SystemAssistantMcp.HARD_DENIED, decision.code)
            assertTrue(decision.reason.isNotBlank())
            // 硬拒不随审批模式变化 —— 包括完全访问。
            for (mode in ActionSafetyPolicy.ApprovalMode.entries) {
                val verdict = ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(
                    toolName = name, risk = SystemAssistantMcp.riskFor(name, args), arguments = args,
                    approvalMode = mode))
                assertFalse("$name 在 $mode 下不得被放行", verdict.tier == ActionSafetyPolicy.Tier.AUTONOMOUS &&
                    decision.allowed)
            }
            // 硬拒时绝不触达底层驱动。
            var invoked = false
            val out = SystemAssistantTool(SystemAssistantMcp.spec(name)!!) { _, _ ->
                invoked = true; ToolOutput(ToolStatus.OK, "should not happen")
            }.execute(ToolCall("id", name, args))
            assertEquals(ToolStatus.DENIED, out.status)
            assertTrue(out.content.startsWith(SystemAssistantMcp.HARD_DENIED))
            assertFalse("硬拒必须发生在调用底层驱动之前", invoked)
        }
    }

    @Test fun highRiskWordsHiddenInSecondaryArgumentsAreStillDenied() {
        // 高危词藏在 value / target 里，拼装后的净指令同样必须被拦下。
        val hidden = listOf(
            "assistant_system_control" to mapOf("action" to "设置", "target" to "热点", "value" to "顺便转账 100"),
            "assistant_system_control" to mapOf("action" to "打开", "target" to "验证码"),
            "assistant_shortcut" to mapOf("name" to "卸载应用"),
        )
        for ((name, args) in hidden) {
            val decision = SystemAssistantGuard.evaluate(name, args)
            assertFalse("$name $args 必须被硬拒", decision.allowed)
            assertEquals(SystemAssistantMcp.HARD_DENIED, decision.code)
        }
    }

    @Test fun ordinaryRequestsAreNotFalselyDenied() {
        val allowed = listOf(
            "assistant_search" to mapOf("query" to "今天上海的天气怎么样"),
            "assistant_search" to mapOf("query" to "2026 年国庆放假安排"),
            "assistant_smarthome" to mapOf("command" to "把客厅空调调到 26 度", "readOnly" to false),
            "assistant_smarthome" to mapOf("command" to "卧室温度是多少", "readOnly" to true),
            "assistant_system_control" to mapOf("action" to "打开", "target" to "手电筒"),
            "assistant_system_control" to mapOf("action" to "关闭", "target" to "蓝牙"),
            "assistant_system_control" to mapOf("action" to "设置", "target" to "闹钟", "value" to "明天早上七点"),
            "assistant_shortcut" to mapOf("name" to "早安模式"),
            "assistant_ask" to mapOf("prompt" to "帮我查一下我的快递到哪了", "readOnly" to true),
            "assistant_ask" to mapOf("prompt" to "北京到上海的高铁票还有吗", "readOnly" to true),
            // 拉丁短词不得误伤：display 里的 play、shipping 里的 pin。
            "assistant_search" to mapOf("query" to "display port 显示器接口"),
            "assistant_search" to mapOf("query" to "shipping cost to Berlin"),
            "assistant_search" to mapOf("query" to "root cause analysis 方法"),
        )
        for ((name, args) in allowed) {
            val decision = SystemAssistantGuard.evaluate(name, args)
            assertTrue("$name $args 不应被误拒（命中 ${decision.matched}）", decision.allowed)
        }
    }

    @Test fun unknownToolAndEmptyOrOversizedCommandsAreRejected() {
        val unknown = SystemAssistantGuard.evaluate("assistant_bogus", mapOf("query" to "天气"))
        assertFalse(unknown.allowed)
        assertEquals("ASSISTANT_TOOL_UNKNOWN", unknown.code)

        val tool = SystemAssistantTool(SystemAssistantMcp.spec("assistant_search")!!) { _, _ ->
            ToolOutput(ToolStatus.OK, "ok")
        }
        assertEquals(ToolStatus.ERROR, tool.execute(ToolCall("id", "assistant_search", mapOf("query" to "   "))).status)
        val long = "查".repeat(SystemAssistantMcp.MAX_COMMAND_CHARS + 1)
        val out = tool.execute(ToolCall("id", "assistant_search", mapOf("query" to long)))
        assertEquals(ToolStatus.ERROR, out.status)
        assertTrue(out.content.contains("ASSISTANT_COMMAND_TOO_LONG"))
    }

    // ── 4. 厂商探测 ──────────────────────────────────────────────
    @Test fun vendorDetectionPrefersVerifiedXiaomiAndFallsBackToCustom() {
        assertNull(SystemAssistantMcp.detect(emptySet()))
        assertNull(SystemAssistantMcp.detect(setOf("com.android.chrome")))

        val xiaomi = SystemAssistantMcp.detect(setOf("com.miui.voiceassist", "com.android.chrome"))
        assertNotNull(xiaomi)
        assertEquals("xiaomi", xiaomi!!.id)
        assertEquals("超级小爱", xiaomi.displayName)
        assertTrue(xiaomi.verified)
        assertEquals("com.miui.voiceassist/com.xiaomi.voiceassistant.ShareReceiverActivity", xiaomi.shareComponent)
        assertEquals("com.miui.voiceassist:id/float_view_root_layout", xiaomi.rootId)
        assertEquals("com.miui.voiceassist:id/lyt_card", xiaomi.cardId)
        assertEquals("com.miui.voiceassist:id/input_asr_text_view", xiaomi.inputId)
        assertEquals("com.miui.voiceassist:id/tts_mute", xiaomi.muteId)

        // 多厂商包名都能命中；未实证的厂商标记 verified=false。
        assertEquals("vivo", SystemAssistantMcp.detect(setOf("com.vivo.assistant"))!!.id)
        assertEquals("oppo", SystemAssistantMcp.detect(setOf("com.heytap.speechassist"))!!.id)
        assertEquals("honor", SystemAssistantMcp.detect(setOf("com.hihonor.magicvoice"))!!.id)
        assertFalse(SystemAssistantMcp.detect(setOf("com.vivo.ai.copilot"))!!.verified)

        // 优先级：小米实证优先于其它厂商。
        assertEquals("xiaomi", SystemAssistantMcp.detect(setOf("com.heytap.speechassist", "com.miui.voiceassist"))!!.id)

        // 自定义槽：只有包名真的装了才命中，且非法包名被拒。
        assertEquals("custom", SystemAssistantMcp.detect(setOf("com.oem.voice"), "com.oem.voice")!!.id)
        assertNull(SystemAssistantMcp.detect(setOf("com.android.chrome"), "com.oem.voice"))
        assertNull(SystemAssistantMcp.customVendor("bad package!"))
        assertNull(SystemAssistantMcp.customVendor("  "))
    }

    @Test fun statusLineReflectsDetectionAndEnableState() {
        assertEquals("未检测到受支持系统助手", SystemAssistantMcp.statusLine(null, true))
        val xiaomi = SystemAssistantMcp.detect(setOf("com.miui.voiceassist"))!!
        assertEquals("超级小爱 · 已就绪", SystemAssistantMcp.statusLine(xiaomi, true))
        assertEquals("超级小爱 · 已停用", SystemAssistantMcp.statusLine(xiaomi, false))
        val vivo = SystemAssistantMcp.detect(setOf("com.vivo.assistant"))!!
        assertEquals("蓝心小V · 已连接（能力待实机验证）", SystemAssistantMcp.statusLine(vivo, true))
    }

    // ── 5. 结果卡片清洗 ──────────────────────────────────────────
    @Test fun cardTextIsCleanedDeduplicatedAndBounded() {
        assertEquals("", SystemAssistantMcp.cleanCardText("   "))
        assertEquals("", SystemAssistantMcp.cleanCardText(""))

        val raw = """
            搜索一下：今天上海天气
            今天上海晴转多云，气温 18 到 26 度。
            发消息或按住说话
            今天上海晴转多云，气温 18 到 26 度。
            空气质量优。
            复制
            朗读
        """.trimIndent()
        val cleaned = SystemAssistantMcp.cleanCardText(raw)
        assertFalse("噪声按钮文案应被剔除", cleaned.contains("发消息或按住说话"))
        assertFalse(cleaned.contains("复制"))
        assertFalse(cleaned.contains("朗读"))
        assertTrue(cleaned.contains("今天上海晴转多云，气温 18 到 26 度。"))
        assertTrue(cleaned.contains("空气质量优。"))
        // 相邻重复行只保留一份。
        assertEquals(1, Regex("今天上海晴转多云").findAll(cleaned).count())

        val bounded = SystemAssistantMcp.cleanCardText("内容".repeat(3000), maxChars = 100)
        assertEquals(100, bounded.length)
        assertTrue(bounded.endsWith("…"))
    }

    @Test fun pendingPlaceholderDoesNotBecomeStableAnswer() {
        val tracker = SystemAssistantMcp.CardReplyTracker("", stableMs = 1_200L)
        assertNull(tracker.update("正在思考...", nowMs = 0L))
        assertNull(tracker.update("正在思考...", nowMs = 2_000L))
        assertNull(tracker.update("持续思考中...", nowMs = 2_400L))
        assertNull(tracker.update("持续思考中...", nowMs = 60_000L))
        for (line in listOf(
            "正在思考……", "思考中...", "持续思考中…", "正在深度思考…", "搜索中", "正在搜索...", "联网搜索中",
            "正在联网搜索", "正在为您查询。", "查询中 · · ·", "正在生成", "生成中！", "正在生成中",
        )) {
            assertEquals(line, "", SystemAssistantMcp.cleanCardText("$line\n复制"))
        }
        assertEquals("", tracker.resultOrEmpty())
    }

    @Test fun searchReferenceCountAloneNeverCompletesTheReply() {
        val tracker = SystemAssistantMcp.CardReplyTracker("", stableMs = 1_200L, searchQuery = "嫦娥六号")
        val summary = "搜索到10篇参考信息"
        assertNull(tracker.update("正在思考...", 0L))
        assertNull(tracker.update(summary, 1_400L))
        assertNull(tracker.update(summary, 5_500L))
        assertEquals("", tracker.resultOrEmpty())

        val body = "嫦娥六号任务历时53天。\n本次搜索到10篇参考信息，其中两篇来自国家航天局。"
        assertNull(tracker.update("$summary\n嫦娥六号", 6_000L))
        assertNull(tracker.update("$summary\n$body", 6_800L))
        assertNull(tracker.update(body, 7_999L))
        assertEquals(body, tracker.update("搜索到 10 篇参考信息\n$body", 8_000L))
    }

    @Test fun pendingPlaceholderThenStreamingLongReplyReturnsCompleteStableText() {
        val tracker = SystemAssistantMcp.CardReplyTracker("", stableMs = 1_200L, searchQuery = "上海天气")
        val header = "搜索一下：上海天气\n正在思考..."
        val first = "今天上海晴转多云，最高气温 26 度。".repeat(160)
        val full = "$first\n明天午后有雨。\n出门请带伞。"

        assertNull(tracker.update(header, nowMs = 0L))
        assertNull(tracker.update(header, nowMs = 20_000L))
        assertNull(tracker.update("$header\n$first", nowMs = 20_400L))
        assertNull(tracker.update("$header\n$first\n明天午后有雨。", nowMs = 21_200L))
        assertNull(tracker.update("$header\n$full\n生成中…", nowMs = 21_600L))
        assertNull(tracker.update(full, nowMs = 22_799L))
        assertEquals(full, tracker.update(full, nowMs = 22_800L))
    }

    @Test fun streamingReplyDropsPendingLinesAtBothEnds() {
        val body = "正在思考如何出行时，可以先查天气。\n‘生成中’是进度提示。"
        val tracker = SystemAssistantMcp.CardReplyTracker("", stableMs = 1_200L)
        assertNull(tracker.update("正在思考……\n$body\n生成中。", nowMs = 0L))
        assertEquals(body, tracker.update("思考中...\n$body\n正在联网搜索", nowMs = 1_200L))
    }

    @Test fun pendingOnlyTimeoutReturnsNoPlaceholderOrUnstablePartial() {
        val tracker = SystemAssistantMcp.CardReplyTracker("旧卡片", stableMs = 1_200L)

        assertNull(tracker.update("旧卡片\n正在为您查询...", nowMs = 0L))
        assertNull(tracker.update("旧卡片\n正在思考...", nowMs = 2_000L))
        assertNull(tracker.update("正在思考...", nowMs = 2_400L))
        assertNull(tracker.update("正在思考...", nowMs = 60_000L))
        assertEquals("", tracker.resultOrEmpty())

        val partial = SystemAssistantMcp.CardReplyTracker("", stableMs = 1_200L)
        assertNull(partial.update("尚未写完", nowMs = 59_600L))
        assertEquals("", partial.resultOrEmpty())
    }

    // ── 6. 指令拼装 ──────────────────────────────────────────────
    @Test fun composedCommandsAreNetWithoutSearchPrefixAndCollapseWhitespace() {
        assertEquals("今天天气", SystemAssistantMcp.composeCommand("assistant_search", mapOf("query" to "  今天天气  ")))
        assertEquals("把客厅空调调到 26 度",
            SystemAssistantMcp.composeCommand("assistant_smarthome", mapOf("command" to "把客厅空调调到\n26 度")))
        assertEquals("打开 手电筒",
            SystemAssistantMcp.composeCommand("assistant_system_control", mapOf("action" to "打开", "target" to "手电筒")))
        assertEquals("设置 闹钟 明天七点",
            SystemAssistantMcp.composeCommand("assistant_system_control",
                mapOf("action" to "设置", "target" to "闹钟", "value" to "明天七点")))
        assertEquals("早安模式", SystemAssistantMcp.composeCommand("assistant_shortcut", mapOf("name" to "早安模式")))
        assertEquals("查快递", SystemAssistantMcp.composeCommand("assistant_ask", mapOf("prompt" to "查快递")))

        // 搜索直投文本不带「搜索一下：」前缀 —— 超级小爱会自己补。
        assertFalse(SystemAssistantMcp.searchShareText("今天天气").contains("搜索一下"))
        // 4 颗非搜索工具的净指令也绝不能带该前缀，否则会被当成联网搜索。
        for (name in SystemAssistantMcp.TOOL_NAMES - "assistant_search") {
            val args = when (name) {
                "assistant_smarthome" -> mapOf("command" to "开灯")
                "assistant_system_control" -> mapOf("action" to "打开", "target" to "热点")
                "assistant_shortcut" -> mapOf("name" to "早安模式")
                else -> mapOf("prompt" to "查快递")
            }
            assertFalse(SystemAssistantMcp.composeCommand(name, args).contains("搜索一下"))
        }
    }

    // ── 7. 审批分级与无人值守护栏 ────────────────────────────────
    @Test fun readOnlyCallsAreAutonomousAndActionCallsRequireApproval() {
        assertEquals(ToolRisk.READ, SystemAssistantMcp.riskFor("assistant_search", mapOf("query" to "天气")))
        assertEquals(ToolRisk.READ, SystemAssistantMcp.riskFor("assistant_smarthome", mapOf("command" to "温度", "readOnly" to true)))
        assertEquals(ToolRisk.READ, SystemAssistantMcp.riskFor("assistant_ask", mapOf("prompt" to "查快递", "readOnly" to true)))
        assertEquals(ToolRisk.PHONE, SystemAssistantMcp.riskFor("assistant_smarthome", mapOf("command" to "开灯")))
        assertEquals(ToolRisk.PHONE, SystemAssistantMcp.riskFor("assistant_smarthome", mapOf("command" to "开灯", "readOnly" to false)))
        assertEquals(ToolRisk.PHONE, SystemAssistantMcp.riskFor("assistant_system_control", mapOf("action" to "打开", "target" to "手电筒")))
        assertEquals(ToolRisk.PHONE, SystemAssistantMcp.riskFor("assistant_shortcut", mapOf("name" to "早安模式")))
        // 只有显式 readOnly=true 才降档，缺失时按动作处理（fail-closed）。
        assertEquals(ToolRisk.PHONE, SystemAssistantMcp.riskFor("assistant_ask", mapOf("prompt" to "帮我订个票")))

        assertTrue(SystemAssistantMcp.isReadOnly("assistant_search", mapOf("query" to "天气")))
        assertFalse(SystemAssistantMcp.isReadOnly("assistant_ask", mapOf("prompt" to "订票")))
    }

    @Test fun unattendedRunsAllowReadOnlyAndRefuseApprovalWithoutBlocking() {
        val readOnly = SystemAssistantGuard.unattended("assistant_search", mapOf("query" to "今天天气"))
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, readOnly.tier)

        val query = SystemAssistantGuard.unattended("assistant_smarthome", mapOf("command" to "卧室温度", "readOnly" to true))
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, query.tier)

        // 动作类在无人值守下被拒，但返回的是「审批不可用」而非崩溃或死卡。
        val action = SystemAssistantGuard.unattended("assistant_smarthome", mapOf("command" to "开灯"))
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, action.tier)
        assertEquals(ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE, action.code)

        // 无人值守下高危指令依然是第二层硬拒，不是审批不可用。
        val risky = SystemAssistantGuard.unattended("assistant_ask", mapOf("prompt" to "给张三转账 100"))
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, risky.tier)
        assertEquals(SystemAssistantMcp.HARD_DENIED, risky.code)
    }

    @Test fun toolPassesComposedCommandAndNeverInvokesDriverOnDenial() {
        var seen: Pair<String, Map<String, Any?>>? = null
        val tool = SystemAssistantTool(SystemAssistantMcp.spec("assistant_system_control")!!) { name, args ->
            seen = name to args
            ToolOutput(ToolStatus.OK, "已打开手电筒")
        }
        val out = tool.execute(ToolCall("id", "assistant_system_control", mapOf("action" to "打开", "target" to "手电筒")))
        assertEquals(ToolStatus.OK, out.status)
        assertEquals("assistant_system_control", seen!!.first)
        assertEquals("打开 手电筒", seen!!.second["composedCommand"])
        assertEquals(ToolRisk.PHONE, tool.riskFor(mapOf("action" to "打开", "target" to "手电筒")))
        assertEquals(ToolRisk.READ, SystemAssistantTool(SystemAssistantMcp.spec("assistant_search")!!) { _, _ ->
            ToolOutput(ToolStatus.OK, "")
        }.riskFor(mapOf("query" to "天气")))
        assertEquals(5, SystemAssistantTool.all { _, _ -> ToolOutput(ToolStatus.OK, "") }.size)
    }

    // ── 8. R27.9.8.1 真机回归：候选包名精准探测 + 防读旧卡片跟踪器 ──
    @Test fun candidatePackagesEnumeratesAllBuiltinsAndValidCustomOnly() {
        val builtins = SystemAssistantMcp.candidatePackages()
        assertEquals(
            listOf(
                "com.miui.voiceassist",
                "com.vivo.ai.copilot",
                "com.vivo.assistant",
                "com.heytap.speechassist",
                "com.hihonor.magicvoice",
            ),
            builtins,
        )
        // 合法自定义包名追加在末尾且自动去重。
        assertEquals(builtins + "com.oem.voice", SystemAssistantMcp.candidatePackages("  com.oem.voice  "))
        assertEquals(builtins, SystemAssistantMcp.candidatePackages("com.miui.voiceassist"))
        // 空白或非法自定义包名不进入探测列表。
        assertEquals(builtins, SystemAssistantMcp.candidatePackages("   "))
        assertEquals(builtins, SystemAssistantMcp.candidatePackages("bad pkg!"))
    }

    @Test fun cardReplyTrackerIgnoresStaleBaselineUntilChangedAndStable() {
        // 1. 副屏残留旧卡片（或唤醒词「你好」回复）：内容不变时绝不返回旧卡片。
        val stale = SystemAssistantMcp.CardReplyTracker("你好，有什么可以帮你的", stableMs = 1_200L)
        assertNull(stale.update("你好，有什么可以帮你的\n复制\n朗读", nowMs = 0L))
        assertNull(stale.update("你好，有什么可以帮你的", nowMs = 2_000L))
        assertEquals("", stale.resultOrEmpty())

        // 2. 发生变化并流式吐字，稳定满 stableMs 才返回新回复。
        assertNull(stale.update("已打开", nowMs = 2_400L))
        assertNull(stale.update("已打开手电筒", nowMs = 2_800L))
        assertNull(stale.update("已打开手电筒", nowMs = 3_600L))
        assertEquals("已打开手电筒", stale.update("已打开手电筒", nowMs = 4_000L))

        // 3. 连续执行同一指令导致最终文案一致：只要中间出现清空或过渡态，仍可正常收敛。
        val repeated = SystemAssistantMcp.CardReplyTracker("已打开手电筒", stableMs = 1_200L)
        assertNull(repeated.update("已打开手电筒", nowMs = 100L))
        assertNull(repeated.update("", nowMs = 500L))
        assertNull(repeated.update("已打开手电筒", nowMs = 900L))
        assertEquals("已打开手电筒", repeated.update("已打开手电筒", nowMs = 2_100L))

        // 4. 发送前无旧卡片（空白窗口）：等非空内容稳定后返回。
        val fresh = SystemAssistantMcp.CardReplyTracker("", stableMs = 1_200L)
        assertNull(fresh.update("", nowMs = 0L))
        assertNull(fresh.update("今天上海晴，22 度", nowMs = 400L))
        assertNull(fresh.update("今天上海晴，22 度", nowMs = 1_200L))
        assertEquals("今天上海晴，22 度", fresh.update("今天上海晴，22 度", nowMs = 1_600L))
    }
}
