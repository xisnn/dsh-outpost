package com.dshpocket.agent.core

import java.net.URI
import java.util.Calendar
import java.util.TimeZone

/**
 * Pure JVM safety and validation helpers for standalone mobile assistant tools
 * (URL launch, local reminder scheduling, and slash skill slugs).
 */
object LocalActionUrlPolicy {
    private val ALLOWED_SCHEMES = setOf("https", "http", "mailto", "geo")
    private val PAYMENT_SCHEMES = setOf("alipays", "alipay", "weixin", "wechat", "upi", "paytm", "unionpay")
    private const val MAX_URL_LENGTH = 2048

    data class UrlValidation(
        val allowed: Boolean,
        val normalizedUrl: String? = null,
        val isPaymentScheme: Boolean = false,
        val error: String? = null,
    )

    fun isPaymentScheme(rawUrl: String?): Boolean {
        val trimmed = rawUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return false
        val colon = trimmed.indexOf(':')
        if (colon <= 0) return false
        val scheme = trimmed.substring(0, colon).trim().lowercase()
        return scheme in PAYMENT_SCHEMES
    }

    fun validateUrl(rawUrl: String?): UrlValidation {
        val trimmed = rawUrl?.trim() ?: ""
        if (trimmed.isEmpty()) {
            return UrlValidation(allowed = false, error = "url cannot be empty")
        }
        if (trimmed.length > MAX_URL_LENGTH) {
            return UrlValidation(allowed = false, error = "url exceeds $MAX_URL_LENGTH characters")
        }
        if (SoulPersonaPolicy.reserved(trimmed)) return UrlValidation(allowed = false, error = SoulPersonaPolicy.RESERVED)
        if (isPaymentScheme(trimmed) || BrowserSecurityPolicy.isFinancialUrl(trimmed)) {
            return UrlValidation(
                allowed = false,
                isPaymentScheme = true,
                error = "payment URI scheme is hard-denied",
            )
        }
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            return UrlValidation(allowed = false, error = "invalid URL syntax")
        }
        val scheme = uri.scheme?.trim()?.lowercase()
        if (scheme.isNullOrEmpty()) {
            return UrlValidation(allowed = false, error = "URL scheme is required")
        }
        if (scheme in PAYMENT_SCHEMES) {
            return UrlValidation(
                allowed = false,
                isPaymentScheme = true,
                error = "payment URI scheme is hard-denied",
            )
        }
        if (scheme !in ALLOWED_SCHEMES) {
            return UrlValidation(allowed = false, error = "unsupported URL scheme: $scheme")
        }
        if (scheme == "http" || scheme == "https") {
            if (uri.host.isNullOrBlank()) {
                return UrlValidation(allowed = false, error = "$scheme URL must include a host")
            }
        } else if (uri.schemeSpecificPart.isNullOrBlank()) {
            return UrlValidation(allowed = false, error = "$scheme URL cannot be empty")
        }
        return UrlValidation(allowed = true, normalizedUrl = trimmed)
    }
}

object ReminderSchedulePolicy {
    const val MIN_DELAY_SECONDS = 5L
    const val MAX_DELAY_SECONDS = 7L * 24L * 3600L
    const val MAX_TITLE_CHARS = 80
    const val MAX_BODY_CHARS = 400

    data class ValidatedReminder(
        val title: String,
        val body: String,
        val delaySeconds: Long,
        val triggerAtMs: Long,
    )

    fun validate(
        title: String?,
        body: String?,
        delaySeconds: Long,
        nowMs: Long = System.currentTimeMillis(),
    ): ValidatedReminder {
        val cleanTitle = title?.trim() ?: ""
        require(cleanTitle.isNotEmpty()) { "reminder title is required" }
        require(cleanTitle.length <= MAX_TITLE_CHARS) {
            "reminder title must be at most $MAX_TITLE_CHARS characters"
        }
        val cleanBody = body?.trim() ?: ""
        require(cleanBody.length <= MAX_BODY_CHARS) {
            "reminder body must be at most $MAX_BODY_CHARS characters"
        }
        require(delaySeconds in MIN_DELAY_SECONDS..MAX_DELAY_SECONDS) {
            "delaySeconds must be between $MIN_DELAY_SECONDS and $MAX_DELAY_SECONDS"
        }
        return ValidatedReminder(
            title = cleanTitle,
            body = cleanBody,
            delaySeconds = delaySeconds,
            triggerAtMs = nowMs + delaySeconds * 1000L,
        )
    }
}

object SkillSlugPolicy {
    private val SLUG_REGEX = Regex("^[a-z0-9][a-z0-9_-]{1,31}$")

    fun normalize(raw: String?): String {
        val clean = raw?.trim()?.removePrefix("/")?.trim()?.lowercase() ?: ""
        require(clean.length in 2..32) { "skill slug must be 2-32 characters" }
        require(SLUG_REGEX.matches(clean)) {
            "skill slug must start with [a-z0-9] and contain only [a-z0-9_-]"
        }
        return clean
    }
}

object SkillRoutineSchedulePolicy {
    private const val MIN_FUTURE_BUFFER_MS = 5_000L

    fun computeNextDailyTriggerMs(
        hour: Int,
        minute: Int,
        nowMs: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault(),
    ): Long {
        require(hour in 0..23) { "daily hour must be 0-23" }
        require(minute in 0..59) { "daily minute must be 0-59" }
        val cal = Calendar.getInstance(timeZone).apply {
            timeInMillis = nowMs
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            if (timeInMillis <= nowMs + MIN_FUTURE_BUFFER_MS) {
                add(Calendar.DAY_OF_YEAR, 1)
            }
        }
        return cal.timeInMillis
    }
}
