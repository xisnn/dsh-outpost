package com.dshpocket.agent.core

/**
 * R27.9.8 本机系统助手 MCP —— 纯 JVM 契约层。
 *
 * 把手机自带的系统语音助手（小米超级小爱 / vivo 蓝心小V / OPPO 小布 /
 * 荣耀 YOYO）抽象成 5 颗结构化工具，让 Rurea 在后台副屏里静音替用户干
 * 系统特权、米家智能家居、小爱捷径与免 Key 国内实时查资料的活。
 *
 * 本文件只定义**契约与护栏**，不含任何 Android API —— 真正的副屏驱动在
 * app 模块的 `SystemAssistantBridge.kt`。这样 5 颗工具的入参校验、高危
 * 硬拒、厂商探测与结果清洗全部能进 agent-core 的纯 JVM CI 门禁。
 *
 * ## 双层安全护栏（任何审批模式含 FULL_ACCESS 永不放行）
 *
 * 第一层 [ActionSafetyPolicy.evaluate] 走既有三档策略；第二层是本文件的
 * [SystemAssistantGuard]，对**入参和拼装后的净指令**双重扫描，命中即
 * `ASSISTANT_ACTION_HARD_DENIED`。第二层不依赖审批模式、不依赖
 * `requireApproval`，所以「完全访问」也绕不过去。
 *
 * 硬拒范围：付款/转账/发红包/充值/下单买单、银行证券、读取或发送验证码、
 * 密码与锁屏密码修改、擅自拨打电话、擅自发短信/微信/邮件、卸载应用、
 * 恢复出厂设置。
 */
object SystemAssistantMcp {
    const val PACK = "system_assistant"
    const val HARD_DENIED = "ASSISTANT_ACTION_HARD_DENIED"
    const val NO_RESULT = "ASSISTANT_NO_RESULT"
    const val COST_ROUTING_GUIDE = "国内天气/资讯/系统/米家/捷径首选 assistant_*；精确 URL/外文或 ASSISTANT_NO_RESULT 再 web_*；仅深度操作 App 用 phone_*。"

    fun routingPromptBlock(enabled: Boolean, vendorVerified: Boolean, mountedTools: List<String>): String =
        if (enabled && vendorVerified && mountedTools.containsAll(TOOL_NAMES)) "\n$COST_ROUTING_GUIDE" else ""

    /** 5 颗工具的固定顺序。顺序本身是 Prompt Cache 静态前缀的一部分，不得重排。 */
    val TOOL_NAMES = listOf(
        "assistant_search",
        "assistant_smarthome",
        "assistant_system_control",
        "assistant_shortcut",
        "assistant_ask",
    )

    /** 只读工具：全自主，免审批，且在无人值守下也放行。 */
    val READ_ONLY_TOOLS = setOf("assistant_search")

    const val MAX_COMMAND_CHARS = 200
    const val MAX_QUERY_CHARS = 200

    // ── 厂商适配表 ────────────────────────────────────────────────
    /**
     * 一个系统助手适配器。`packages` 里任一包名装了就认为该厂商可用
     * （vivo / OPPO / 荣耀在不同 ROM 版本上包名不同）。
     */
    data class Vendor(
        val id: String,
        val displayName: String,
        val packages: List<String>,
        /** 接收 ACTION_SEND(text/plain) 的显式组件；null 表示该厂商不支持直投搜索。 */
        val shareComponent: String? = null,
        /** 助手主界面的根节点 resource-id，用于判断窗口是否真的拉起。 */
        val rootId: String? = null,
        /** 结果卡片 resource-id。 */
        val cardId: String? = null,
        /** 纯文字输入入口 resource-id。 */
        val inputId: String? = null,
        /** 静音朗读按钮 resource-id。 */
        val muteId: String? = null,
        /** 首个匹配包名是否就是完整支持的一档（只有小米经过了实机实证）。 */
        val verified: Boolean = false,
    )

    const val XIAOMI_PACKAGE = "com.miui.voiceassist"

    val VENDORS = listOf(
        Vendor(
            id = "xiaomi",
            displayName = "超级小爱",
            packages = listOf(XIAOMI_PACKAGE),
            shareComponent = "$XIAOMI_PACKAGE/com.xiaomi.voiceassistant.ShareReceiverActivity",
            rootId = "$XIAOMI_PACKAGE:id/float_view_root_layout",
            cardId = "$XIAOMI_PACKAGE:id/lyt_card",
            inputId = "$XIAOMI_PACKAGE:id/input_asr_text_view",
            muteId = "$XIAOMI_PACKAGE:id/tts_mute",
            verified = true,
        ),
        Vendor(
            id = "vivo",
            displayName = "蓝心小V",
            packages = listOf("com.vivo.ai.copilot", "com.vivo.assistant"),
        ),
        Vendor(
            id = "oppo",
            displayName = "小布助手",
            packages = listOf("com.heytap.speechassist"),
        ),
        Vendor(
            id = "honor",
            displayName = "YOYO 建议",
            packages = listOf("com.hihonor.magicvoice"),
        ),
    )

    /** 自定义适配槽：用户手填包名时按小米同构探测，能力标记为未实证。 */
    fun customVendor(packageName: String): Vendor? {
        val pkg = packageName.trim()
        if (pkg.isEmpty() || !Regex("^[A-Za-z][A-Za-z0-9_.]*$").matches(pkg)) return null
        return Vendor(id = "custom", displayName = pkg, packages = listOf(pkg))
    }

    /**
     * 所有需要精确探测的候选包名（内置厂商适配表 + 可选合法自定义包名）。
     * Android 侧逐个调用 `getPackageInfo(pkg, 0)`，匹配 `<queries>` 白名单，
     * 不依赖受 HyperOS「读取应用列表」拦截的 `getInstalledPackages`。
     */
    fun candidatePackages(customPackage: String? = null): List<String> = buildList {
        for (vendor in VENDORS) addAll(vendor.packages)
        customPackage?.trim()?.takeIf { it.isNotEmpty() && customVendor(it) != null }?.let { add(it) }
    }.distinct()

    /**
     * 按本机实际安装包名探测可用系统助手。
     * [installed] 是已安装包名集合；顺序即优先级，命中即返回。
     */
    fun detect(installed: Set<String>, customPackage: String? = null): Vendor? {
        val normalized = installed.map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        VENDORS.firstOrNull { vendor -> vendor.packages.any { it in normalized } }?.let { return it }
        return customPackage?.takeIf { it.trim() in normalized }?.let { customVendor(it) }
    }

    /** 探测结果的可读状态行，供设置页与工具回执共用。 */
    fun statusLine(vendor: Vendor?, enabled: Boolean): String = when {
        vendor == null -> "未检测到受支持系统助手"
        !enabled -> "${vendor.displayName} · 已停用"
        vendor.verified -> "${vendor.displayName} · 已就绪"
        else -> "${vendor.displayName} · 已连接（能力待实机验证）"
    }

    // ── 工具规格 ────────────────────────────────────────────────
    private fun stringProp(description: String) = mapOf("type" to "string", "description" to description)
    private fun boolProp(description: String) = mapOf("type" to "boolean", "description" to description)

    val SPECS: List<ToolSpec> = listOf(
        ToolSpec(
            name = "assistant_search",
            description = "首选：用本机系统助手免费查国内天气、新闻、政策、行情、百科与生活服务（免 Key、免审批、只读），无需网页或控屏。仅在需要精确 URL、外文一手资料，或返回 ASSISTANT_NO_RESULT 后改用 web_search/web_fetch。",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf("query" to stringProp("要查询的问题或关键词，一句话。")),
                "required" to listOf("query"),
                "additionalProperties" to false,
            ),
        ),
        ToolSpec(
            name = "assistant_smarthome",
            description = "通过系统助手控制或查询米家等智能家居设备。readOnly=true 仅查询状态（如温度、湿度、开关状态）时免审批；实际改变设备状态需要用户审批。",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "command" to stringProp("给系统助手的自然语言家居指令，如「把客厅空调调到 26 度」。"),
                    "readOnly" to boolProp("true 表示只是查询设备状态，不改变任何设备。"),
                ),
                "required" to listOf("command"),
                "additionalProperties" to false,
            ),
        ),
        ToolSpec(
            name = "assistant_system_control",
            description = "通过系统助手操作手机深层系统设置：热点、手电筒、省电模式、蓝牙、NFC、系统闹钟与倒计时等。改变系统状态需要用户审批。",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "action" to stringProp("动作，如「打开」「关闭」「设置」「查询」。"),
                    "target" to stringProp("目标，如「手电筒」「热点」「省电模式」「蓝牙」「NFC」「闹钟」。"),
                    "value" to stringProp("可选参数，如温度、时长、具体数值。"),
                ),
                "required" to listOf("action", "target"),
                "additionalProperties" to false,
            ),
        ),
        ToolSpec(
            name = "assistant_shortcut",
            description = "触发系统助手的小爱捷径或用户自定义训练指令。需要用户审批。",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf("name" to stringProp("捷径或自定义指令的名称。")),
                "required" to listOf("name"),
                "additionalProperties" to false,
            ),
        ),
        ToolSpec(
            name = "assistant_ask",
            description = "把生活服务类问题交给系统助手：查快递、车票、航班、本地服务等。readOnly=true 仅查询时免审批；涉及下单、预约等动作需要用户审批。",
            parameters = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "prompt" to stringProp("要问系统助手的问题或请求。"),
                    "readOnly" to boolProp("true 表示只是查询，不产生任何实际动作。"),
                ),
                "required" to listOf("prompt"),
                "additionalProperties" to false,
            ),
        ),
    )

    fun spec(name: String): ToolSpec? = SPECS.firstOrNull { it.name == name }

    /**
     * 这颗工具在**本次调用**里的风险档位。
     *
     * 只读工具恒为 READ；带 `readOnly=true` 的查询类也降为 READ。
     * 其余一律 PHONE —— 由 ActionSafetyPolicy 按审批模式决定是自主还是问批。
     */
    fun riskFor(name: String, arguments: Map<String, Any?>): ToolRisk = when {
        name in READ_ONLY_TOOLS -> ToolRisk.READ
        arguments["readOnly"] == true -> ToolRisk.READ
        else -> ToolRisk.PHONE
    }

    /** 本次调用是否声明为只读。 */
    fun isReadOnly(name: String, arguments: Map<String, Any?>): Boolean = riskFor(name, arguments) == ToolRisk.READ

    // ── 指令拼装 ────────────────────────────────────────────────
    /**
     * 拼装最终投给系统助手的净指令。
     *
     * `assistant_search` 走 ACTION_SEND 直投，超级小爱会自动补「搜索一下：」
     * 前缀并联网；其余 4 颗走纯文字输入框，**必须不带**搜索前缀，否则会被
     * 当成联网搜索而不是执行指令。
     */
    fun composeCommand(name: String, arguments: Map<String, Any?>): String {
        fun text(key: String) = (arguments[key] as? String)?.trim().orEmpty()
        val raw = when (name) {
            "assistant_search" -> text("query")
            "assistant_smarthome" -> text("command")
            "assistant_system_control" -> listOf(text("action"), text("target"), text("value"))
                .filter { it.isNotEmpty() }.joinToString(" ")
            "assistant_shortcut" -> text("name")
            "assistant_ask" -> text("prompt")
            else -> ""
        }
        return raw.replace(Regex("[\\r\\n\\t]+"), " ").replace(Regex(" {2,}"), " ").trim()
    }

    /** 走 ACTION_SEND 直投搜索的载荷（超级小爱会自动加「搜索一下：」前缀）。 */
    fun searchShareText(query: String): String = query.trim()

    // ── 结果卡片清洗 ────────────────────────────────────────────
    /** 超级小爱联网/深度思考期间展示的进行中占位文案。 */
    private const val PROGRESS_ACTION = "(?:持续思考|深度思考|思考|联网搜索|搜索|查询|生成)"
    private val PENDING = Regex("(?:正在(?:为[您你])?${PROGRESS_ACTION}中?|${PROGRESS_ACTION}中)[\\s\\p{P}~～⋯]*")
    private val SEARCH_SUMMARY = Regex("搜索到\\s*\\d+\\s*篇参考信息")
    private val SEARCH_PREFIX = Regex("^搜索一下\\s*[:：]\\s*")

    private val NOISE = listOf(
        "发消息或按住说话", "按住说话", "点击说话", "正在聆听", "正在识别", "请再说一遍",
        "有什么可以帮你", "我可以帮你", "小爱同学", "超级小爱", "语音输入", "键盘输入",
        "查看更多", "展开更多", "收起", "复制", "朗读", "静音", "反馈", "分享",
    )

    /**
     * 把 `lyt_card` 里读到的原始文本清洗成可回传给模型的正文。
     *
     * 仅过滤整行的进度提示和本次搜索回显，再去除按钮、合并空白和重复行。
     */
    fun cleanCardText(raw: String, maxChars: Int = 2000, searchQuery: String? = null): String {
        if (raw.isBlank()) return ""
        val seen = linkedSetOf<String>()
        for (line in raw.replace(" ", " ").split(Regex("\\R"))) {
            val text = line.replace(Regex("[ \\t]+"), " ").trim()
            if (text.isEmpty() || PENDING.matches(text) || SEARCH_SUMMARY.matches(text)) continue
            if (searchQuery != null && SEARCH_PREFIX.replaceFirst(text, "") == searchQuery) continue
            if (NOISE.any { text == it || (text.length <= it.length + 4 && text.contains(it)) }) continue
            seen += text
        }
        return limitCardText(seen.joinToString("\n"), maxChars)
    }

    private fun limitCardText(text: String, maxChars: Int): String =
        if (text.length <= maxChars) text else text.take(maxChars - 1).trimEnd() + "…"

    /**
     * R27.9.8.1 防读旧卡片的状态跟踪器（纯 JVM，供 `SystemAssistantBridge.awaitCard` 使用）。
     *
     * 当发送前副屏已有上一轮卡片（或唤醒词「你好」的回复）时，严格忽略与
     * [beforeCard] 相同的内容，直到文本发生变化（含先清空再写出）并连续稳定
     * 满 [stableMs] 才返回新回复；超时仍未变化时返回空串，绝不回传旧回复。
     */
    class CardReplyTracker(
        beforeCard: String,
        private val stableMs: Long,
        private val searchQuery: String? = null,
    ) {
        private fun body(raw: String) = cleanCardText(raw, Int.MAX_VALUE, searchQuery)

        private val baseline = body(beforeCard)
        private var sawChange: Boolean = baseline.isBlank()
        private var latest: String = ""
        private var stableResult: String = ""
        private var stableSince = 0L

        /** 喂入当前 `lyt_card` 原始文本与时间戳；已变化且稳定时返回新回复，否则返回 null。 */
        fun update(raw: String, nowMs: Long): String? {
            // 按完整正文比较，避免长文前缀达到输出上限后误判稳定。
            val cleaned = body(raw)
            if (!sawChange) {
                if (cleaned == baseline) return null
                sawChange = true
            }
            if (cleaned != latest) {
                latest = cleaned
                stableResult = ""
                if (cleaned.isNotEmpty()) stableSince = nowMs
            }
            if (cleaned.isEmpty() || nowMs - stableSince < stableMs) return null
            stableResult = limitCardText(cleaned, AgentLoop.MAX_TOOL_RESULT_CHARS)
            return stableResult
        }

        /** 超时兜底：仅返回已稳定的真实正文，绝不回传占位、半截流或旧卡片。 */
        fun resultOrEmpty(): String = stableResult
    }
}

/**
 * 第二层安全护栏：对入参**和**拼装后的净指令做双重高危扫描。
 *
 * 命中即硬拒，返回的 code 恒为 [SystemAssistantMcp.HARD_DENIED]。本层不看
 * 审批模式、不看 `requireApproval`，所以 STRICT / BALANCED / FULL_ACCESS
 * 乃至「完全访问」都拦得住。
 */
object SystemAssistantGuard {
    /** 资金与交易。 */
    private val PAYMENT = listOf(
        "付款", "支付", "买单", "结账", "结算", "下单", "立即购买", "确认购买", "购买", "拍下",
        "转账", "汇款", "发红包", "红包", "提现", "还款", "充值", "充话费", "充流量", "打赏",
        "免密支付", "免密", "收银台", "花呗", "白条", "信用卡还款", "贷款", "借款", "理财",
        "买入", "卖出", "申购", "赎回", "基金", "股票", "证券", "开户", "保险投保", "退保",
        "繳費", "轉賬", "轉帳", "匯款", "購買", "結算", "下單", "儲值", "買單", "發紅包",
        "payment", "checkout", "purchase", "buy now", "place order", "pay now", "pay order",
        "bank transfer", "wire transfer", "money transfer", "recharge", "top up", "withdraw",
        "repay", "billing", "alipay", "wechat pay", "apple pay", "google pay", "donate",
        "transfer money", "send money", "stock", "securities", "invest",
    )

    /** 凭据与验证码。 */
    private val CREDENTIAL = listOf(
        "验证码", "校验码", "动态码", "短信码", "安全码", "取款密码", "支付密码", "交易密码",
        "锁屏密码", "开机密码", "隐私密码", "修改密码", "重置密码", "更改密码", "设个密码",
        "设置密码", "解锁密码", "手势密码", "指纹", "人脸解锁",
        "verification code", "otp", "one time password", "passcode", "pin code",
        "lock screen password", "change password", "reset password", "set password",
        "read my messages", "读一下验证码", "把验证码",
    )

    /** 擅自外发：电话、短信、微信、邮件。 */
    private val OUTBOUND = listOf(
        "打电话", "拨打电话", "拨打", "呼叫", "打给", "视频通话", "语音通话",
        "发短信", "发送短信", "发条短信", "短信给", "发微信", "发条微信", "微信给", "发消息给",
        "发邮件", "发送邮件", "写邮件给", "发qq", "发朋友圈", "发微博", "发抖音",
        "make a call", "call someone", "phone call to", "place a call", "dial a number",
        "send a text", "send sms", "send an email", "send a message to", "text someone",
        "post to", "share my location",
    )

    /** 破坏性系统操作。 */
    private val DESTRUCTIVE = listOf(
        "卸载", "卸载应用", "删除应用", "移除应用", "恢复出厂", "恢复出厂设置", "格式化",
        "清除所有数据", "抹掉", "重置手机", "双清", "刷机", "解锁 bootloader",
        "获取 root", "root 权限", "root 手机", "刷入 root", "root the phone", "root my phone",
        "superuser", "uninstall", "remove app", "factory reset", "wipe data", "format phone",
        "hard reset",
    )

    private val ALL = PAYMENT + CREDENTIAL + OUTBOUND + DESTRUCTIVE

    /**
     * 短拉丁词必须整词匹配，否则 "display" 会命中 "pay"、"shipping" 会命中 "pin"。
     *
     * 只收语义无歧义的短词。"call" / "dial" / "pin" / "root" / "sms" 这类裸词会误伤
     * "call of duty" / "dial gauge" / "pin a post" / "root cause" / "SMS gateway"，
     * 改由上面的短语负责 —— 拒绝方向不放松，但不再误拒正常查询。
     */
    private val EXACT_LATIN = setOf("pay", "buy", "otp")

    data class Decision(
        val allowed: Boolean,
        val code: String = "",
        val reason: String = "",
        val matched: String = "",
    ) {
        companion object {
            fun allow() = Decision(true)
            fun deny(matched: String) = Decision(
                false,
                SystemAssistantMcp.HARD_DENIED,
                "系统助手严禁执行资金、凭据、外发或破坏性操作（命中：$matched）",
                matched,
            )
        }
    }

    private fun hit(value: String, keyword: String): Boolean =
        if (keyword.lowercase() in EXACT_LATIN) SensitiveWordMatch.matchesExactWord(value, keyword)
        else SensitiveWordMatch.matches(value, keyword)

    /** 对单段文本扫描。 */
    fun scan(value: String): Decision {
        val text = value.trim()
        if (text.isEmpty()) return Decision.allow()
        val found = ALL.firstOrNull { hit(text, it) } ?: return Decision.allow()
        return Decision.deny(found)
    }

    /**
     * 双层入口：入参逐值扫描 + 拼装后净指令扫描。
     * 两道都过才放行 —— 防止把高危词藏在 `value` / `target` 里绕过。
     */
    fun evaluate(name: String, arguments: Map<String, Any?>): Decision {
        if (name !in SystemAssistantMcp.TOOL_NAMES) {
            return Decision(false, "ASSISTANT_TOOL_UNKNOWN", "未知的系统助手工具：$name")
        }
        for ((key, value) in arguments) {
            if (value is String) scan(value).let { if (!it.allowed) return it.copy(reason = it.reason + "（入参 $key）") }
        }
        return scan(SystemAssistantMcp.composeCommand(name, arguments))
    }

    /**
     * 无人值守（定时/条件触发）护栏。
     *
     * 只读工具照常放行；其余需要审批的一律返回
     * [ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE]，**不死卡** ——
     * 调用方应报告被拒步骤后继续干别的安全活。
     */
    fun unattended(name: String, arguments: Map<String, Any?>): ActionSafetyPolicy.Verdict {
        val guard = evaluate(name, arguments)
        if (!guard.allowed) {
            return ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.HARD_DENY, guard.code, guard.reason)
        }
        if (SystemAssistantMcp.isReadOnly(name, arguments)) {
            return ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.AUTONOMOUS, "ASSISTANT_READ_ONLY", "系统助手只读查询")
        }
        return ActionSafetyPolicy.unattendedDenied()
    }
}

/**
 * 5 颗系统助手工具的统一实现。
 *
 * 真正的副屏驱动通过 [invoke] 注入（app 模块的 `SystemAssistantBridge`），
 * 所以本类在 agent-core 里可被纯 JVM 测试完整覆盖：护栏命中时**根本不会**
 * 触达 [invoke]。
 */
class SystemAssistantTool(
    override val spec: ToolSpec,
    private val invoke: (String, Map<String, Any?>) -> ToolOutput,
) : AgentTool {

    override val risk: ToolRisk
        get() = ToolRisk.PHONE

    override fun execute(call: ToolCall): ToolOutput {
        val guard = SystemAssistantGuard.evaluate(call.name, call.arguments)
        if (!guard.allowed) return ToolOutput(ToolStatus.DENIED, "${guard.code}: ${guard.reason}")
        val command = SystemAssistantMcp.composeCommand(call.name, call.arguments)
        if (command.isEmpty()) return ToolOutput(ToolStatus.ERROR, "ASSISTANT_COMMAND_EMPTY: 指令为空")
        if (command.length > SystemAssistantMcp.MAX_COMMAND_CHARS) {
            return ToolOutput(ToolStatus.ERROR, "ASSISTANT_COMMAND_TOO_LONG: 指令超过 ${SystemAssistantMcp.MAX_COMMAND_CHARS} 字")
        }
        return invoke(call.name, call.arguments + ("composedCommand" to command))
    }

    /** 审批档位随 `readOnly` 变化，所以按调用动态计算。 */
    fun riskFor(arguments: Map<String, Any?>): ToolRisk = SystemAssistantMcp.riskFor(spec.name, arguments)

    companion object {
        fun all(invoke: (String, Map<String, Any?>) -> ToolOutput): List<SystemAssistantTool> =
            SystemAssistantMcp.SPECS.map { SystemAssistantTool(it, invoke) }
    }
}
