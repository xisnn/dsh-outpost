package com.dshpocket.agent.core

/**
 * Rurea C2/R16 three-tier product safety policy (pure JVM, covered by CI tests):
 *  1. HARD_DENY (no approval channel, in EVERY mode): payment and financial
 *     actions/apps, password fields, and writes against Rurea's own UI.
 *  2. AUTONOMOUS: information gathering (read tools, scroll, nav keys, opening
 *     non-sensitive non-payment apps), ordinary verified browsing in BALANCED
 *     (the product default), and near-full autonomy in FULL_ACCESS.
 *  3. REQUIRE_APPROVAL: everything else, fail-closed. STRICT confirms each step.
 */
object ActionSafetyPolicy {
    enum class Tier {
        HARD_DENY,
        REQUIRE_APPROVAL,
        AUTONOMOUS,
    }

    enum class ApprovalMode {
        STRICT,
        BALANCED,
        FULL_ACCESS,
        ;

        companion object {
            fun fromWire(value: String?): ApprovalMode = when (value?.trim()?.lowercase()) {
                "balanced" -> BALANCED
                "full_access" -> FULL_ACCESS
                else -> STRICT
            }
        }
    }

    data class Verdict(
        val tier: Tier,
        val code: String,
        val reason: String,
    )

    data class ActionContext(
        val toolName: String,
        val risk: ToolRisk,
        val arguments: Map<String, Any?> = emptyMap(),
        val targetPackage: String? = null,
        val screenPackage: String? = null,
        val targetText: String? = null,
        val targetDescription: String? = null,
        val screenSensitiveReason: String? = null,
        val sensitivePackage: Boolean = false,
        val approvalMode: ApprovalMode = ApprovalMode.STRICT,
        val targetResolved: Boolean = false,
        val targetClassName: String? = null,
        val targetHintText: String? = null,
        val targetResourceId: String? = null,
        val targetClickable: Boolean = false,
        val targetEditable: Boolean = false,
        val targetPassword: Boolean = false,
        val screenSensitive: Boolean = false,
        val sensitiveScreenPackage: Boolean = false,
        val targetTextIsHint: Boolean = false,
        val targetBrowsingContent: Boolean = false,
        val shortcutValidated: Boolean = false,
        val targetInstalled: Boolean = false,
        val allowWeChatFileTransfer: Boolean = false,
        val weChatFileTransfer: WeChatFileTransfer.Confirmation? = null,
        val explorePackage: String? = null,
        val targetCheckable: Boolean = false,
        val screenVerified: Boolean = false,
        val selfScreen: Boolean = false,
        val blockedPackages: Set<String> = emptySet(),
        val unattended: Boolean = false,
        /** R27.13: a numeric keypad is on screen right now. */
        /** R27.13: this run is read-only research, so outward and irreversible actions are denied outright. */
        val readOnlyRun: Boolean = false,
        val screenKeypadPresent: Boolean = false,
    )

    const val UNATTENDED_APPROVAL_UNAVAILABLE = "UNATTENDED_APPROVAL_UNAVAILABLE"

    fun unattendedDenied() = Verdict(Tier.HARD_DENY, UNATTENDED_APPROVAL_UNAVAILABLE,
        "scheduled runs cannot request approval or handoff. Report the refused step and continue with safe work")

    private val UNATTENDED_LOCAL_TOOLS = setOf("workspace_write", "workspace_append")
    private val UNATTENDED_NAVIGATION_TOOLS = setOf("phone_open", "phone_scroll", "phone_key")

    // Dedicated payment/banking apps only; general messaging/shopping apps
    // (such as WeChat or Taobao) allow browsing and are guarded at element/screen level.
    private val PAYMENT_PACKAGES = setOf(
        "com.eg.android.AlipayGphone",
        "com.unionpay",
        "com.google.android.apps.walletnfcrel",
        "com.google.android.apps.nbu.paisa.user",
        "com.paypal.android.p2pmobile",
        "com.icbc",
        "com.ccb.longzhifu",
        "com.chinamworld.main",
        "com.android.bankabc",
        "com.chinamworld.bocmbci",
        "cmb.pb",
        "com.pingan.paces.ccms",
        "com.bankcomm.Bankcomm",
        "com.boc.bocsoft.mobile.bocmobile",
        "com.psbc.mobilebank",
        "com.venmo",
        "com.squareup.cash",
    )

    private val PAYMENT_PREFIX_KEYWORDS = listOf(
        "支付", "付款", "立即支付", "确认支付", "去付款", "去结算", "结算", "下单",
        "立即购买", "确认购买", "购买", "充值", "转账", "汇款", "发红包", "红包",
        "打赏", "买单", "免密", "提现", "还款", "收银台", "钱包付款", "花呗", "白条",
        "轉帳", "轉賬", "匯款", "購買", "結算", "下單", "儲值", "購物結帳", "繳費", "買單",
        "payment", "checkout", "purchase", "buy now", "place order", "pay now",
        "pay order", "bank transfer", "wire transfer", "money transfer", "donate",
        "recharge", "top up", "withdraw", "repay", "billing", "alipay",
        "wechat pay", "apple pay", "google pay",
    )

    private val PAYMENT_EXACT_LATIN_KEYWORDS = listOf("pay", "buy")

    private val OUTWARD_KEYWORDS = listOf(
        "发送", "发出", "发布", "发表", "提交", "分享", "转发", "评论", "回复",
        "發送", "發出", "發布", "發佈", "發表", "發文", "发文", "公开", "公開", "外发", "外發",
        "呼叫", "拨打", "删除", "卸载", "退出登录", "授权", "同意并继续",
        "send", "post", "publish", "submit", "share", "forward", "reply",
        "delete", "uninstall", "authorize",
    )

    private val BALANCED_TAP_RISK_KEYWORDS = listOf(
        "确认", "确定", "同意", "允许", "立即", "继续", "开通", "订阅", "关注", "取关", "拉黑", "举报", "注销",
        "解绑", "绑定", "清空", "重置", "购物车", "领券", "预约", "报名", "登录", "登入", "注册", "验证码",
        "取消订单", "保存", "修改", "启用", "停用", "安装", "下载", "点赞", "收藏", "兑换", "发消息",
        "ok", "yes", "confirm", "continue", "allow", "accept", "agree", "grant", "permission", "subscribe", "unsubscribe", "subscription",
        "follow", "unfollow", "block", "report", "logout", "log out", "sign out", "login", "log in", "sign in",
        "sign up", "register", "add to cart", "order", "book", "reserve", "apply", "reset", "clear", "remove",
        "call", "dial", "save", "edit", "update", "change", "enable", "disable", "install", "download", "redeem",
        "like", "favorite", "comment", "commenting", "message", "sending", "posting", "sharing", "authorization",
        "deletion", "repost", "resend", "retweet", "reshare", "checkout", "reporting", "forwarding",
    ) + OUTWARD_KEYWORDS
    private val BROWSE_LABELS = listOf(
        "跳过", "关闭", "首页", "推荐", "返回", "展开", "收起", "分类", "发现", "详情", "下一页", "上一页",
        "skip", "dismiss", "close", "home", "back", "expand", "collapse", "browse", "discover", "explore",
        "recommendations", "details", "categories", "next page", "previous page",
    )
    private val NON_SEARCH_KEYWORDS = listOf(
        "聊天", "消息", "评论", "留言", "回复", "发帖", "登录", "注册", "密码", "验证码", "手机号", "邮箱",
        "账号", "账户", "地址", "订单号", "表单", "chat", "comment", "comments", "message", "messages", "reply", "compose", "post",
        "login", "log in", "sign in", "register", "password", "passcode", "pin", "otp", "verification",
        "phone", "mobile number", "email", "account", "address", "form", "username", "order number", "url", "omnibox", "网址",
    )
    private val SEARCH_KEYWORDS = listOf(
        "搜索", "搜一下", "搜一搜", "搜寻", "查找", "查一查", "找一找", "search", "query", "searchview", "searchbar", "searchbox",
    )
    private val SHORT_SEARCH_HINT = Regex("^(?:找|查)(?:$|[\\s\\p{P}]|商品|内容|资料|产品)")
    private val CAMEL_CASE = Regex("(?<=[a-z0-9])(?=[A-Z])")
    private val NON_WORD = Regex("[^\\p{L}\\p{N}]+")
    private val LINE_BREAK = Regex("\\R")

    private val DRAFT_LABELS = setOf("存草稿", "保存草稿", "存为草稿", "存為草稿", "儲存草稿", "save draft")
    private val DRAFT_TRADE_WORDS = listOf("交易", "付款", "購買", "購物", "轉帳", "轉賬", "結算", "下單", "transaction", "trade", "order")
    private val PUBLICATION_LABELS = listOf("发送", "发出", "发布", "发表", "發送", "發出", "發布", "發佈", "發表",
        "發文", "发文", "公开", "公開", "外发", "外發", "send", "sending", "post", "posting", "publish", "publishing", "repost")
    private val OFFICE_CREATE_TOOLS = setOf("doc_create_word", "doc_create_excel", "doc_create_ppt")
    private val DOCUMENT_VERSION_TOOLS = setOf("doc_edit_word", "doc_edit_excel", "doc_edit_ppt", "doc_create_pdf")

    fun createsWorkspaceDocument(toolName: String): Boolean = toolName in OFFICE_CREATE_TOOLS || toolName in DOCUMENT_VERSION_TOOLS
    private val NAV_KEYS = setOf("back", "home", "recents")
    private val INTERACTION_TOOLS = setOf("phone_tap", "phone_tap_xy", "phone_type", "phone_gesture")
    private val OUTBOUND_SHARE_TOOLS = setOf("phone_share", "phone_share_file", "workspace_export_public", "workspace_export_media")
    private val FULL_ACCESS_AUTONOMOUS_TOOLS = INTERACTION_TOOLS + OUTBOUND_SHARE_TOOLS + setOf(
        "phone_open_url", "workspace_write", "workspace_append", "phone_clipboard_write", "phone_remind", "memory_save",
    )
    val EXPLORE_READ_ONLY_TOOLS = setOf(
        "phone_open", "phone_screen", "phone_screenshot", "phone_tap", "phone_scroll", "phone_key",
        "app_playbook_get", "app_playbook_save",
    )
    const val EXPLORE_WRITE_DENIED = "EXPLORE_WRITE_DENIED"
    private val exploreWriteLabels = BALANCED_TAP_RISK_KEYWORDS + listOf(
        "赞", "喜欢", "加购", "加入购物车", "购买", "付款", "充值", "删除", "卸载", "退出", "授权",
        "同意", "允许", "拒绝", "提交", "呼叫", "外发", "发布", "回复", "私信", "转发", "写笔记", "发动态",
        "写评论", "写评价", "通知权限", "对话", "去使用", "领券", "添加", "邀请", "修改", "订单", "确认",
        "不允许", "不同意", "取消关注", "一键三连", "投币", "打赏", "兑换", "启用", "关闭权限", "去设置",
        "buy", "purchase", "recharge", "delete", "uninstall", "submit", "authorize", "deny", "reply",
        "send", "publish", "share", "post", "cart", "opt in", "opt out", "add", "invite", "join", "review",
        "thumb up", "thumbs up", "thumbup", "upvote", "downvote", "star", "collect", "bookmark", "compose", "vote",
    )
    private val exploreNavigationLabels = Regex(
        "^(?:首页|主页|发现|探索|推荐|热门|热榜|频道|分区|分类|列表|详情|全部|图文|视频|同城|附近|搜索|" +
            "返回|上一页|下一页|展开|收起|跳过(?:广告)?|关闭(?:广告|弹窗|提示)?|稍后再说|" +
            "home|discover|explore|recommendations|recommended|trending|categories|category|channels|details|" +
            "browse|all|videos|nearby|search|back|next page|previous page|expand|collapse|skip|skip ad|close|dismiss)$",
        RegexOption.IGNORE_CASE,
    )
    private val exploreNavigationIds = Regex("^(?:nav|tab|navigation|bottom nav) (.+)$")
    private val BALANCED_LOCAL_TOOLS = setOf("workspace_write", "workspace_append", "phone_clipboard_write", "phone_remind", "memory_save")
    const val WECHAT_FILE_TRANSFER_AUTONOMOUS = "WECHAT_FILE_TRANSFER_AUTONOMOUS"

    fun isPaymentPackage(packageName: String?): Boolean {
        val pkg = packageName?.trim()?.takeIf { it.isNotEmpty() } ?: return false
        return PAYMENT_PACKAGES.any { known ->
            pkg.equals(known, ignoreCase = true) || pkg.startsWith("$known.", ignoreCase = true)
        }
    }

    fun isPaymentText(value: String?): Boolean {
        if (value.isNullOrBlank()) return false
        return SensitiveWordMatch.anySensitive(value, PAYMENT_PREFIX_KEYWORDS) ||
            PAYMENT_EXACT_LATIN_KEYWORDS.any { SensitiveWordMatch.matchesExactWord(value, it) }
    }

    fun isOutwardText(value: String?): Boolean {
        if (value.isNullOrBlank()) return false
        return SensitiveWordMatch.anySensitive(value, OUTWARD_KEYWORDS)
    }

    private fun normalizeTarget(value: String): String =
        NON_WORD.replace(CAMEL_CASE.replace(value, " "), " ").trim()

    private fun ActionContext.semanticLabels(): List<String> =
        listOfNotNull(targetText, targetDescription, targetHintText, targetResourceId).filter { it.isNotBlank() }

    private fun matchesWord(value: String, keywords: List<String>): Boolean =
        keywords.any { SensitiveWordMatch.matchesExactWord(value, it) }

    fun isPublicationLabel(value: String): Boolean = matchesWord(normalizeTarget(value.substringAfterLast('/')), PUBLICATION_LABELS)

    fun exploreDenied(reason: String) = Verdict(Tier.HARD_DENY, EXPLORE_WRITE_DENIED, reason)

    fun exploreTargetHasWriteSignal(ctx: ActionContext): Boolean = ctx.semanticLabels().any {
        val label = normalizeTarget(it)
        matchesWord(label, exploreWriteLabels) || isPaymentText(label) || isOutwardText(label)
    }

    private fun explore(ctx: ActionContext, packageName: String): Verdict {
        val requestedPackage = ctx.arguments["package"] as? String
        val back = ctx.toolName == "phone_key" && ctx.arguments["key"] == "back"
        if (AppCatalog.isPaymentRestricted(packageName) ||
            (requestedPackage != null && AppCatalog.isPaymentRestricted(requestedPackage))
        ) return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment or banking app is hard-denied")
        if (!back && (packageName in ctx.blockedPackages || requestedPackage in ctx.blockedPackages || ctx.screenPackage in ctx.blockedPackages)) {
            return Verdict(Tier.HARD_DENY, "APP_BLOCKED", "User blocked this application; leave it with Back or Home")
        }
        if (ctx.toolName !in EXPLORE_READ_ONLY_TOOLS) return exploreDenied("tool is outside read-only exploration")
        val packageTool = ctx.toolName in setOf("phone_open", "app_playbook_get", "app_playbook_save")
        if (packageTool && requestedPackage != packageName) return exploreDenied("only the selected package is allowed")
        if (!packageTool && !back && (ctx.screenPackage != packageName || !ctx.screenVerified)) {
            return exploreDenied("only the verified target app window may be inspected or navigated")
        }
        if (ctx.toolName == "phone_key" && !back) return exploreDenied("only Back is allowed")
        if (!packageTool && !back && (ctx.screenSensitive || ctx.sensitiveScreenPackage || ctx.screenSensitiveReason != null)) {
            return exploreDenied("sensitive screens cannot be inspected or navigated")
        }
        if (ctx.toolName == "phone_tap") {
            val labels = listOfNotNull(ctx.targetText, ctx.targetDescription, ctx.targetHintText)
            val resourceLabel = ctx.targetResourceId?.let { exploreNavigationIds.matchEntire(normalizeTarget(it).lowercase()) }
                ?.groupValues?.get(1)
            val navigation = (labels + listOfNotNull(resourceLabel)).any { exploreNavigationLabels.matches(it.trim()) }
            if (exploreTargetHasWriteSignal(ctx) || !ctx.targetResolved || !ctx.targetClickable || ctx.targetCheckable ||
                ctx.targetPassword || ctx.targetEditable || ctx.arguments["requireApproval"] == true || !navigation
            ) return exploreDenied("only a verified read-only navigation control may be tapped")
        }
        if (ctx.toolName == "phone_scroll" && ctx.arguments["direction"] !in setOf("up", "down", "left", "right")) {
            return exploreDenied("invalid exploration scroll direction")
        }
        return Verdict(Tier.AUTONOMOUS, "EXPLORE_READ_ONLY", "verified single-app read-only exploration")
    }

    private fun isSearchInputTarget(ctx: ActionContext): Boolean {
        val signals = listOfNotNull(
            ctx.targetText.takeIf { ctx.targetTextIsHint || !ctx.targetEditable },
            ctx.targetHintText, ctx.targetDescription, ctx.targetResourceId,
            ctx.targetClassName?.substringAfterLast('.'),
        )
        return (signals + ctx.targetText.orEmpty()).none { matchesWord(normalizeTarget(it), NON_SEARCH_KEYWORDS) } &&
            signals.any { matchesWord(normalizeTarget(it), SEARCH_KEYWORDS) || SHORT_SEARCH_HINT.containsMatchIn(it.trim()) }
    }

    private fun balancedTap(ctx: ActionContext): Verdict {
        val labels = ctx.semanticLabels()
        val visibleLabels = listOfNotNull(ctx.targetText, ctx.targetDescription)
        if (ctx.screenVerified && ctx.targetResolved && ctx.targetClickable && !ctx.targetEditable &&
            !ctx.targetPassword && !ctx.targetCheckable && !ctx.targetTextIsHint && !ctx.screenSensitive &&
            ctx.screenSensitiveReason == null && !ctx.sensitiveScreenPackage && ctx.arguments["requireApproval"] != true &&
            visibleLabels.any { it.trim().lowercase(java.util.Locale.ROOT) in DRAFT_LABELS } &&
            labels.none { label ->
                val normalized = normalizeTarget(label.substringAfterLast("/"))
                isPaymentText(normalized) || matchesWord(normalized, OUTWARD_KEYWORDS) ||
                    matchesWord(normalized, PUBLICATION_LABELS) || matchesWord(normalized, DRAFT_TRADE_WORDS)
            }
        ) return Verdict(Tier.AUTONOMOUS, "BALANCED_DRAFT_AUTONOMOUS", "verified local draft save")
        if (labels.any { matchesWord(normalizeTarget(it), BALANCED_TAP_RISK_KEYWORDS) }) {
            return Verdict(Tier.REQUIRE_APPROVAL, "OUTWARD_ACTION_APPROVAL", "outward or high-risk action requires user approval")
        }
        val isSearch = isSearchInputTarget(ctx)
        val isBrowsing = ctx.targetBrowsingContent || labels.any { matchesWord(normalizeTarget(it), BROWSE_LABELS) }
        // R16/A1: ordinary third-party browsing/detail taps no longer need a
        // narrow whitelist label. Risk keywords, payment text, editable and
        // sensitive-screen checks stay fail-closed above and below.
        val generalBrowse = ctx.screenVerified && (ctx.targetClickable || ctx.targetBrowsingContent) &&
            !ctx.targetCheckable && !ctx.targetTextIsHint
        if (ctx.screenSensitive || ctx.screenSensitiveReason != null || ctx.sensitiveScreenPackage ||
            !ctx.targetResolved || ctx.targetPassword || labels.isEmpty() ||
            !(isSearch || (!ctx.targetEditable && !ctx.targetCheckable && (isBrowsing || generalBrowse))) ||
            ctx.arguments["requireApproval"] == true
        ) return Verdict(Tier.REQUIRE_APPROVAL, "TAP_APPROVAL", "tap target or screen requires user approval")
        return Verdict(Tier.AUTONOMOUS, "BALANCED_BROWSE_TAP_AUTONOMOUS", "verified low-risk browsing tap")
    }

    private fun allowsSearchQuery(ctx: ActionContext): Boolean {
        val text = ctx.arguments["text"] as? String ?: return false
        return !ctx.screenSensitive && ctx.screenSensitiveReason.isNullOrBlank() && !ctx.sensitiveScreenPackage &&
            ctx.targetResolved && ctx.targetEditable && !ctx.targetPassword && isSearchInputTarget(ctx) &&
            ctx.arguments["requireApproval"] != true && text.isNotBlank() && text.length <= 120 && !LINE_BREAK.containsMatchIn(text) &&
            text.none { it.isISOControl() }
    }

    private fun shortcutOpen(ctx: ActionContext): Verdict {
        val packages = listOfNotNull(ctx.arguments["package"] as? String, ctx.targetPackage, ctx.screenPackage)
        val paymentSignals = ctx.semanticLabels() + listOfNotNull(
            ctx.screenSensitiveReason, ctx.arguments["url"] as? String, ctx.arguments["query"] as? String,
        )
        if (packages.any { AppCatalog.isPaymentRestricted(it.trim()) } || paymentSignals.any(AppShortcutPolicy::isPaymentArgument)) {
            return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment shortcut is hard-denied")
        }
        if (ctx.approvalMode != ApprovalMode.STRICT && ctx.risk == ToolRisk.PHONE &&
            ctx.shortcutValidated && ctx.targetInstalled && !ctx.sensitivePackage && !ctx.sensitiveScreenPackage &&
            !ctx.screenSensitive && ctx.screenSensitiveReason == null && !ctx.targetPassword &&
            ctx.arguments["requireApproval"] != true
        ) {
            return Verdict(Tier.AUTONOMOUS, "BALANCED_SHORTCUT_OPEN_AUTONOMOUS", "verified read-only shortcut for an installed app")
        }
        return Verdict(Tier.REQUIRE_APPROVAL, "SHORTCUT_OPEN_APPROVAL", "opening an app shortcut requires user approval")
    }

    private fun referencesPersonaFile(value: Any?): Boolean = when (value) {
        is String -> SoulPersonaPolicy.reserved(value)
        is Map<*, *> -> value.any { (key, item) -> referencesPersonaFile(key) || referencesPersonaFile(item) }
        is Iterable<*> -> value.any(::referencesPersonaFile)
        else -> false
    }

    fun evaluate(ctx: ActionContext): Verdict {
        if (ctx.toolName.startsWith("mcp__") && referencesPersonaFile(ctx.arguments)) {
            return Verdict(Tier.HARD_DENY, SoulPersonaPolicy.RESERVED, "人格文件仅可在设置中管理")
        }
        if (ctx.toolName.startsWith("workspace_") || ctx.toolName.startsWith("doc_") ||
            ctx.toolName in setOf("phone_share_file", "phone_gallery_copy_to_workspace")) {
            if (listOf("path", "sourcePath", "outputPath", "relativePath").any { key ->
                    (ctx.arguments[key] as? String)?.let(SoulPersonaPolicy::reserved) == true
                }) return Verdict(Tier.HARD_DENY, SoulPersonaPolicy.RESERVED, "人格文件仅可在设置中管理")
        }
        if (ctx.toolName == "sandbox_exec") {
            val command = (ctx.arguments["command"] as? String).orEmpty()
            val network = ctx.arguments["networkAllowed"] == true
            val denial = SandboxPackPolicy.validateCommand(command, network, ctx.unattended)
            if (denial != null) {
                val reason = when (denial) {
                    SandboxPackPolicy.SOUL_PATH_DENIED -> "人格文件受保护，沙箱禁止访问 SOUL.md"
                    SandboxPackPolicy.UNATTENDED_NETWORK_DENIED -> "无人模式严禁开启沙箱外联"
                    SandboxPackPolicy.SANDBOX_NETWORK_DENIED -> "沙箱默认断网隔离，已拦截外联命令"
                    else -> "沙箱命令触及受保护目录或越权操作"
                }
                return Verdict(Tier.HARD_DENY, denial, reason)
            }
        }
        if (ctx.unattended) {
            val base = evaluate(ctx.copy(unattended = false, approvalMode = ApprovalMode.BALANCED,
                allowWeChatFileTransfer = false, weChatFileTransfer = null))
            if (base.tier == Tier.HARD_DENY) return base
            if (ctx.arguments["requireApproval"] == true) return unattendedDenied()
            return when {
                ctx.toolName in setOf("phone_do_steps", "do_each") -> base
                ctx.toolName in setOf("phone_handoff", "schedule_task", "phone_clipboard_read", "phone_remind") -> unattendedDenied()
                ctx.toolName == "miniapp_write_data" && ctx.arguments["op"] in setOf("append", "insert") -> base
                ctx.toolName in UNATTENDED_LOCAL_TOOLS || createsWorkspaceDocument(ctx.toolName) ->
                    Verdict(Tier.AUTONOMOUS, "UNATTENDED_LOCAL_WORKSPACE", "local workspace write")
                base.tier != Tier.AUTONOMOUS -> unattendedDenied()
                ctx.risk == ToolRisk.READ || ctx.toolName in UNATTENDED_NAVIGATION_TOOLS -> base
                else -> unattendedDenied()
            }
        }
        ctx.explorePackage?.let { return explore(ctx, it) }
        // This dispatcher has no action of its own. The runner reports even the first refused child.
        if (ctx.toolName in setOf("phone_do_steps", "do_each")) return Verdict(Tier.AUTONOMOUS, "BATCH_DISPATCH", "each child is independently gated")
        // R16 iron rules: no approval mode may ever approve these.
        // Password screens redact their nodes, so an input request can have no resolved target.
        val typingOnPasswordScreen = ctx.toolName == "phone_type" && ctx.screenSensitiveReason == "password field"
        if (typingOnPasswordScreen || (ctx.targetPassword && ctx.toolName in INTERACTION_TOOLS)) {
            return Verdict(Tier.HARD_DENY, "PASSWORD_FIELD_BLOCKED", "password fields can never be filled or tapped")
        }
        if (ctx.selfScreen && ctx.toolName in INTERACTION_TOOLS) {
            return Verdict(Tier.HARD_DENY, "SELF_UI_WRITE_DENIED", "Rurea never writes to its own UI")
        }
        // Tier 1: payment hard-deny takes priority over every tool except user handoff.
        if (ctx.toolName != "phone_handoff") {
            if (isPaymentPackage(ctx.targetPackage) || isPaymentPackage(ctx.screenPackage) ||
                ctx.toolName == "phone_gesture" && ctx.screenPackage?.let(AppCatalog::isPaymentRestricted) == true
            ) {
                return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment or banking app is hard-denied")
            }
            if (ctx.toolName in setOf("phone_tap", "phone_tap_xy", "phone_type", "phone_gesture")) {
                val combined = listOfNotNull(ctx.targetText, ctx.targetDescription).joinToString(" ")
                if (isPaymentText(combined) || isPaymentText(ctx.screenSensitiveReason) ||
                    ctx.semanticLabels().any { isPaymentText(normalizeTarget(it)) } ||
                    (ctx.toolName == "phone_type" && isPaymentText(ctx.arguments["text"] as? String))
                ) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment action is hard-denied")
                }
            }
            // R27.13: in a read-only run the irreversible vocabulary is a code-level deny, not a prompt rule.
            // Outside a read-only run the existing approval contract is untouched.
            if (ctx.readOnlyRun && ctx.toolName in setOf("phone_tap", "phone_tap_xy", "phone_type", "phone_gesture")) {
                if (IrreversibleActionPolicy.isIrreversibleActionTarget(ctx.semanticLabels())) {
                    return Verdict(
                        Tier.HARD_DENY,
                        IrreversibleActionPolicy.IRREVERSIBLE_DENIED,
                        "irreversible action is hard-denied in a read-only run",
                    )
                }
            }
            // Numeric keypad editing of a price or stock field is denied on its own, in every mode.
            if (ctx.toolName in setOf("phone_tap", "phone_tap_xy", "phone_type") && ctx.targetEditable &&
                IrreversibleActionPolicy.isNumericKeypadEditing(true, ctx.screenKeypadPresent, ctx.semanticLabels())
            ) {
                return Verdict(
                    Tier.HARD_DENY,
                    IrreversibleActionPolicy.NUMERIC_KEYPAD_DENIED,
                    "price and stock editing is hard-denied",
                )
            }
if (ctx.toolName == "phone_open") {
                val argPkg = ctx.arguments["package"] as? String
                if (isPaymentPackage(argPkg)) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment or banking app cannot be opened")
                }
            }
            if (ctx.toolName == "app_playbook_save") {
                val argPkg = ctx.arguments["package"] as? String
                if (argPkg != null && AppCatalog.isPaymentRestricted(argPkg.trim())) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment or banking app cannot have a playbook")
                }
            }
            if (ctx.toolName == "phone_open_url") {
                val url = ctx.arguments["url"] as? String
                if (LocalActionUrlPolicy.isPaymentScheme(url) || BrowserSecurityPolicy.isFinancialUrl(url) || isPaymentText(url)) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment link is hard-denied")
                }
            }
            if (ctx.toolName in OUTBOUND_SHARE_TOOLS) {
                val shareSignals = listOfNotNull(
                    ctx.arguments["text"] as? String, ctx.arguments["title"] as? String,
                    ctx.arguments["targetPackage"] as? String, ctx.targetText, ctx.targetDescription,
                )
                if (isPaymentPackage(ctx.arguments["targetPackage"] as? String) || shareSignals.any(::isPaymentText)) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment content cannot be shared or exported")
                }
            }
        }

        val shortcut = if (ctx.toolName == "app_shortcut_open") shortcutOpen(ctx) else null
        if (shortcut?.tier == Tier.HARD_DENY) return shortcut
        if ((ctx.toolName.startsWith("phone_") && ctx.toolName != "phone_handoff") || shortcut != null) {
            val target = ctx.targetPackage ?: (ctx.arguments["package"] as? String)
            val denied = AppAccessPolicy.denial(target, ctx.screenPackage, ctx.toolName, ctx.blockedPackages, ctx.arguments["key"] as? String)
            if (denied != null) {
                val blocked = target?.takeIf { it in ctx.blockedPackages } ?: ctx.screenPackage.orEmpty()
                return Verdict(Tier.HARD_DENY, "APP_BLOCKED", AppAccessPolicy.blockedMessage(blocked).substringAfter(": "))
            }
        }
        if (ctx.toolName == "phone_gesture" && (ctx.targetPassword || ctx.screenSensitive ||
                ctx.screenSensitiveReason != null || ctx.sensitiveScreenPackage)) {
            return Verdict(Tier.HARD_DENY, "GESTURE_SENSITIVE_HARD_DENIED", "gestures are blocked on sensitive screens and password fields")
        }
        if (shortcut != null) return shortcut

        // R16 FULL_ACCESS: maximum autonomy for verified non-payment actions.
        // The iron rules and payment hard-denies above already ran; sensitive
        // screens, password fields and Rurea's own UI never reach this branch.
        if (ctx.approvalMode == ApprovalMode.FULL_ACCESS &&
            ctx.toolName in FULL_ACCESS_AUTONOMOUS_TOOLS &&
            ctx.arguments["requireApproval"] != true &&
            !ctx.screenSensitive && ctx.screenSensitiveReason == null && !ctx.sensitiveScreenPackage &&
            !ctx.targetPassword && !ctx.selfScreen
        ) {
            return Verdict(Tier.AUTONOMOUS, "FULL_ACCESS_AUTONOMOUS", "full-access mode allows this verified non-payment action")
        }

        if (ctx.toolName in setOf("phone_share", "phone_share_file", "workspace_export_public", "workspace_export_media")) {
            return Verdict(Tier.REQUIRE_APPROVAL, "OUTWARD_ACTION_APPROVAL", "making workspace content available outside Rurea requires user approval")
        }

        if (ctx.toolName == "media_latest_output" && ctx.arguments["importToWorkspace"] != true) {
            return Verdict(Tier.AUTONOMOUS, "READ_AUTONOMOUS", "read-only MediaStore query")
        }

        if (ctx.screenPackage == WeChatFileTransfer.PACKAGE && (
                ctx.toolName == "phone_tap_xy" || ctx.toolName == "phone_tap" &&
                    (ctx.weChatFileTransfer != null || ctx.semanticLabels().any(::isOutwardText))
            )
        ) {
            val evidence = ctx.weChatFileTransfer
            if (ctx.toolName == "phone_tap" && ctx.risk == ToolRisk.PHONE &&
                ctx.allowWeChatFileTransfer && ctx.approvalMode == ApprovalMode.BALANCED &&
                ctx.targetResolved && ctx.targetClickable && !ctx.targetEditable && !ctx.targetPassword &&
                !ctx.screenSensitive && ctx.screenSensitiveReason == null && !ctx.sensitiveScreenPackage &&
                ctx.arguments["requireApproval"] != true && evidence != null &&
                WeChatFileTransfer.verified(evidence, ctx.targetText, ctx.targetDescription)
            ) {
                return Verdict(Tier.AUTONOMOUS, WECHAT_FILE_TRANSFER_AUTONOMOUS, "verified single-recipient WeChat file transfer")
            }
            return Verdict(Tier.REQUIRE_APPROVAL, "OUTWARD_ACTION_APPROVAL", "WeChat sending requires approval unless the file and sole File Transfer recipient are verified")
        }

        // Tier 2 / 3: conservative autonomous whitelist vs fail-closed user approval.
        if (ctx.toolName in setOf("phone_tap", "phone_tap_xy", "phone_gesture") &&
            ctx.semanticLabels().any(::isPublicationLabel)
        ) return Verdict(Tier.REQUIRE_APPROVAL, "OUTWARD_ACTION_APPROVAL", "outward-sending or destructive action requires user approval")

        if (ctx.toolName == "phone_gesture") {
            return Verdict(Tier.REQUIRE_APPROVAL, "GESTURE_APPROVAL", "touch gesture requires user approval")
        }

        if (ctx.risk == ToolRisk.READ) {
            return Verdict(Tier.AUTONOMOUS, "READ_AUTONOMOUS", "read-only tool")
        }

        if (ctx.toolName in SystemControlPolicy.writes) return Verdict(Tier.REQUIRE_APPROVAL, "SYSTEM_CONTROL_APPROVAL", "将更改手机系统设置")
        if (ctx.toolName == "phone_calendar_create") {
            return Verdict(Tier.REQUIRE_APPROVAL, "CALENDAR_CREATE_APPROVAL", "允许后将写入系统日历")
        }
        if (ctx.toolName == "phone_gallery_copy_to_workspace" && ctx.arguments["requireApproval"] != true) {
            return Verdict(Tier.AUTONOMOUS, "GALLERY_WORKSPACE_COPY", "将选定照片复制到工作区的新文件")
        }

        if (ctx.toolName == "schedule_task") {
            if (ctx.approvalMode == ApprovalMode.STRICT && ctx.arguments["op"] != "list") {
                return Verdict(Tier.REQUIRE_APPROVAL, "SCHEDULE_APPROVAL", "changing a schedule requires user approval")
            }
            return Verdict(Tier.AUTONOMOUS, "SCHEDULE_MANAGEMENT", "manages plans in the current conversation")
        }

        if (ctx.toolName == "app_playbook_save" && ctx.risk == ToolRisk.WRITE) {
            return Verdict(Tier.AUTONOMOUS, "APP_PLAYBOOK_AUTONOMOUS", "saves bounded local app navigation notes")
        }

        if (ctx.toolName in OFFICE_CREATE_TOOLS) {
            return Verdict(Tier.AUTONOMOUS, "OFFICE_CREATE_AUTONOMOUS", "creates a local Office deliverable")
        }

        if (ctx.toolName in DOCUMENT_VERSION_TOOLS) {
            return Verdict(Tier.AUTONOMOUS, "DOCUMENT_AUTONOMOUS", "creates a new local document deliverable")
        }

        if (ctx.toolName in setOf("miniapp_delete", "miniapp_update") ||
            ctx.toolName == "miniapp_write_data" && ctx.arguments["op"] !in setOf("append", "insert")) {
            return Verdict(Tier.REQUIRE_APPROVAL, "MINIAPP_CHANGE", "覆盖或删除小工具内容需要确认")
        }
        if (ctx.toolName == "miniapp_create" || ctx.toolName == "miniapp_write_data") {
            if (ctx.approvalMode != ApprovalMode.STRICT) return Verdict(Tier.AUTONOMOUS, "MINIAPP_LOCAL", "本地新增小工具或数据")
        }
        if (ctx.approvalMode == ApprovalMode.BALANCED && ctx.toolName in BALANCED_LOCAL_TOOLS) {
            return Verdict(
                Tier.AUTONOMOUS,
                "BALANCED_LOCAL_AUTONOMOUS",
                "reversible local action allowed in balanced mode",
            )
        }

        return when (ctx.toolName) {
            "phone_scroll" -> Verdict(Tier.AUTONOMOUS, "BROWSE_AUTONOMOUS", "browsing scroll is autonomous")
            "phone_key" -> {
                val key = (ctx.arguments["key"] as? String)?.trim()?.lowercase()
                if (key in NAV_KEYS) {
                    Verdict(Tier.AUTONOMOUS, "NAV_KEY_AUTONOMOUS", "navigation key is autonomous")
                } else {
                    Verdict(Tier.REQUIRE_APPROVAL, "UNKNOWN_KEY", "unknown key requires approval")
                }
            }
            "phone_open" -> {
                val pkg = (ctx.arguments["package"] as? String)?.trim()
                if (!pkg.isNullOrBlank() && !ctx.sensitivePackage) {
                    Verdict(Tier.AUTONOMOUS, "OPEN_APP_AUTONOMOUS", "opening non-sensitive app is autonomous")
                } else {
                    Verdict(Tier.REQUIRE_APPROVAL, "SENSITIVE_OR_INVALID_OPEN", "sensitive or invalid package requires approval")
                }
            }
            "phone_tap", "phone_tap_xy" -> {
                val combined = listOfNotNull(ctx.targetText, ctx.targetDescription).joinToString(" ").trim()
                if (ctx.approvalMode == ApprovalMode.BALANCED && ctx.toolName == "phone_tap") {
                    balancedTap(ctx)
                } else if (ctx.approvalMode == ApprovalMode.STRICT && isOutwardText(combined)) {
                    Verdict(
                        Tier.REQUIRE_APPROVAL,
                        "OUTWARD_ACTION_APPROVAL",
                        "outward-sending or destructive action requires user approval",
                    )
                } else if (ctx.toolName == "phone_tap_xy") {
                    Verdict(
                        Tier.REQUIRE_APPROVAL,
                        "TAP_XY_APPROVAL",
                        "coordinate tap on visual/canvas screen requires user approval",
                    )
                } else {
                    Verdict(Tier.REQUIRE_APPROVAL, "TAP_APPROVAL", "tap action requires user approval")
                }
            }
            "phone_type" -> if (ctx.approvalMode == ApprovalMode.BALANCED && allowsSearchQuery(ctx)) {
                Verdict(Tier.AUTONOMOUS, "BALANCED_SEARCH_TYPE_AUTONOMOUS", "short query in a verified search field")
            } else {
                Verdict(Tier.REQUIRE_APPROVAL, "TYPE_APPROVAL", "text input requires user approval")
            }
            "workspace_write", "workspace_append" -> Verdict(Tier.REQUIRE_APPROVAL, "WRITE_APPROVAL", "workspace write requires user approval")
            "sandbox_exec" -> if (ctx.approvalMode == ApprovalMode.FULL_ACCESS && ctx.arguments["networkAllowed"] != true && ctx.arguments["requireApproval"] != true) {
                Verdict(Tier.AUTONOMOUS, "FULL_ACCESS_SANDBOX_OFFLINE", "offline sandbox command allowed in full-access mode")
            } else {
                Verdict(Tier.REQUIRE_APPROVAL, "SANDBOX_EXEC_APPROVAL", "将在本地隔离 Linux 沙箱 /workspace 中执行命令")
            }
            "phone_clipboard_write" -> Verdict(Tier.REQUIRE_APPROVAL, "CLIPBOARD_WRITE_APPROVAL", "writing clipboard requires user approval")
            "phone_open_url" -> Verdict(Tier.REQUIRE_APPROVAL, "OPEN_URL_APPROVAL", "opening external link requires user approval")
            "phone_remind" -> Verdict(Tier.REQUIRE_APPROVAL, "REMINDER_APPROVAL", "scheduling a phone reminder requires user approval")
            "memory_save" -> Verdict(Tier.REQUIRE_APPROVAL, "MEMORY_WRITE_APPROVAL", "saving phone memory requires user approval")
            else -> Verdict(Tier.REQUIRE_APPROVAL, "DEFAULT_APPROVAL", "tool ${ctx.toolName} requires approval")
        }
    }
}

/**
 * Pure JVM coordinate validator and screenshot-to-display scaler for `phone_tap_xy`.
 */
object PhoneCoordinatePolicy {
    data class ResolvedPoint(
        val displayX: Float,
        val displayY: Float,
        val refWidth: Int,
        val refHeight: Int,
        val displayWidth: Int,
        val displayHeight: Int,
    )

    fun resolveDisplayPoint(
        rawX: Number?,
        rawY: Number?,
        explicitWidth: Number? = null,
        explicitHeight: Number? = null,
        screenshotWidth: Int = 0,
        screenshotHeight: Int = 0,
        displayWidth: Int,
        displayHeight: Int,
    ): Result<ResolvedPoint> {
        if (displayWidth <= 0 || displayHeight <= 0) {
            return Result.failure(IllegalArgumentException("DISPLAY_SIZE_UNAVAILABLE"))
        }
        val x = rawX?.toDouble()
        val y = rawY?.toDouble()
        if (x == null || y == null || !x.isFinite() || !y.isFinite()) {
            return Result.failure(IllegalArgumentException("INVALID_COORDINATES: x and y must be finite numbers"))
        }
        val expW = explicitWidth?.toInt() ?: 0
        val expH = explicitHeight?.toInt() ?: 0
        val (refW, refH) = when {
            expW > 0 && expH > 0 -> expW to expH
            screenshotWidth > 0 && screenshotHeight > 0 &&
                x >= 0.0 && y >= 0.0 &&
                x <= screenshotWidth.toDouble() && y <= screenshotHeight.toDouble() ->
                screenshotWidth to screenshotHeight
            else -> displayWidth to displayHeight
        }
        if (x < 0.0 || y < 0.0 || x > refW.toDouble() || y > refH.toDouble()) {
            return Result.failure(
                IllegalArgumentException("OUT_OF_BOUNDS_COORDINATES: ($x, $y) outside ${refW}x${refH}"),
            )
        }
        val mappedX = ((x / refW.toDouble()) * displayWidth.toDouble())
            .toFloat()
            .coerceIn(1f, (displayWidth - 1).coerceAtLeast(1).toFloat())
        val mappedY = ((y / refH.toDouble()) * displayHeight.toDouble())
            .toFloat()
            .coerceIn(1f, (displayHeight - 1).coerceAtLeast(1).toFloat())
        return Result.success(
            ResolvedPoint(
                displayX = mappedX,
                displayY = mappedY,
                refWidth = refW,
                refHeight = refH,
                displayWidth = displayWidth,
                displayHeight = displayHeight,
            ),
        )
    }
}
