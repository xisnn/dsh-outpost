package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * R27.12 量化基准：Prompt Cache 有效前缀命中率模拟。
 *
 * 三类高频场景各自跑一遍「优化前 / 优化后」两条路径，用确定性的字节对比计算
 * `matchedPrefixTokens / totalInputTokens`（首轮冷启后从第 2 次请求起算）。
 *
 * 「优化前」不是历史代码快照，而是本文件内显式复刻的旧策略（每多 1 张图就滚动回改旧消息、
 * 跨轮丢掉 recalled 导致 prior 变字节、systemPrompt 尾部拼易变字段、只有 3 个断点），
 * 用来给优化效果一个可复现的对照基线。两条路径共用同一套编码与计分逻辑，差异只来自策略本身。
 *
 * ## 关于静态前缀的体量
 *
 * 命中率的天花板是 `1 - 本次新增 / 本次总量`：纯 Append-Only 永远无法缓存「本次请求新追加的内容」。
 * 因此体量必须贴近真实 —— Rurea 的 systemPrompt（基础规则 + 工作区规范 + 技能目录 + SOUL 人格）
 * 与工具表合计是数千 token 量级，远大于单步增量。下面用 [STATIC_SYSTEM] / [STATIC_TOOLS] 复现这个量级；
 * 若把静态前缀缩成几十 token，任何策略都到不了 90%，那是场景失真而不是实现缺陷。
 *
 * token 成本一律用 [TokenEstimator]（与真实预算计算同一套口径：每张图按 765 token 计），
 * 字节比对用 [encodeMessage]。
 */
class PromptCacheEfficiencyTest {

    // ── 计分基础设施 ────────────────────────────────────────────────

    /** One addressable chunk of a request: its serialized bytes and its token cost. */
    private data class Segment(val bytes: String, val tokens: Int)

    private fun segmentOf(text: String) = Segment(text, TokenEstimator.estimateTextTokens(text))

    private fun segmentOf(message: AgentMessage) =
        Segment(encodeMessage(message), TokenEstimator.estimateMessageTokens(message))

    /**
     * Longest-common-prefix scoring over segments. A segment that matches byte-for-byte counts
     * fully; the first differing segment contributes only its matching character prefix, scaled
     * to that segment's token cost, and scoring stops there.
     */
    private class Scorer {
        var previous: List<Segment> = emptyList()
        var matched = 0
        var total = 0
        var requests = 0

        /** Steps where a segment that was already sent changed bytes, i.e. the provider cache was invalidated. */
        var invalidatedSteps = 0

        fun record(segments: List<Segment>) {
            val tokens = segments.sumOf { it.tokens }
            if (requests > 0) {
                matched += matchedPrefixTokens(previous, segments)
                total += tokens
                if (mutatedEarlierSegment(previous, segments)) invalidatedSteps += 1
            }
            previous = segments
            requests += 1
        }

        /** The first request is a cold start and is excluded from the denominator by construction. */
        fun ratio(): Double = if (total == 0) 0.0 else matched.toDouble() / total

        /**
         * A rewrite is only a cache miss when something that was *already sent* changed bytes.
         * The request always ends with newly appended messages, so compare only the segments the
         * previous request already contained.
         */
        private fun mutatedEarlierSegment(previous: List<Segment>, current: List<Segment>): Boolean {
            for (i in previous.indices) {
                val b = current.getOrNull(i) ?: return false
                if (previous[i].bytes != b.bytes) return true
            }
            return false
        }

        private fun matchedPrefixTokens(previous: List<Segment>, current: List<Segment>): Int {
            var matched = 0
            for (i in current.indices) {
                val a = previous.getOrNull(i) ?: break
                val b = current[i]
                if (a.bytes == b.bytes) {
                    matched += b.tokens
                    continue
                }
                val shared = a.bytes.zip(b.bytes).takeWhile { (x, y) -> x == y }.size
                matched += if (b.bytes.isEmpty()) 0 else (b.tokens.toLong() * shared / b.bytes.length).toInt()
                break
            }
            return matched
        }
    }

    // ── 真实量级的静态前缀 ──────────────────────────────────────────

    /** 代表真实 systemPrompt 体量：基础规则 + 工作区规范 + 技能目录 + SOUL 人格。 */
    private val STATIC_SYSTEM = buildString {
        append("You are a local phone butler. Use only the provided tools; never claim a tool succeeded unless its result says OK. ")
        append("All file paths are relative to the workspace. Ask for approval through the tool layer, never bypass it.")
        repeat(40) { idx ->
            append("\nWorkspace guide $idx: read and write files under the workspace root; ")
            append("documents are created with doc_create_word/doc_create_excel/doc_create_ppt; ")
            append("phone control requires an approval-gated seat; never touch payment or password fields.")
        }
        repeat(25) { idx ->
            append("\nInstalled skill $idx: short metadata only; read the full skill with read_skill when it fits the task.")
        }
    }

    /** 代表真实工具表体量：几十颗工具，每颗带 JSON Schema。 */
    private val STATIC_TOOLS = buildString {
        for (idx in 1..60) {
            append("""{"type":"function","function":{"name":"tool_$idx","description":"Tool $idx description for the phone butler.","parameters":{"type":"object","properties":{"path":{"type":"string"},"query":{"type":"string"},"limit":{"type":"integer"}},"required":["path"]}}}""")
        }
    }

    // ── 场景 1：多步截图 / 手机操作（10 步含 6 张截图）────────────────

    /** 真实截图是上下文里最大的东西 —— 摘掉一张就足以击穿已缓存的前缀。 */
    private val screenshot = ModelImagePart("image/png", "iVBORw0KGgo".repeat(600))

    private fun screenshotRun(prune: (List<AgentMessage>) -> List<AgentMessage>): Scorer {
        val scorer = Scorer()
        val system = segmentOf(STATIC_SYSTEM)
        val tools = segmentOf(STATIC_TOOLS)
        var history = listOf<AgentMessage>(AgentMessage.System(STATIC_SYSTEM), AgentMessage.User("刷手机并整理截图"))
        for (step in 1..10) {
            history = history +
                AgentMessage.Assistant(null, listOf(ToolCall("c$step", "phone_screenshot"))) +
                AgentMessage.Tool("c$step", "phone_screenshot", "screenshot $step", if (step <= 6) listOf(screenshot) else emptyList())
            val projected = prune(history)
            scorer.record(listOf(system, tools) + projected.drop(1).map(::segmentOf))
        }
        return scorer
    }

    /** 旧策略：只要活跃图片工具消息超过 2 条，就每一步原地回改更旧的 Tool 消息并删图。 */
    private fun legacyRollingImagePrune(messages: List<AgentMessage>): List<AgentMessage> {
        val imageIdx = messages.indices.filter { messages[it] is AgentMessage.Tool && (messages[it] as AgentMessage.Tool).images.isNotEmpty() }
        val protected = imageIdx.takeLast(2).toSet()
        return messages.mapIndexed { idx, msg ->
            if (idx in imageIdx && idx !in protected && msg is AgentMessage.Tool) {
                msg.copy(content = msg.content + "\n[earlier tool image omitted after inspection]", images = emptyList())
            } else {
                msg
            }
        }
    }

    /** 新策略：直接调用真实实现 —— 批上限未到且未超软预算时零回改。 */
    private fun batchAnchoredPrune(messages: List<AgentMessage>): List<AgentMessage> =
        ContextCompactor.compactForRequest(messages, ContextBudget(contextWindowTokens = 128_000)).first

    @Test
    fun screenshotHeavyToolRunKeepsThePrefixAcrossSteps() {
        val before = screenshotRun(::legacyRollingImagePrune)
        val after = screenshotRun(::batchAnchoredPrune)

        // 旧策略：只要活跃图片超过 2 张，每新增一张截图都会原地改写更旧的 Tool 消息。
        // 10 步里第 3..6 张截图各触发一次回改（第 7 步起不再新增图片，故不再改写）。
        assertTrue(
            "legacy rolling prune must mutate already-sent messages on every new screenshot, invalidated ${before.invalidatedSteps}/9",
            before.invalidatedSteps == 4,
        )
        // 批定锚：6 张图未到批上限且未超软预算 → 已发送的前缀一步都没被改过。
        assertEquals("batch anchoring must never mutate an already-sent message", 0, after.invalidatedSteps)
        assertTrue("batch anchoring should reach 95%+, got ${pct(after.ratio())}", after.ratio() >= 0.95)
        println(
            "场景1 多步截图 10 步/6 图：优化前 ${pct(before.ratio())}（破缓存 ${before.invalidatedSteps}/9 步）" +
                " → 优化后 ${pct(after.ratio())}（破缓存 ${after.invalidatedSteps}/9 步）",
        )
    }

    @Test
    fun batchCleanupStillHappensOnceTheBudgetIsActuallyExceeded() {
        // 批定锚不是「永不清理」：超出软预算时旧图必须被整批摘掉，否则窗口会被图片撑爆。
        var history = listOf<AgentMessage>(AgentMessage.System("rules"), AgentMessage.User("刷手机"))
        for (step in 1..10) {
            history = history +
                AgentMessage.Assistant(null, listOf(ToolCall("c$step", "phone_screenshot"))) +
                AgentMessage.Tool("c$step", "phone_screenshot", "shot $step", listOf(screenshot))
        }
        val pressured = ContextBudget(contextWindowTokens = 12_000, reserveOutputTokens = 1_000, pruneThresholdRatio = 0.3)
        val (projected, report) = ContextCompactor.compactForRequest(history, pressured)
        assertTrue(report.applied)
        val kept = projected.filterIsInstance<AgentMessage.Tool>().filter { it.images.isNotEmpty() }
        assertTrue("soft pressure must drop old tool images", kept.size < 10)
        assertTrue(kept.isNotEmpty())
    }

    // ── 场景 2：多轮带记忆召回的日常对话（6 轮）───────────────────────

    /** One stored turn: what the UI shows, and what was actually sent to the model. */
    private data class StoredTurn(val shown: String, val modelContext: String, val clock: String)

    private fun multiTurnChat(useLegacy: Boolean): Double {
        val scorer = Scorer()
        var memory = "memory index: 散步习惯"
        // 持久化侧：与 AgentThreadStore 的 (text, modelContext, clockLabel) 一一对应。
        val stored = mutableListOf<StoredTurn>()
        val assistantReplies = mutableListOf<String>()
        for (turn in 1..6) {
            // 每轮都新增一条记忆 —— 旧实现把它拼在 systemPrompt 尾部，整条前缀瞬间失效。
            memory += "\n- 记忆 $turn"
            val clock = "2026-12-0$turn 09:0$turn:00"
            val recalled = if (turn % 2 == 0) "主题卡 $turn：用户喜欢简洁回答" else ""
            val systemPrompt = if (useLegacy) {
                STATIC_SYSTEM + "\n" + memory + "\nLocal date: " + clock.substringBefore(' ')
            } else {
                STATIC_SYSTEM
            }
            val body = "第 $turn 轮问题"
            val dynamic = "\n\n" + memory + "\nLocal date: " + clock.substringBefore(' ')
            // 写侧：这一轮实际发给模型的字节。
            val sent = ModelUserText.compose(body, recalled = recalled, checkpoint = dynamic, clockLabel = clock)
            // 回放侧：下一轮读回 prior 时还原出的字节 —— 每条消息用它自己的 clockLabel。
            val replayed = stored.mapIndexed { idx, row ->
                val user = if (useLegacy) {
                    // 旧实现只存了干净原文，recalled / 动态块凭空消失 → 历史用户消息字节变了。
                    val stripped = row.shown.substringBefore("\n\n" + ModelUserText.RECALL_HEADING).substringBefore("\n\nmemory index")
                    AgentMessage.User(stripped + ModelUserText.timeSuffix(row.clock))
                } else {
                    // 新实现：存的是「去掉时间后缀」的真实字节，回放用该条消息自己的 clockLabel 补回。
                    AgentMessage.User(ModelUserText.compose(row.modelContext, clockLabel = row.clock))
                }
                listOf(user, AgentMessage.Assistant(assistantReplies[idx]))
            }.flatten()
            val messages = listOf(AgentMessage.System(systemPrompt)) + replayed + AgentMessage.User(sent)
            scorer.record(listOf(segmentOf(systemPrompt), segmentOf(STATIC_TOOLS)) + messages.drop(1).map(::segmentOf))
            stored += StoredTurn(body, ModelUserText.compose(body, recalled = recalled, checkpoint = dynamic), clock)
            assistantReplies += "第 $turn 轮回答"
        }
        return scorer.ratio()
    }

    @Test
    fun multiTurnChatWithRecallKeepsHistoryAndSystemBytesLocked() {
        val before = multiTurnChat(useLegacy = true)
        val after = multiTurnChat(useLegacy = false)

        assertTrue("legacy volatile systemPrompt + dropped recall should break the prefix, got ${pct(before)}", before < 0.60)
        assertTrue("persisted modelContext + static systemPrompt should reach 95%+, got ${pct(after)}", after >= 0.95)
        println("场景2 多轮记忆召回 6 轮：优化前 ${pct(before)} → 优化后 ${pct(after)}")
    }

    @Test
    fun replayedPriorIsByteIdenticalToWhatWasSent() {
        val clock = "2026-12-08 09:00:00"
        val appendix = "[已附图片: shot.png]"
        val recalled = "主题卡：用户喜欢简洁回答"
        val dynamic = "\n\nmemory index: 散步习惯\nLocal date: 2026-12-08"
        val sent = ModelUserText.compose("看看这张图", appendix, recalled, dynamic, clock)
        // 写侧持久化的是「去掉时间后缀」的字节，回放侧用同一个函数补回同一个后缀。
        val persisted = ModelUserText.compose("看看这张图", appendix, recalled, dynamic)
        val replayed = ModelUserText.compose(persisted, clockLabel = clock)
        assertEquals(sent, replayed)
        // 空正文（只发了附件）也必须逐字节可还原。
        val attachmentOnly = ModelUserText.compose("", appendix, clockLabel = clock)
        assertEquals(attachmentOnly, ModelUserText.compose(ModelUserText.compose("", appendix), clockLabel = clock))
    }

    // ── 场景 3：Anthropic 多步工具循环（12 步）────────────────────────

    /**
     * Models what the provider can actually read from cache.
     *
     * Anthropic serves a cache hit only up to the deepest explicit `cache_control` breakpoint whose
     * prefix is byte-identical to the previous request; everything after it is recomputed.
     * So each step scores as: cached = bytes up to the previous request's breakpoint (provided the
     * prefix is unchanged), uncached = everything after it.
     *
     * With only the `prior` breakpoint (old behaviour) the cached region stops at the previous user
     * turn, so every tool result of the current turn is recomputed on every step. With the moving
     * tail breakpoint the cached region grows each step and step K+1 reads all of step K's tool
     * traffic from cache.
     */
    private fun anthropicToolLoop(useTailBreakpoint: Boolean): Double {
        var cachedTotal = 0
        var inputTotal = 0
        var previousBytes: List<String> = emptyList()
        var previousBreakpoint = -1
        val system = segmentOf(STATIC_SYSTEM)
        val tools = segmentOf(STATIC_TOOLS)
        val priorBreakpoint = 2 // system/tools 之后、当前用户轮次之前的 prior 边界
        for (step in 1..12) {
            val messages = buildList {
                add(AgentMessage.User("turn one"))
                add(AgentMessage.Assistant("earlier answer"))
                add(AgentMessage.User("goal"))
                for (id in 1..step) {
                    add(AgentMessage.Assistant(null, listOf(ToolCall("id$id", "read"))))
                    add(AgentMessage.Tool("id$id", "read", "tool result payload $id ".repeat(20)))
                }
            }
            val segments = listOf(system, tools) + messages.map(::segmentOf)
            val bytes = segments.map { it.bytes }
            val breakpoint = if (useTailBreakpoint) bytes.lastIndex else priorBreakpoint
            if (step > 1) {
                val carried = minOf(previousBreakpoint, breakpoint)
                val unchanged = (0..carried).all { previousBytes.getOrNull(it) == bytes.getOrNull(it) }
                if (unchanged && carried >= 0) {
                    cachedTotal += segments.take(carried + 1).sumOf { it.tokens }
                }
                inputTotal += segments.sumOf { it.tokens }
            }
            previousBytes = bytes
            previousBreakpoint = breakpoint
        }
        return if (inputTotal == 0) 0.0 else cachedTotal.toDouble() / inputTotal
    }

    @Test
    fun anthropicToolLoopKeepsEveryStepWithinTheBreakpointCap() {
        val before = anthropicToolLoop(useTailBreakpoint = false)
        val after = anthropicToolLoop(useTailBreakpoint = true)

        // 只有 prior 断点时，本轮已产生的全部工具结果在每一步都要重算。
        assertTrue("without a moving tail breakpoint each step recomputes its tool results, got ${pct(before)}", before < 0.90)
        assertTrue("moving tail breakpoint should reach 95%+, got ${pct(after)}", after >= 0.95)
        println("场景3 Anthropic 12 步工具循环：优化前 ${pct(before)} → 优化后 ${pct(after)}")
    }

    @Test
    fun everyAnthropicRequestStaysWithinFourBreakpoints() {
        val tools = listOf(ToolSpec("read", "Read a note", mapOf("type" to "object")))
        val transport = object : HttpTransport {
            val bodies = mutableListOf<JsonObject>()
            override fun post(request: HttpRequest): HttpResponse {
                bodies += Json.parseToJsonElement(request.body).jsonObject
                return HttpResponse(200, """{"choices":[{"message":{"content":"ok"}}]}""")
            }
        }
        val model = CloudModelClient(ModelConfig(ModelProtocol.ANTHROPIC, "https://example.invalid/v1", "chat", "fixture"), transport)
        var history = listOf<AgentMessage>(
            AgentMessage.System("rules"),
            AgentMessage.User("turn one"),
            AgentMessage.Assistant("earlier answer"),
            AgentMessage.User("goal"),
        )
        model.complete(ModelRequest(history, tools, "s"))
        for (step in 1..12) {
            history = history +
                AgentMessage.Assistant(null, listOf(ToolCall("id$step", "read"))) +
                AgentMessage.Tool("id$step", "read", "result $step")
            model.complete(ModelRequest(history, tools, "s"))
        }
        for (body in transport.bodies) {
            assertTrue("breakpoints must never exceed the provider cap", countCacheBreakpoints(body) <= MAX_CACHE_BREAKPOINTS)
        }
        // 工具循环中每一步都带尾部移动断点（恰好 4 个）。
        assertEquals(4, countCacheBreakpoints(transport.bodies.last()))
    }

    private fun encodeMessage(message: AgentMessage): String = when (message) {
        is AgentMessage.System -> "system:" + message.text
        is AgentMessage.User -> "user:" + message.text + message.images.joinToString("") { "|img:" + it.base64Data }
        is AgentMessage.Assistant -> "assistant:" + message.text.orEmpty() + message.calls.joinToString("") {
            "|call:" + it.id + ":" + it.name + ":" + it.arguments.entries.sortedBy { e -> e.key }.joinToString(",")
        }
        is AgentMessage.Tool -> "tool:" + message.callId + ":" + message.name + ":" + message.content +
            message.images.joinToString("") { "|img:" + it.base64Data }
    }

    private fun pct(ratio: Double): String = String.format("%.2f%%", ratio * 100)
}
