package com.dshpocket.agent.core

import java.util.Locale

/** Derived search data is built only from user-visible, non-credential fields. */
object ChatSearchText {
    private val sensitive = Regex("""(?ix)
        密[码碼钥鑰]|口令|凭[证据]|憑證|验证码|驗證碼|私钥|助记词|脱敏|已遮蔽|
        pass(?:word|phrase|wd)|api[ _-]?key|(?:access|refresh|auth)[ _-]?token|authorization|bearer\s|
        \b(?:pin|otp|secret|credentials?|token|cookie)\b|redacted|masked|\*{3,}|[•●]{3,}|
        -----BEGIN\s|://[^/\s]+:[^/\s]+@|\b(?:sk-|gh[pousr]_|github_pat_|AIza|AKIA|eyJ)[\w.-]{6,}|
        \b[A-Za-z\d_+/=-]{30,}\b
    """)
    private val mixedSecret = Regex("""(?<![\w.!@#$%^&*+=-])(?=[\w!@#$%^&*+=-]*[A-Za-z])(?=[\w!@#$%^&*+=-]*\d)[\w!@#$%^&*+=-]{6,}(?![\w!@#$%^&*+=-]|\.[\w])""")
    private val masked = Regex("""(?i)\b(?:passcode|passwd|pwd|client[_ -]?secret|session[_ -]?id)\b|[＊×]{3,}|[•●*＊]{2,}[\w-]+""")
    private val safetyDirective = Regex("""(?i)^(?:请)?(?:不要|禁止|不得|严禁)[^\n:=：]{0,32}(?:密码|密钥|凭据|口令)[。！.!]?$|^(?:never|do not) (?:log|store|share|print) (?:any )?(?:passwords?|secrets?|credentials?)[.!]?$""")

    fun safe(value: String): Boolean = value.isNotBlank() && !sensitive.containsMatchIn(value) &&
        !masked.containsMatchIn(value) && redactRunCredentials(value) == value && !mixedSecret.containsMatchIn(value)

    private const val GENERATED_ID = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/"
    private val sandboxPrefix = Regex("^(sandbox/)$GENERATED_ID|^(sandbox-outputs/)(?:$GENERATED_ID){2}")
    fun visiblePath(path: String): String = sandboxPrefix.replaceFirst(path, "$1$2")

    fun safeOutputPath(path: String, eligible: (String) -> Boolean): Boolean =
        visiblePath(path).split('/', '\\').all(eligible)

    fun safeJournalLabel(value: String): Boolean = !sensitive.containsMatchIn(value) &&
        !masked.containsMatchIn(value) && redactRunCredentials(value) == value

    fun safeQuote(value: String): Boolean = safe(value) || safetyDirective.matches(value.trim())

    // Each Unicode scalar is one FTS4 token. Phrase matching then includes infixes,
    // punctuation and single-character queries on Android versions without FTS5/trigram.
    fun tokens(text: String): String = text.lowercase(Locale.ROOT).codePoints().toArray().joinToString(" ") { "u" + it.toString(16) }
}
