package com.dshpocket.agent.core

/** A snapshot contains only labels already allowed by screen policy. */
data class StepScreen(val pkg: String?, val display: Int, val window: Int, val fingerprint: String,
    val labels: List<String>, val complete: Boolean, val denial: String? = null) {
    fun changeFrom(before: StepScreen, expected: String?): String? = when {
        denial != null -> denial
        display != before.display -> "BACKGROUND_DISPLAY_LOST"
        pkg != before.pkg && pkg != expected -> "UNEXPECTED_PACKAGE"
        window != before.window && pkg == before.pkg -> "UNEXPECTED_WINDOW"
        else -> null
    }
}

data class StepWaitPolicy(val expect: String?, val gone: String?, val pkg: String?, val stable: Boolean, val timeoutMs: Long) {
    val required get() = expect != null || gone != null || pkg != null || stable

    companion object {
        fun parse(args: Map<*, *>): StepWaitPolicy {
            fun label(key: String): String? = args[key]?.let { require(it is String && it.isNotBlank() && it.length <= 200); it.trim() }
            val timeout = args["timeoutSeconds"] ?: 6
            require(timeout is Number && timeout.toDouble() in 1.0..15.0 && timeout.toDouble() % 1 == 0.0)
            val stable = args["wait_stable"] ?: false
            require(stable is Boolean)
            return StepWaitPolicy(label("expect"), label("expect_gone"), label("expect_package"), stable, timeout.toLong() * 1000)
        }
    }

    /** Read the event revision before sampling so changes during the read cannot be missed. */
    fun await(before: StepScreen, snapshot: () -> StepScreen, interrupted: () -> String?, now: () -> Long,
        revision: () -> Long, awaitEvent: (Long, Long) -> Unit): String? {
        val deadline = now() + timeoutMs
        var fingerprint: String? = null
        var quietSince = now()
        while (true) {
            interrupted()?.let { return it }
            val event = revision()
            val current = snapshot()
            current.changeFrom(before, pkg)?.let { return it }
            val time = now()
            if (time > deadline) return "WAIT_TIMEOUT"
            if (fingerprint != current.fingerprint) { fingerprint = current.fingerprint; quietSince = time }
            val matches = (pkg == null || current.pkg == pkg) &&
                (expect == null || current.labels.any { expect in it }) &&
                (gone == null || current.complete && current.labels.any { it.isNotBlank() } && current.labels.none { gone in it })
            if (matches && (!stable || time - quietSince >= 350)) return interrupted()
            if (time >= deadline) return "WAIT_TIMEOUT"
            val delay = if (stable && matches) minOf(350 - (time - quietSince), deadline - time) else deadline - time
            val earliest = time + minOf(delay, 80L)
            awaitEvent(event, minOf(delay, 250L))
            while (true) {
                interrupted()?.let { return it }
                val remaining = earliest - now()
                if (remaining <= 0) break
                awaitEvent(revision(), remaining)
            }
        }
    }
}
