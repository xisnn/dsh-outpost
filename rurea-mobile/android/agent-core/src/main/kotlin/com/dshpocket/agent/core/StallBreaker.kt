package com.dshpocket.agent.core

/**
 * R27.13 stall breaker.
 *
 * Four ways a run stops making progress, each with its own limit: repeating an
 * action that had no effect, circling back to screens already seen, re-reading
 * the same thing, and failing the same way over and over. Any of them trips a
 * circuit breaker instead of burning the remaining step budget.
 */
class StallBreaker(
    private val noEffectLimit: Int = DEFAULT_NO_EFFECT_LIMIT,
    private val circleLimit: Int = DEFAULT_CIRCLE_LIMIT,
    private val rereadLimit: Int = DEFAULT_REREAD_LIMIT,
    private val failureLimit: Int = DEFAULT_FAILURE_LIMIT,
) {

    enum class Kind { NO_EFFECT, CIRCLING, REREAD, FAILURE }

    data class Trip(
        val kind: Kind,
        val code: String,
        val key: String,
        val count: Int,
        val limit: Int,
    ) {
        fun content(): String = "{\"code\":\"" + code + "\",\"kind\":\"" + kind.name.lowercase() +
            "\",\"key\":\"" + key + "\",\"count\":" + count + ",\"limit\":" + limit + "}"
    }

    private val counts = LinkedHashMap<String, Int>()

    private fun bump(kind: Kind, key: String, limit: Int): Trip? {
        val slot = kind.name + ":" + key
        val next = (counts[slot] ?: 0) + 1
        counts[slot] = next
        return if (next >= limit) Trip(kind, codeFor(kind), key, next, limit) else null
    }

    /** An action that changed nothing on screen. */
    fun noteNoEffect(key: String): Trip? = bump(Kind.NO_EFFECT, key, noEffectLimit)

    /** A screen already seen in this task. */
    fun noteCircle(key: String): Trip? = bump(Kind.CIRCLING, key, circleLimit)

    /** The same read issued again. */
    fun noteReread(key: String): Trip? = bump(Kind.REREAD, key, rereadLimit)

    /** The same failure again. */
    fun noteFailure(key: String): Trip? = bump(Kind.FAILURE, key, failureLimit)

    /** A real change clears the no-effect counter for that key. */
    fun noteProgress(key: String) {
        counts.remove(Kind.NO_EFFECT.name + ":" + key)
        counts.remove(Kind.FAILURE.name + ":" + key)
    }

    fun count(kind: Kind, key: String): Int = counts[kind.name + ":" + key] ?: 0

    fun reset() = counts.clear()

    companion object {
        const val DEFAULT_NO_EFFECT_LIMIT = 3
        const val DEFAULT_CIRCLE_LIMIT = 4
        const val DEFAULT_REREAD_LIMIT = 3
        const val DEFAULT_FAILURE_LIMIT = 3

        fun codeFor(kind: Kind): String = when (kind) {
            Kind.NO_EFFECT -> "STALL_NO_EFFECT"
            Kind.CIRCLING -> "STALL_CIRCLING"
            Kind.REREAD -> "STALL_REREAD"
            Kind.FAILURE -> "STALL_CONSECUTIVE_FAILURE"
        }
    }
}