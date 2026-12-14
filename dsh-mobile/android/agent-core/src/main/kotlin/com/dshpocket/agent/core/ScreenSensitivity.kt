package com.dshpocket.agent.core

/**
 * R16.2: two-level sensitivity instead of one whole-screen keyword scan.
 *
 * Whole-screen lockdown is reserved for high-confidence scenes: a password
 * input, system/security settings, an authentication input field, or an
 * explicit payment confirmation interaction. Ordinary read-only feed text
 * that merely mentions a sensitive word (a video titled "流量密码", a balance
 * label in a list) is masked per node so browsing keeps working without
 * leaking the original text. Action-level payment/password hard denies in
 * [ActionSafetyPolicy] are unchanged and still see the raw node text.
 *
 * Pure Kotlin so the contract is covered by JVM tests in CI.
 */
object ScreenSensitivity {
    const val MASK = "[敏感文本已隐藏]"

    data class Node(
        val text: String = "",
        val description: String = "",
        val hintText: String = "",
        val className: String = "",
        val resourceId: String = "",
        val editable: Boolean = false,
        val clickable: Boolean = false,
        val isPassword: Boolean = false,
    )

    data class Verdict(
        val sensitiveReason: String?,
        val maskedIndexes: Set<Int>,
    )

    val SENSITIVE_KEYWORDS = listOf(
        "密码", "验证码", "支付", "付款", "转账", "银行卡", "余额", "安全码",
        "password", "passcode", "pin", "verification code", "payment", "bank card",
    )

    private val AUTH_INPUT_KEYWORDS = listOf(
        "密码", "验证码", "银行卡", "安全码",
        "password", "passcode", "pin", "verification code", "bank card",
        "security code", "cvv", "otp",
    )

    private val PAYMENT_CONFIRM_KEYWORDS = listOf(
        "确认支付", "立即支付", "去付款", "去结算", "确认付款", "立即付款",
        "确认转账", "立即转账", "去转账", "收银台",
        "pay now", "confirm payment", "confirm purchase", "checkout", "place order",
    )

    private val PAYMENT_CLICK_KEYWORDS = listOf(
        "支付", "付款", "转账", "payment", "pay", "transfer",
    )

    private val AMOUNT_SIGNAL = Regex(
        "[¥￥\$]\\s*\\d|\\d+(?:\\.\\d+)?\\s*元|金额|合计|应付|总额|订单金额|\\btotal\\b|\\bamount\\b",
        RegexOption.IGNORE_CASE,
    )

    private fun visibleText(node: Node): String = "${node.text} ${node.description}"

    fun classify(
        packageName: String?,
        ownPackage: String?,
        sensitivePackage: Boolean,
        nodes: List<Node>,
    ): Verdict {
        if (packageName == null) return Verdict("unknown foreground package", emptySet())
        if (ownPackage != null && packageName == ownPackage) return Verdict("DSH Outpost itself", emptySet())
        if (sensitivePackage) return Verdict("system or security settings", emptySet())
        if (nodes.any { it.isPassword }) return Verdict("password field", emptySet())
        val authInput = nodes.any { node ->
            node.editable && SensitiveWordMatch.anySensitive(
                "${visibleText(node)} ${node.hintText} ${node.resourceId}",
                AUTH_INPUT_KEYWORDS,
            )
        }
        if (authInput) return Verdict("authentication input", emptySet())
        val amountPresent = nodes.any { AMOUNT_SIGNAL.containsMatchIn(visibleText(it)) }
        val paymentInteraction = nodes.any { node ->
            node.clickable && !node.editable && (
                SensitiveWordMatch.anySensitive(visibleText(node), PAYMENT_CONFIRM_KEYWORDS) ||
                    (amountPresent && SensitiveWordMatch.anySensitive(visibleText(node), PAYMENT_CLICK_KEYWORDS))
                )
        }
        if (paymentInteraction) return Verdict("payment confirmation", emptySet())
        val masked = nodes.mapIndexedNotNull { index, node ->
            index.takeIf {
                SensitiveWordMatch.anySensitive(
                    "${visibleText(node)} ${node.hintText}",
                    SENSITIVE_KEYWORDS,
                )
            }
        }.toSet()
        return Verdict(null, masked)
    }

    /** Once a node is classified, its label, value and hint share the same privacy boundary. */
    fun maskedField(value: String): String = if (value.isEmpty()) value else MASK

    /** Replace a single node's sensitive wording without touching anything else. */
    fun mask(value: String): String =
        if (SensitiveWordMatch.anySensitive(value, SENSITIVE_KEYWORDS)) MASK else value
}
