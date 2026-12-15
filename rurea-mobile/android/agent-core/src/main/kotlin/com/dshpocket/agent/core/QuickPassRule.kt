package com.dshpocket.agent.core

import java.text.Normalizer
import java.util.Locale

enum class QuickPassScope { TASK_ONLY, ALWAYS }

data class QuickPassRule(
    val id: String,
    val name: String,
    val text: String? = null,
    val resourceId: String? = null,
    val context: String? = null,
    val packageName: String? = null,
    val cooldownMs: Long = DEFAULT_COOLDOWN_MS,
    val enabled: Boolean = true,
) {
    companion object {
        const val DEFAULT_COOLDOWN_MS = 1_800L
        const val MAX_CUSTOM_RULES = 50
        const val MAX_EXCLUSIONS = 200

        val templates = listOf(
            QuickPassRule("generic_skip", "跳过引导"),
            QuickPassRule("generic_update_later", "稍后更新"),
            QuickPassRule("generic_youth_notice", "青少年与护眼提示"),
        )

        private val customId = Regex("[a-zA-Z0-9_-]{1,64}")
        private val packagePattern = Regex("[a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z_][a-zA-Z0-9_]*)+")
        private val resourceName = Regex("[a-zA-Z_][a-zA-Z0-9_]*")

        fun validPackage(value: String) = value.length <= 180 && packagePattern.matches(value)

        fun validate(rule: QuickPassRule): QuickPassRule {
            require(customId.matches(rule.id) && templates.none { it.id == rule.id }) { "自定义规则标识无效" }
            require(rule.name.isNotBlank() && rule.name.length <= 48 && rule.name.none(Char::isISOControl)) { "规则名称需为 1–48 个字符" }
            require((rule.text == null) != (rule.resourceId == null)) { "请填写一种匹配目标" }
            require(rule.text == null || validLabel(rule.text, 32)) { "目标文字需为 1–32 个字符" }
            require(rule.context == null || validLabel(rule.context, 64)) { "同屏语境需为 1–64 个字符" }
            require(rule.packageName == null || validPackage(rule.packageName)) { "应用包名格式无效" }
            require(rule.cooldownMs in 1_500L..120_000L) { "冷却时间需在 1500–120000 毫秒之间" }
            val resourcePackage = rule.resourceId?.substringBefore(":id/")
            if (rule.resourceId != null) {
                val name = rule.resourceId.substringAfter(":id/", "")
                require(validPackage(requireNotNull(resourcePackage)) && rule.resourceId.length <= 240 && resourceName.matches(name)) {
                    "资源 ID 需为 package:id/name 格式"
                }
                require(rule.packageName == null || rule.packageName == resourcePackage) { "资源 ID 与限定包名不一致" }
            }
            require(listOfNotNull(rule.packageName, resourcePackage).none(QuickPassSafety::blockedPackage)) { "该应用受安全保护" }
            require(listOfNotNull(rule.text, rule.resourceId?.substringAfter(":id/"), rule.context).none(QuickPassSafety::riskyText)) {
                "规则含受保护的操作或安全敏感文字"
            }
            return rule
        }

        private fun validLabel(value: String, max: Int) =
            value.isNotBlank() && value == value.trim() && value.length <= max && value.none(Char::isISOControl)
    }
}

internal object QuickPassSafety {
    val systemPackages = setOf(
        "android", "com.android.systemui", "com.android.launcher", "com.android.launcher3",
        "com.android.packageinstaller", "com.google.android.packageinstaller",
        "com.android.permissioncontroller", "com.google.android.permissioncontroller",
        "com.android.settings", "com.google.android.settings",
    )

    private val financialPackage = Regex("bank|banc|wallet|(?:^|[.])(?:pay|payment|finance|creditunion)(?:[._]|$)")
    private val financialAppName = Regex("银行|銀行|支付|钱包|錢包|\\b(?:bank(?:ing)?|payments?|wallet|credit union)\\b")
    private val camelCase = Regex("(?<=[a-z0-9])(?=[A-Z])")
    private val separators = Regex("[^\\p{L}\\p{N}]+")
    private val riskHan = listOf(
        "支付", "付款", "转账", "轉帳", "转款", "轉款", "收款", "交易", "确认", "確認", "确定", "確定",
        "同意", "允许", "允許", "授权", "授權", "权限", "權限", "密码", "密碼", "验证码", "驗證碼", "验证", "驗證",
        "删除", "刪除", "卸载", "卸載", "发送", "發送", "傳送", "提交", "发布", "發布", "分享", "下单", "下單", "购买", "購買",
        "结算", "結算", "充值", "提现", "提現", "登录", "登陆", "登入", "註冊", "注册", "订阅", "訂閱", "拨打", "撥打",
        "举报", "舉報", "清空", "重置", "绑定", "綁定", "安装", "安裝", "解锁", "解鎖", "银行卡", "銀行卡",
    )
    private val riskLatin = Regex(
        "\\b(?:pay(?:ment|ing|s)?|transfer\\w*|confirm\\w*|agree\\w*|accept\\w*|allow\\w*|authoriz\\w*|authoris\\w*|grant\\w*|consent|permission\\w*|" +
            "password\\w*|passcode\\w*|otp|pin|verify|verification|delete\\w*|uninstall\\w*|install\\w*|send\\w*|resend\\w*|submit\\w*|publish\\w*|post|share|" +
            "checkout|purchase\\w*|order\\w*|buy\\w*|recharge|withdraw\\w*|login|log in|sign in|sign up|register|subscribe|reset|erase|enable|disable|" +
            "block|report|remove|reply|forward|call|dial|save|ok|yes)\\b",
    )
    private val sensitiveHan = listOf(
        "密码", "密碼", "验证码", "驗證碼", "安全码", "安全碼", "身份验证", "身份驗證", "指纹验证", "指紋驗證", "人脸识别", "臉部辨識", "银行卡号", "銀行卡號",
        "身份证号", "身分證號", "支付页面", "支付頁面", "收银台", "收銀台", "付款方式", "安全验证", "安全驗證", "隐私政策", "隱私政策",
        "账户登录", "帳戶登入", "账号登录", "登录页面", "登入頁面", "权限申请", "權限申請", "用户协议", "使用者協議",
    )
    private val sensitiveLatin = Regex(
        "\\b(?:password\\w*|passcode\\w*|otp|pin|one time (?:code|password)|verification(?: code)?|security code|authentication|" +
            "card number|payment method|checkout|identity verification|privacy policy|terms of service|permission request)\\b",
    )

    fun blockedPackage(packageName: String): Boolean {
        val value = packageName.lowercase(Locale.ROOT)
        return value in systemPackages || value == "com.dshpocket" || value.startsWith("com.dshpocket.") ||
            financialPackage.containsMatchIn(value) || AppCatalog.isPaymentRestricted(value)
    }

    fun financialAppLabel(label: String): Boolean = financialAppName.containsMatchIn(words(normalized(label)))

    private fun normalized(value: String) = Normalizer.normalize(value, Normalizer.Form.NFKC)
        .filterNot { Character.getType(it) == Character.FORMAT.toInt() }

    private fun words(value: String) = separators.replace(camelCase.replace(value, " "), " ").lowercase(Locale.ROOT)

    fun riskyText(value: String): Boolean {
        val text = normalized(value)
        val words = words(text)
        val compact = words.replace(" ", "")
        return riskHan.any(compact::contains) || riskLatin.containsMatchIn(words) ||
            ActionSafetyPolicy.isPaymentText(words) || ActionSafetyPolicy.isOutwardText(words)
    }

    fun sensitiveText(value: String): Boolean {
        val text = words(normalized(value))
        val compact = text.replace(" ", "")
        return sensitiveHan.any(compact::contains) || sensitiveLatin.containsMatchIn(text)
    }
}
