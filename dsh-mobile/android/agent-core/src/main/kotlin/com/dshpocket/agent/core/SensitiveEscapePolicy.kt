package com.dshpocket.agent.core

/**
 * R16.1: leaving a sensitive page is not the same as reading or interacting
 * with it. While the current screen is sensitive, reads and in-page actions
 * stay refused, but a verified escape (opening a different non-sensitive,
 * non-payment app, or pressing Back/Home) may run so a virtual secondary
 * display can never deadlock inside a handoff loop.
 *
 * Pure Kotlin so the contract is covered by JVM tests in CI. The escape never
 * exposes the sensitive page content: callers validate the NEW screen after
 * the escape completes.
 */
object SensitiveEscapePolicy {
    const val RECOVERY_HINT =
        "可调用 phone_open 打开其他非敏感应用，或使用 phone_key(back/home) 离开当前敏感页面，然后重新读取新页面"

    private val ESCAPE_KEYS = setOf("back", "home")

    /** True when the tool may run even though the CURRENT screen is sensitive. */
    fun allowsEscape(
        toolName: String,
        arguments: Map<String, Any?> = emptyMap(),
        targetSensitivePackage: Boolean = false,
        targetPaymentRestricted: Boolean = false,
    ): Boolean = when (toolName) {
        "phone_key" -> (arguments["key"] as? String)?.trim()?.lowercase() in ESCAPE_KEYS
        "phone_open", "app_shortcut_open" -> {
            val pkg = (arguments["package"] as? String)?.trim()
            !pkg.isNullOrBlank() && !targetSensitivePackage && !targetPaymentRestricted
        }
        else -> false
    }

    /** Standard model-facing refusal for reads/in-page actions on a sensitive screen. */
    fun sensitiveDenial(reason: String, detail: String): String =
        "SENSITIVE_SCREEN: $reason; $detail. $RECOVERY_HINT"
}
