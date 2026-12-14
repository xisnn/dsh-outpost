package com.dshpocket.agent.core

import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Display keys identify independently routable screens. One physical phone defaults to one seat. */
class PhoneSeatScheduler(private val seats: Int = 1, val maxRuns: Int = 4) {
    init { require(seats > 0 && maxRuns > 0) }

    enum class Admission { STARTED, SAME_THREAD, FULL }
    private data class Request(val run: String, val screen: String, val pkg: String?)
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private val threads = linkedMapOf<String, String>()
    private val holders = linkedMapOf<String, Request>()
    private val waiting = linkedMapOf<String, Request>()
    private val waitingOn = mutableMapOf<String, String?>()
    private val cancelled = mutableSetOf<String>()

    fun start(thread: String, run: String): Admission = lock.withLock {
        when {
            thread in threads.values -> Admission.SAME_THREAD
            threads.size >= maxRuns -> Admission.FULL
            else -> { require(run !in threads); threads[run] = thread; Admission.STARTED }
        }
    }

    private fun blocker(request: Request): Request? {
        val others = holders.values.filter { it.run != request.run }
        return others.firstOrNull { it.screen == request.screen || it.pkg == null || request.pkg == null || it.pkg == request.pkg }
            ?: others.firstOrNull().takeIf { others.size >= seats }
    }

    fun holderThread(run: String): String? = lock.withLock { waitingOn[run] }

    fun directionChanged() = lock.withLock { changed.signalAll() }

    fun owns(run: String?): Boolean = lock.withLock { run in holders }

    /** A waiter may be stopped before it even reaches this condition. Only finish releases a held screen. */
    fun acquire(run: String, screen: String = "phone", pkg: String? = null, timeoutMs: Long = Long.MAX_VALUE,
        superseded: () -> Boolean = { false }): Boolean = lock.withLock {
        if (run !in threads || run in cancelled) return false
        val request = Request(run, screen, pkg)
        if (run in holders) {
            if (blocker(request) != null) return false
            holders[run] = request
            changed.signalAll()
            return true
        }
        waiting[run] = request
        var remaining = java.util.concurrent.TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        try {
            while (run in waiting && !superseded()) {
                val blockedBy = blocker(request)
                val first = waiting.keys.first()
                if (first == run && blockedBy == null) {
                    holders[run] = request
                    return true
                }
                waitingOn[run] = blockedBy?.let { threads[it.run] } ?: waitingOn[first]
                if (remaining <= 0) return false
                remaining = changed.awaitNanos(remaining)
            }
            false
        } finally {
            waiting.remove(run)
            waitingOn.remove(run)
            changed.signalAll()
        }
    }

    fun cancel(run: String) = lock.withLock {
        if (run in threads) cancelled.add(run)
        waiting.remove(run)
        changed.signalAll()
    }

    fun finish(run: String) = lock.withLock {
        holders.remove(run)
        waiting.remove(run)
        threads.remove(run)
        cancelled.remove(run)
        changed.signalAll()
    }
}
