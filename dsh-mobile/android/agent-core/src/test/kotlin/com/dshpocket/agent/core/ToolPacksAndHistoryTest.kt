package com.dshpocket.agent.core

import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class ToolPacksAndHistoryTest {
    private fun tool(name: String) = object : AgentTool {
        override val spec = ToolSpec(name, name, emptyMap())
        override val risk = ToolRisk.READ
        override fun execute(call: ToolCall) = ToolOutput(ToolStatus.OK, "executed")
    }
    @Test fun mountsAppendAndRevocationIsEnforcedByExecutor() {
        val tools = listOf("workspace_read", "doc_b", "doc_a", "browser_open", "memory_search").map(::tool)
        var modes = emptyMap<String,String>(); var order = emptyList<String>()
        val packs = SessionToolPacks(tools, { PackSelection(modes, order) }, { p, add ->
            order = if (add) (order + p).distinct() else order - p; PackSelection(modes, order) })
        val registry = ToolRegistry(tools + packs.controls(), packs)
        val executor = ActionExecutor(registry, ApprovalGate { error("unexpected approval") })
        fun call(name: String, pack: String = "") = executor.execute("run", ToolCall("id", name, mapOf("pack" to pack)))
        fun names() = registry.specs.map { it.name }
        val base = names(); assertEquals(base.sorted(), base)
        assertEquals(ToolStatus.DENIED, call("doc_a").status)
        call("use_pack", "office"); val first = names(); assertEquals(base + listOf("doc_a", "doc_b"), first)
        call("use_pack", "browser"); assertEquals(first + "browser_open", names())
        call("drop_pack", "office"); assertEquals(base + "browser_open", names())
        modes = mapOf("browser" to "off"); assertEquals(base, names()); assertEquals(ToolStatus.DENIED, call("browser_open").status)
        assertEquals(ToolStatus.DENIED, call("use_pack", "browser").status)
    }
    @Test fun verifiedAssistantRoutingIsDynamicOnlyWhileMountedAndReversible() {
        val available = listOf(tool("workspace_read"), tool("web_search")) +
            SystemAssistantTool.all { _, _ -> ToolOutput(ToolStatus.OK, "ok") }
        var mounted = false
        val packs = SessionToolPacks(available,
            { PackSelection(emptyMap(), if (mounted) listOf(SystemAssistantMcp.PACK) else emptyList()) },
            { _, add -> mounted = add; PackSelection(emptyMap(), if (mounted) listOf(SystemAssistantMcp.PACK) else emptyList()) },
            { pack -> if (pack == SystemAssistantMcp.PACK) SystemAssistantMcp.COST_ROUTING_GUIDE else "" })
        val registry = ToolRegistry(available + packs.controls(), packs)
        fun names() = registry.specs.map { it.name }
        val prefix = names()
        assertTrue(prefix.none { it.startsWith("assistant_") })
        assertEquals("", SystemAssistantMcp.routingPromptBlock(false, true, emptyList()))
        assertFalse(mounted)
        assertEquals(prefix, names())

        registry.find("use_pack")!!.execute(ToolCall("mount", "use_pack", mapOf("pack" to SystemAssistantMcp.PACK)))
        assertEquals(prefix + SystemAssistantMcp.TOOL_NAMES.sorted(), names())
        assertEquals("\n" + SystemAssistantMcp.COST_ROUTING_GUIDE,
            SystemAssistantMcp.routingPromptBlock(true, true, names()))
        registry.find("drop_pack")!!.execute(ToolCall("drop", "drop_pack", mapOf("pack" to SystemAssistantMcp.PACK)))
        assertEquals(prefix, names())
        assertEquals("", SystemAssistantMcp.routingPromptBlock(false, true, names()))
    }

    @Test fun packModeOffKeepsAssistantToolsOutOfTheTableEvenWhenAutoMounted() {
        val available = listOf(tool("workspace_read"), tool("web_search")) +
            SystemAssistantTool.all { _, _ -> ToolOutput(ToolStatus.OK, "ok") }
        // 用户把包设为 off 后，自动挂载仍然把 system_assistant 写进 mounted 列表。
        val selection = PackSelection(mapOf(SystemAssistantMcp.PACK to "off"), listOf(SystemAssistantMcp.PACK))
        val packs = SessionToolPacks(available, { selection }, { _, _ -> selection })
        val registry = ToolRegistry(available + packs.controls(), packs)
        val names = registry.specs.map { it.name }
        // 工具表与 Prompt Cache 静态前缀都不得出现这 5 颗工具。
        assertTrue(names.none { it.startsWith("assistant_") })
        // 执行面同样拒绝：不能出现「看得见却一调就 PACK_OFF」。
        assertEquals("PACK_OFF: ${SystemAssistantMcp.PACK}", registry.rejection("assistant_search"))
        assertNull(registry.find("assistant_search"))
        // 会话启动侧按「真的在工具表里」判定，所以 off 模式下不会注入路由提示。
        assertEquals("", SystemAssistantMcp.routingPromptBlock(true, true, names))
    }

    @Test fun originalConstraintSurvivesSeveralCompactions() {
        val quote = "必须保留  两个空格。"
        var summary = ContextCompactor.summarizeConversationTurns(listOf("user" to quote))
        repeat(4) { summary = ContextCompactor.summarizeConversationTurns(List(30) { "assistant" to "次要细节".repeat(40) }, summary, 540) }
        assertTrue(summary.contains("› $quote")); assertTrue(summary.length <= 540)
        assertTrue(ContextCompactor.withUserQuotes("模型摘要", summary, listOf("user" to "请使用旧档案。"), 800).contains(quote))
    }
    @Test fun indexSkipsCredentialsAndUsesUnicodeSubstringPhrases() {
        listOf("密码：abc", "token=[REDACTED]", "password is sample", "https://user:pw@example.invalid", "凭据 ••••••").forEach { assertFalse(ChatSearchText.safe(it)) }
        assertTrue(ChatSearchText.safe("预算 2026 年"))
        assertTrue(ChatSearchText.safe("budget2026.xlsx"))
        assertFalse(ChatSearchText.safe("请抄下 f3zR9w!"))
        assertTrue(ChatSearchText.safeQuote("不要在日志中记录密码。"))
        assertTrue(ChatSearchText.tokens("年Report甲").contains(ChatSearchText.tokens("ePoR")))
        assertTrue(ChatSearchText.tokens("一号楼").contains(ChatSearchText.tokens("号")))
    }
    @Test fun tidyPreservesPinnedAndFlagsConflicts() {
        val first = ReviewNote("first", "蓝图", "甲", "fact", true, true, 10)
        val copies = listOf(first, first.copy(id = "copy", pinned = false), first.copy(id = "other", value = "乙", pinned = false))
        val changes = MemoryReview.plan(copies, 42)
        assertTrue(changes.single { it.id == "copy" }.remove); assertTrue(changes.single { it.id == "other" }.reason.contains("矛盾"))
        assertFalse(changes.any { it.id == "first" })
    }
    @get:org.junit.Rule val directory = org.junit.rules.TemporaryFolder()

    @Test fun parsesFinishedSlidesAndSparseSheetGeometry() {
        val workspace = Workspace(directory.newFolder().toPath())
        val ppt = DocCreatePptTool(workspace).execute(ToolCall("slides", "doc_create_ppt", mapOf(
            "path" to "walk.pptx", "slides" to listOf(mapOf("layout" to "cover", "title" to "春游")))))
        assertEquals(ToolStatus.OK, ppt.status)
        val pages = mutableListOf<OfficeLayout>()
        OfficeLayouts.pages(workspace.root.resolve("walk.pptx"), "pptx", pages::add)
        assertTrue(pages.single().boxes.any { it.text == "春游" && !it.decoration })
        assertTrue(pages.single().boxes.any { it.text == "1" && it.decoration })
        DocCreateExcelTool(workspace).execute(ToolCall("sheet", "doc_create_excel", mapOf("path" to "walk.xlsx",
            "sheets" to listOf(mapOf("name" to "路线", "rows" to listOf(listOf(null, "站点"), listOf("北门")))))))
        pages.clear()
        OfficeLayouts.pages(workspace.root.resolve("walk.xlsx"), "xlsx", pages::add)
        val boxes = pages.single().boxes.associateBy { it.text }
        assertTrue(boxes.getValue("北门").x < boxes.getValue("站点").x)
    }

    @Test fun invalidRenderPreventsDocumentPublication() {
        val workspace = Workspace(Files.createTempDirectory("office-check"), OfficeRenderer { _, _, _, _ -> error("空白页") })
        val output = runCatching { DocCreateExcelTool(workspace).execute(ToolCall("x", "doc_create_excel", mapOf(
            "path" to "budget.xlsx", "sheets" to listOf(mapOf("name" to "预算", "rows" to listOf(listOf("项目"))))))) }
        assertTrue(output.isFailure); assertFalse(Files.exists(workspace.root.resolve("budget.xlsx")))
        Files.list(workspace.root).use { assertEquals(0, it.count()) }; Files.delete(workspace.root)
    }
}
