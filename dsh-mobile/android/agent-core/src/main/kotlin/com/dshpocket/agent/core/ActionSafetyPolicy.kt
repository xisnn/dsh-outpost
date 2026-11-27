package com.dshpocket.agent.core

/**
 * Rurea C2 three-tier product safety policy (pure JVM, covered by CI tests):
 *  1. HARD_DENY (no approval channel): payment and financial actions/apps.
 *  2. AUTONOMOUS: information gathering (read tools, scroll, nav keys, opening
 *     non-sensitive non-payment apps).
 *  3. REQUIRE_APPROVAL: tap, text input, workspace write, sensitive open, and
 *     any unknown/unlabeled action (strict fail-closed).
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
        ;

        companion object {
            fun fromWire(value: String?): ApprovalMode =
                if (value?.trim().equals("balanced", ignoreCase = true)) BALANCED else STRICT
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
    )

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
    )

    private val PAYMENT_PREFIX_KEYWORDS = listOf(
        "支付", "付款", "立即支付", "确认支付", "去付款", "去结算", "结算", "下单",
        "立即购买", "确认购买", "购买", "充值", "转账", "汇款", "发红包", "红包",
        "打赏", "买单", "免密", "提现", "还款", "收银台", "钱包付款", "花呗", "白条",
        "payment", "checkout", "purchase", "buy now", "place order", "pay now",
        "pay order", "bank transfer", "wire transfer", "money transfer", "donate",
        "recharge", "top up", "withdraw", "repay", "billing", "alipay",
        "wechat pay", "apple pay", "google pay",
    )

    private val PAYMENT_EXACT_LATIN_KEYWORDS = listOf("pay", "buy")

    private val OUTWARD_KEYWORDS = listOf(
        "发送", "发出", "发布", "发表", "提交", "分享", "转发", "评论", "回复",
        "呼叫", "拨打", "删除", "卸载", "退出登录", "授权", "同意并继续",
        "send", "post", "publish", "submit", "share", "forward", "reply",
        "delete", "uninstall", "authorize",
    )

    private val OFFICE_CREATE_TOOLS = setOf("doc_create_word", "doc_create_excel", "doc_create_ppt")
    private val DOCUMENT_VERSION_TOOLS = setOf("doc_edit_word", "doc_edit_excel", "doc_edit_ppt", "doc_create_pdf")

    fun createsWorkspaceDocument(toolName: String): Boolean = toolName in OFFICE_CREATE_TOOLS || toolName in DOCUMENT_VERSION_TOOLS
    private val NAV_KEYS = setOf("back", "home", "recents")
    private val BALANCED_LOCAL_TOOLS = setOf("workspace_write", "phone_clipboard_write", "phone_remind", "memory_save")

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

    fun evaluate(ctx: ActionContext): Verdict {
        // Tier 1: payment hard-deny takes priority over every tool except user handoff.
        if (ctx.toolName != "phone_handoff") {
            if (isPaymentPackage(ctx.targetPackage) || isPaymentPackage(ctx.screenPackage)) {
                return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment or banking app is hard-denied")
            }
            if (ctx.toolName == "phone_tap" || ctx.toolName == "phone_tap_xy" || ctx.toolName == "phone_type") {
                val combined = listOfNotNull(ctx.targetText, ctx.targetDescription).joinToString(" ")
                if (isPaymentText(combined) || isPaymentText(ctx.screenSensitiveReason)) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment action is hard-denied")
                }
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
                if (LocalActionUrlPolicy.isPaymentScheme(url) || isPaymentText(url)) {
                    return Verdict(Tier.HARD_DENY, "PAYMENT_HARD_DENIED", "payment link is hard-denied")
                }
            }
        }

        // Tier 2 / 3: conservative autonomous whitelist vs fail-closed user approval.
        if (ctx.risk == ToolRisk.READ) {
            return Verdict(Tier.AUTONOMOUS, "READ_AUTONOMOUS", "read-only tool")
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
                if (isOutwardText(combined)) {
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
            "phone_type" -> Verdict(Tier.REQUIRE_APPROVAL, "TYPE_APPROVAL", "text input requires user approval")
            "workspace_write" -> Verdict(Tier.REQUIRE_APPROVAL, "WRITE_APPROVAL", "workspace write requires user approval")
            "phone_clipboard_write" -> Verdict(Tier.REQUIRE_APPROVAL, "CLIPBOARD_WRITE_APPROVAL", "writing clipboard requires user approval")
            "phone_open_url" -> Verdict(Tier.REQUIRE_APPROVAL, "OPEN_URL_APPROVAL", "opening external link requires user approval")
            "phone_share" -> Verdict(Tier.REQUIRE_APPROVAL, "OUTWARD_ACTION_APPROVAL", "sharing content externally requires user approval")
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
