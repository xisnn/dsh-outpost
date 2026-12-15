package com.dshpocket.agent.core

/**
 * R27.13 screen diagnosis.
 *
 * The diagnosis layer decides on its own when a person has to take over: a
 * verification code on screen, payment wording, a password box, or an SMS code.
 * It returns the takeover reason rather than leaving the model to notice.
 *
 * The same rules apply to web pages, which additionally recognise a login page
 * and a risk-control challenge.
 */
object ScreenDiagnosis {

    const val NEEDS_HUMAN = "NEEDS_HUMAN"

    data class Diagnosis(
        val needsHuman: Boolean,
        val code: String,
        val reason: String,
    ) {
        fun content(): String = "{\"code\":\"" + code + "\",\"reason\":\"" + reason + "\"}"
    }

    private val VERIFICATION_WORDS = listOf(
        "验证码", "驗證碼", "短信验证码", "短訊驗證碼", "动态码", "驗證碼",
        "verification code", "sms code", "one-time code", "otp", "captcha", "人机验证", "安全验证",
    )

    private val PAYMENT_WORDS = listOf(
        "确认支付", "立即支付", "去付款", "确认付款", "立即付款", "收银台", "确认转账", "立即转账",
        "pay now", "confirm payment", "confirm purchase", "checkout", "place order",
    )

    private val LOGIN_WORDS = listOf(
        "登录", "登入", "登录账号", "sign in", "log in", "login",
    )

    private val RISK_WORDS = listOf(
        "风控", "風險", "风险验证", "异常登录", "账号异常", "安全验证", "滑动验证", "图形验证",
        "risk control", "unusual activity", "security check", "verify you are human", "are you a robot",
    )

    private fun hits(text: String, words: List<String>): String? {
        val lower = text.lowercase()
        return words.firstOrNull { lower.contains(it.lowercase()) }
    }

    /** Diagnose a phone screen from the labels the tree exposes. */
    fun diagnose(
        labels: List<String>,
        hasPasswordNode: Boolean,
        paymentPackage: Boolean = false,
    ): Diagnosis {
        val joined = labels.joinToString(" ")
        if (paymentPackage) return Diagnosis(true, NEEDS_HUMAN, "payment app is on screen")
        if (hasPasswordNode) return Diagnosis(true, NEEDS_HUMAN, "a password box is on screen")
        hits(joined, PAYMENT_WORDS)?.let { return Diagnosis(true, NEEDS_HUMAN, "payment wording on screen: " + it) }
        hits(joined, VERIFICATION_WORDS)?.let { return Diagnosis(true, NEEDS_HUMAN, "verification code on screen: " + it) }
        return Diagnosis(false, "OK", "no takeover needed")
    }

    /** Diagnose a web page. Login and risk-control pages also need a person. */
    fun diagnoseWeb(url: String, title: String, bodyText: String): Diagnosis {
        val joined = listOf(url, title, bodyText).joinToString(" ")
        hits(joined, RISK_WORDS)?.let { return Diagnosis(true, NEEDS_HUMAN, "risk-control challenge: " + it) }
        hits(joined, VERIFICATION_WORDS)?.let { return Diagnosis(true, NEEDS_HUMAN, "verification code on page: " + it) }
        hits(joined, PAYMENT_WORDS)?.let { return Diagnosis(true, NEEDS_HUMAN, "payment wording on page: " + it) }
        val loginWord = hits(joined, LOGIN_WORDS)
        if (loginWord != null && bodyText.contains("password", ignoreCase = true) ||
            loginWord != null && bodyText.contains("密码")
        ) {
            return Diagnosis(true, NEEDS_HUMAN, "login page asks for a password: " + loginWord)
        }
        return Diagnosis(false, "OK", "no takeover needed")
    }

    /**
     * A black frame is not evidence that the screen is protected. Only a frame
     * that is dark AND flat counts as a black frame; anything else is content.
     */
    fun blackFrameVerdict(meanLuma: Double, lumaVariance: Double): String = when {
        meanLuma <= BLACK_MEAN_MAX && lumaVariance <= BLACK_VARIANCE_MAX -> "black_frame"
        meanLuma <= BLACK_MEAN_MAX -> "dark_but_varied"
        else -> "content"
    }

    const val BLACK_MEAN_MAX = 8.0
    const val BLACK_VARIANCE_MAX = 4.0
}
