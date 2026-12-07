package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Pure JVM logic for Rurea R27.9.6 Floating Reply 2.0:
 * 1. Top-bar chat contact name extraction with strict noise filtering.
 * 2. Minimal, session-free 3-candidate reply prompt builder & structured JSON parser.
 * 3. Safe chat input node selector + never-auto-send safety gate.
 */
object ChatHeaderContactExtractor {
    data class HeaderNode(
        val text: String,
        val description: String = "",
        val className: String = "",
        val resourceId: String = "",
        val clickable: Boolean = false,
        val editable: Boolean = false,
        val isPassword: Boolean = false,
        val left: Int,
        val top: Int,
        val right: Int,
        val bottom: Int,
    ) {
        val width: Int get() = (right - left).coerceAtLeast(0)
        val height: Int get() = (bottom - top).coerceAtLeast(0)
        val centerX: Float get() = (left + right) / 2f
    }

    private val TIME_PATTERN = Regex("""^(?:上午|下午|凌晨|中午|晚上)?\s*\d{1,2}:\d{2}(?::\d{2})?$""")
    private val BATTERY_OR_COUNT = Regex("""^(?:\d{1,3}%|\d+\+?|[(\[（]\d+\+?[)\]）]|\d+\s*条未读|\d+\s*人)$""")
    private val NETWORK_STATUS = Regex(
        """^(?:5g|4g|3g|2g|lte|hd|volte|wifi|wi-fi|wlan|vpn|nfc|蓝牙|静音|飞行模式|免打扰|定位|电量|信号|充电中)$""",
        RegexOption.IGNORE_CASE,
    )
    private val CHROME_NOISE = setOf(
        "返回",
        "后退",
        "上一页",
        "关闭",
        "取消",
        "更多",
        "菜单",
        "设置",
        "搜索",
        "查找",
        "语音",
        "视频",
        "通话",
        "语音通话",
        "视频通话",
        "聊天信息",
        "群信息",
        "更多信息",
        "详情",
        "消息",
        "聊天",
        "通讯录",
        "联系人",
        "发现",
        "我",
        "微信",
        "qq",
        "飞书",
        "钉钉",
        "短信",
        "信息",
        "企业微信",
        "back",
        "close",
        "more",
        "menu",
        "search",
        "settings",
        "call",
        "video",
        "info",
        "chat info",
        "more options",
    )
    private val STATUS_SUBTITLE = Regex(
        """^(?:对方正在输入.*|正在输入.*|输入中.*|在线|手机在线|电脑在线|离线|刚刚在线|活跃.*|online|typing.*|last seen.*|wifi在线|5g在线|4g在线)$""",
        RegexOption.IGNORE_CASE,
    )
    private val TRAILING_STATUS = Regex("""\s*[·|•\-—]\s*(?:在线|离线|手机在线|电脑在线|输入中|对方正在输入.*)$""")
    private val TITLE_ID_HINTS = listOf("title", "name", "nick", "header", "contact", "chat_name", "toolbar", "action_bar")
    private val NOISE_ID_HINTS = listOf("back", "return", "more", "menu", "search", "close", "call", "video", "badge", "unread", "status", "time", "clock", "battery")

    fun extract(
        nodes: List<HeaderNode>,
        screenWidth: Int,
        screenHeight: Int,
        appLabel: String? = null,
    ): String? {
        if (nodes.isEmpty() || screenWidth <= 0 || screenHeight <= 0) return null
        val maxTop = (screenHeight * 0.16f).toInt().coerceAtLeast(180)
        val maxBottom = (screenHeight * 0.22f).toInt().coerceAtLeast(240)
        val normalizedAppLabel = appLabel?.trim()?.lowercase().orEmpty()

        data class Scored(val name: String, val score: Int, val top: Int)

        val candidates = mutableListOf<Scored>()
        for (node in nodes) {
            if (node.editable || node.isPassword) continue
            if (node.width <= 0 || node.height <= 0) continue
            if (node.top < 0 || node.top > maxTop || node.bottom > maxBottom) continue

            val rid = node.resourceId.lowercase()
            if (NOISE_ID_HINTS.any { it in rid } && TITLE_ID_HINTS.none { it in rid }) continue

            val rawText = node.text.trim().ifBlank { node.description.trim() }
            val cleaned = cleanCandidate(rawText, normalizedAppLabel) ?: continue

            var score = 0
            if (TITLE_ID_HINTS.any { it in rid }) score += 50
            if (node.text.isNotBlank()) score += 20
            if (node.className.endsWith("TextView")) score += 10
            if (!node.clickable) score += 8
            val centerRatio = node.centerX / screenWidth.toFloat()
            if (centerRatio in 0.18f..0.82f) score += 25
            if (centerRatio in 0.30f..0.70f) score += 10
            // Ignore very top status-bar sliver (< 2.5% screen height) unless it has an explicit title id.
            if (node.top < (screenHeight * 0.025f).toInt() && TITLE_ID_HINTS.none { it in rid }) score -= 35
            if (cleaned.length in 2..14) score += 12 else if (cleaned.length == 1) score += 4
            if (node.height >= 28) score += 6

            if (score > 10) {
                candidates += Scored(cleaned, score, node.top)
            }
        }
        return candidates
            .sortedWith(compareByDescending<Scored> { it.score }.thenBy { it.top })
            .firstOrNull()
            ?.name
    }

    internal fun cleanCandidate(raw: String, normalizedAppLabel: String = ""): String? {
        if (raw.isBlank()) return null
        val firstLine = raw.lineSequence().firstOrNull()?.trim().orEmpty()
        if (firstLine.isBlank()) return null
        val withoutStatus = TRAILING_STATUS.replace(firstLine, "").trim()
        val clean = PeopleContextPolicy.normalizeName(withoutStatus)
        if (clean.isBlank() || clean.length > PeopleContextPolicy.MAX_NAME_LEN) return null
        val lower = clean.lowercase()
        if (lower == normalizedAppLabel && normalizedAppLabel.isNotEmpty()) return null
        if (lower in CHROME_NOISE) return null
        if (TIME_PATTERN.matches(clean)) return null
        if (BATTERY_OR_COUNT.matches(clean)) return null
        if (NETWORK_STATUS.matches(clean)) return null
        if (STATUS_SUBTITLE.matches(clean)) return null
        if (clean.all { !it.isLetterOrDigit() && it.code < 0x4E00 }) return null
        if (PeopleContextPolicy.containsSensitiveFact(clean)) return null
        return clean
    }
}

data class ReplyCandidate(
    val tone: String,
    val text: String,
)

data class FloatingReplyResult(
    val candidates: List<ReplyCandidate>,
    val factSummary: String? = null,
    val observedStyle: String? = null,
    val observedQuotes: List<String> = emptyList(),
)

/**
 * Builds ultra-lightweight, session-isolated reply requests and parses the
 * structured 3-option JSON response with safe fallback.
 */
object FloatingReplyPrompt {
    const val TARGET_COUNT = 3
    private val DEFAULT_TONES = listOf("温和", "干脆", "轻松")
    private val json = Json { ignoreUnknownKeys = true }
    private val CODE_FENCE = Regex("""```(?:json)?\s*([\s\S]*?)```""", RegexOption.IGNORE_CASE)
    private val NUMBERED_LINE = Regex("""^\s*(?:\d+|[①②③])[.、)\s]+(.+)$""")
    private val INLINE_TONE = Regex("""^(?:[\[【(（]([^\]】)）]{1,8})[\]】)）]\s*[:：\-—]?\s*|([^\s:：]{1,6})\s*[:：]\s*)(.+)$""")

    private const val SYSTEM_PROMPT =
        "你是用户的随身聊天拟回复助手。根据对方发来的聊天截图/摘要和给定的单个对象信息，直接拟出 3 条不同语气的中文回复供用户 3 选 1。\n" +
            "要求：\n" +
            "1. 严格输出单个 JSON 对象，不要输出任何额外解释或 Markdown：\n" +
            "{\"candidates\":[{\"tone\":\"温和\",\"text\":\"...\"},{\"tone\":\"干脆\",\"text\":\"...\"},{\"tone\":\"轻松\",\"text\":\"...\"}],\"factSummary\":\"...\",\"observedStyle\":\"\",\"observedQuotes\":[]}\n" +
            "2. candidates 必须恰好 3 条，语气明显区分（tone 为 2-4 字短标签，如 温和/干脆/轻松/礼貌/关心/婉拒），text 直接是可发送的口语化中文消息，不带引号和前缀。\n" +
            "3. 严格贴合给定对象关系、口吻偏好与前情要点；严禁混入未提及的其他联系人信息。\n" +
            "4. factSummary 用 1 句简短非敏感中文概括本轮新话题（≤40字），若无值得记住的新前情或涉及密码/验证码/银行卡/付款金额/手机号等敏感信息，必须留空字符串 \"\"。\n" +
            "5. 优先遵循【我的通用回话画像】，再叠加当前联系人的专属风格，最后对齐本次截屏右侧我方真实气泡的句长、标点和口头禅；严禁套用其他联系人的风格，严格去除「好的呢」「非常乐意为您效劳」等 AI 腔。\n" +
            "6. observedStyle 用 1 句（≤80字）概括右侧我方历史气泡的用词、断句、语气特征；observedQuotes 最多 2 条右侧我方真实短表达。只观察右侧我方气泡，不模仿对方；无可靠观察或含敏感信息时分别留空，绝不编造。"

    fun buildRequest(
        person: PersonContextRecord?,
        fallbackContactName: String?,
        screenSummaries: List<String>,
        images: List<ModelImagePart>,
        regenerateSeed: Int = 0,
        selfStyleProfile: String = "",
        temporaryRelationship: String? = null,
    ): ModelRequest {
        val parts = mutableListOf<String>()
        val safeSelfStyle = PeopleContextPolicy.sanitizeSelfStyle(selfStyleProfile).orEmpty()
        if (safeSelfStyle.isNotBlank()) {
            parts += "【我的通用回话画像】\n$safeSelfStyle"
        } else {
            parts += "【我的通用回话画像】\n尚未建立；请以本次截屏右侧我方真实气泡为准，使用自然、简洁、不奉承的口语。"
        }
        val temporaryPerson = temporaryRelationship?.trim()?.takeIf { it.isNotBlank() }?.let { relationship ->
            PersonContextRecord(
                id = "temporary-relationship",
                displayName = person?.displayName ?: PeopleContextPolicy.normalizeName(fallbackContactName.orEmpty()).ifBlank { "当前联系人" },
                relationship = relationship.take(PeopleContextPolicy.MAX_RELATIONSHIP_LEN),
                styleSummary = person?.styleSummary.orEmpty(),
            )
        }
        val isolatedCard = if (temporaryPerson != null) {
            PeopleContextPolicy.buildIsolatedPromptCard(temporaryPerson)
        } else {
            PeopleContextPolicy.buildIsolatedPromptCard(person)
        }
        if (isolatedCard.isNotBlank()) {
            parts += "【该联系人独立上下文】\n$isolatedCard"
        } else if (!fallbackContactName.isNullOrBlank()) {
            parts += "【识别到的聊天对象】\n当前聊天对象：${PeopleContextPolicy.normalizeName(fallbackContactName)}（尚未设定关系）"
        } else {
            parts += "【聊天对象】\n未指定对象（请给出自然通用回复）"
        }
        val mergedSummary = screenSummaries
            .map(String::trim)
            .filter(String::isNotBlank)
            .joinToString("\n---\n")
            .take(2400)
        if (mergedSummary.isNotBlank()) {
            parts += "【本次截屏文字摘要】\n$mergedSummary"
        }
        if (regenerateSeed > 0) {
            parts += "【换一批】\n请换一批表达角度与措辞，避免与前面版本重复（第 ${regenerateSeed + 1} 批）。"
        }
        parts += "请结合以上信息与附图，直接输出 JSON 格式的 3 条候选回复。"
        return ModelRequest(
            messages = listOf(
                AgentMessage.System(SYSTEM_PROMPT),
                AgentMessage.User(
                    text = parts.joinToString("\n\n"),
                    images = images.take(3),
                ),
            ),
            tools = emptyList(),
            // Never attach any main conversation sessionId so prompt caches remain untouched.
            sessionId = null,
        )
    }

    fun parse(rawText: String?): FloatingReplyResult? {
        if (rawText.isNullOrBlank()) return null
        val trimmed = rawText.trim()
        val candidatesFromJson = parseJsonObject(trimmed)
        if (candidatesFromJson != null && candidatesFromJson.candidates.isNotEmpty()) {
            return candidatesFromJson
        }
        return parseFallbackLines(trimmed)
    }

    private fun parseJsonObject(raw: String): FloatingReplyResult? {
        val unwrapped = CODE_FENCE.find(raw)?.groupValues?.getOrNull(1)?.trim() ?: raw
        val start = unwrapped.indexOf('{')
        val end = unwrapped.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        val slice = unwrapped.substring(start, end + 1)
        val root = runCatching { json.parseToJsonElement(slice).jsonObject }.getOrNull() ?: return null
        val array = (root["candidates"] ?: root["replies"] ?: root["options"]) as? JsonArray ?: return null
        val parsed = mutableListOf<ReplyCandidate>()
        val seenTexts = LinkedHashSet<String>()
        for (item in array) {
            val idx = parsed.size
            val fallbackTone = DEFAULT_TONES.getOrElse(idx) { "回复${idx + 1}" }
            val candidate = when (item) {
                is JsonObject -> {
                    val tone = item["tone"]?.jsonPrimitive?.contentOrNull?.trim()
                        ?.takeIf { it.isNotEmpty() }?.take(6) ?: fallbackTone
                    val text = cleanReplyText(
                        item["text"]?.jsonPrimitive?.contentOrNull
                            ?: item["reply"]?.jsonPrimitive?.contentOrNull
                            ?: item["content"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    )
                    if (text.isBlank()) null else ReplyCandidate(tone, text)
                }
                else -> {
                    val text = cleanReplyText(item.jsonPrimitive.contentOrNull.orEmpty())
                    if (text.isBlank()) null else ReplyCandidate(fallbackTone, text)
                }
            }
            if (candidate != null && seenTexts.add(candidate.text)) {
                parsed += candidate
                if (parsed.size >= TARGET_COUNT) break
            }
        }
        if (parsed.isEmpty()) return null
        val rawFact = root["factSummary"]?.jsonPrimitive?.contentOrNull
            ?: root["summary"]?.jsonPrimitive?.contentOrNull
        val safeFact = PeopleContextPolicy.sanitizeFact(rawFact)
        val observation = PeopleContextPolicy.sanitizeStyleObservation(
            StyleObservation(
                styleHint = root["observedStyle"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                samplePhrases = (root["observedQuotes"] as? JsonArray)
                    ?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty(),
            ),
        )
        return FloatingReplyResult(
            candidates = parsed,
            factSummary = safeFact,
            observedStyle = observation?.styleHint,
            observedQuotes = observation?.samplePhrases.orEmpty(),
        )
    }

    private fun parseFallbackLines(raw: String): FloatingReplyResult? {
        val parsed = mutableListOf<ReplyCandidate>()
        val seen = LinkedHashSet<String>()
        for (line in raw.lineSequence()) {
            val cleanedLine = line.trim()
            if (cleanedLine.isEmpty() || cleanedLine.startsWith("```") || cleanedLine == "{" || cleanedLine == "}") continue
            val numbered = NUMBERED_LINE.matchEntire(cleanedLine)?.groupValues?.getOrNull(1)?.trim() ?: continue
            val toneMatch = INLINE_TONE.matchEntire(numbered)
            val defaultTone = DEFAULT_TONES.getOrElse(parsed.size) { "回复${parsed.size + 1}" }
            val tone = (toneMatch?.groupValues?.getOrNull(1)?.ifBlank { null }
                ?: toneMatch?.groupValues?.getOrNull(2)?.ifBlank { null }
                ?: defaultTone).trim().take(6)
            val body = cleanReplyText(toneMatch?.groupValues?.getOrNull(3) ?: numbered)
            if (body.isNotBlank() && seen.add(body)) {
                parsed += ReplyCandidate(tone, body)
                if (parsed.size >= TARGET_COUNT) break
            }
        }
        return if (parsed.isEmpty()) null else FloatingReplyResult(candidates = parsed, factSummary = null)
    }

    private fun cleanReplyText(raw: String): String {
        var text = raw.trim()
        if ((text.startsWith("“") && text.endsWith("”")) || (text.startsWith("\"") && text.endsWith("\""))) {
            text = text.substring(1, text.length - 1).trim()
        }
        return text.take(500)
    }
}

/**
 * Pure JVM safety gate for direct chat input filling (Delivery 3).
 *
 * Absolute invariants:
 * - Never writes to password fields, masked fields, payment targets, search boxes,
 *   URL bars, payment/bank apps, blocked apps, or Rurea's own UI.
 * - Never automatically clicks any Send button ([ALLOW_AUTO_SEND] is permanently false).
 */
object SafeChatInputPolicy {
    /** Hard compile-time invariant: floating reply must NEVER auto-click Send. */
    const val ALLOW_AUTO_SEND = false

    enum class FillSafetyBlock {
        OWN_APP,
        SCREEN_LOCKED,
        PAYMENT_OR_SENSITIVE_APP,
        BLOCKED_APP,
        SENSITIVE_WINDOW,
    }

    data class EditableNodeCandidate(
        val id: String,
        val text: String = "",
        val description: String = "",
        val hintText: String = "",
        val className: String = "",
        val resourceId: String = "",
        val editable: Boolean,
        val enabled: Boolean,
        val visible: Boolean,
        val focused: Boolean = false,
        val isPassword: Boolean = false,
        val masked: Boolean = false,
        val paymentTarget: Boolean = false,
        val left: Int = 0,
        val top: Int = 0,
        val right: Int = 0,
        val bottom: Int = 0,
    ) {
        val width: Int get() = (right - left).coerceAtLeast(0)
        val height: Int get() = (bottom - top).coerceAtLeast(0)
    }

    private val SENSITIVE_FIELD_KEYWORDS = Regex(
        """password|passwd|pwd|pin|otp|verify|verification|captcha|cvv|cvc|card_?no|bank_?card|pay_?pwd|amount|money|密码|口令|验证码|校验码|银行卡|卡号|支付|金额|身份证""",
        RegexOption.IGNORE_CASE,
    )
    private val SEARCH_OR_URL_KEYWORDS = Regex(
        """search|query|find|url_bar|address_bar|omnibox|搜索|查找|搜一搜|搜点什么|输入网址|网址""",
        RegexOption.IGNORE_CASE,
    )
    private val CHAT_INPUT_HINTS = Regex(
        """chat|msg|message|reply|composer|input|send_text|talk|发消息|说点什么|回复|输入消息|发信息""",
        RegexOption.IGNORE_CASE,
    )

    fun evaluateWindow(
        foregroundPackage: String?,
        ownPackage: String,
        appAllowed: Boolean,
        paymentOrSensitivePackage: Boolean,
        screenLocked: Boolean,
        windowSensitive: Boolean,
    ): FillSafetyBlock? = when {
        foregroundPackage.isNullOrBlank() || foregroundPackage == ownPackage -> FillSafetyBlock.OWN_APP
        screenLocked -> FillSafetyBlock.SCREEN_LOCKED
        paymentOrSensitivePackage || AppCatalog.isPaymentRestricted(foregroundPackage) -> FillSafetyBlock.PAYMENT_OR_SENSITIVE_APP
        !appAllowed -> FillSafetyBlock.BLOCKED_APP
        windowSensitive -> FillSafetyBlock.SENSITIVE_WINDOW
        else -> null
    }

    fun isSafeChatInput(node: EditableNodeCandidate, screenHeight: Int): Boolean {
        if (!node.editable || !node.enabled || !node.visible) return false
        if (node.isPassword || node.masked || node.paymentTarget) return false
        if (node.width <= 0 || node.height <= 0) return false

        val metadata = listOf(node.hintText, node.description, node.resourceId, node.className).joinToString(" ")
        if (SENSITIVE_FIELD_KEYWORDS.containsMatchIn(metadata)) return false
        if (SEARCH_OR_URL_KEYWORDS.containsMatchIn(metadata)) return false
        if (node.className.contains("SearchView", ignoreCase = true)) return false

        if (screenHeight > 0) {
            // Top bar fields (top 28%) are search/title/filter fields, never a bottom chat composer.
            if (node.bottom <= (screenHeight * 0.28f).toInt()) return false
            // Chat inputs live in the lower half (or mid-lower when IME is visible).
            if (node.bottom < (screenHeight * 0.38f).toInt()) return false
        }
        return true
    }

    fun selectSafeChatInput(
        nodes: List<EditableNodeCandidate>,
        screenHeight: Int,
    ): EditableNodeCandidate? {
        val safe = nodes.filter { isSafeChatInput(it, screenHeight) }
        if (safe.isEmpty()) return null
        return safe.maxByOrNull { node ->
            var score = node.bottom
            if (node.focused) score += 200
            val meta = listOf(node.hintText, node.description, node.resourceId).joinToString(" ")
            if (CHAT_INPUT_HINTS.containsMatchIn(meta)) score += 300
            score += (node.width / 8).coerceAtMost(150)
            score
        }
    }
}
