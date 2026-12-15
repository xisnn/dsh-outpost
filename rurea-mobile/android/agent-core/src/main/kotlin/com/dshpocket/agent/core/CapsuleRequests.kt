package com.dshpocket.agent.core

import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import okhttp3.Call

data class CapsuleWindow(val packageName: String, val id: Int)

data class CapsuleConversation(
    val title: String?,
    val messages: Set<String>,
    val identifiedMessages: Map<String, String> = emptyMap(),
) {
    internal fun sharesIdentifiedMessage(other: CapsuleConversation): Boolean =
        identifiedMessages.any { (id, text) -> other.identifiedMessages[id] == text }
}

data class CapsuleSource(val window: CapsuleWindow, val conversation: CapsuleConversation? = null)

enum class CapsuleSourceMatch { SAME, UNAVAILABLE, CHANGED }

class CapsuleSourceGuard(val source: CapsuleSource) {
    private val invalid = AtomicBoolean(false)
    val invalidated: Boolean get() = invalid.get()

    fun invalidate() { invalid.set(true) }

    fun observeWindow(window: CapsuleWindow?): CapsuleSourceMatch {
        if (window != null && window != source.window) invalidate()
        return when {
            invalidated -> CapsuleSourceMatch.CHANGED
            window == null -> CapsuleSourceMatch.UNAVAILABLE
            else -> CapsuleSourceMatch.SAME
        }
    }

    fun observe(current: CapsuleSource?): CapsuleSourceMatch {
        val window = observeWindow(current?.window)
        if (window != CapsuleSourceMatch.SAME || current == null) return window
        val expected = source.conversation
        val actual = current.conversation
        if (actual == null) return if (expected == null) CapsuleSourceMatch.SAME else CapsuleSourceMatch.UNAVAILABLE
        if (expected == null || expected.title != null && actual.title != null && expected.title != actual.title) {
            invalidate()
            return CapsuleSourceMatch.CHANGED
        }
        if (expected.sharesIdentifiedMessage(actual)) return CapsuleSourceMatch.SAME
        if (expected.title != actual.title) return CapsuleSourceMatch.UNAVAILABLE
        if (expected.identifiedMessages.isNotEmpty() && actual.identifiedMessages.isNotEmpty()) {
            invalidate()
            return CapsuleSourceMatch.CHANGED
        }
        return if (expected.messages == actual.messages) CapsuleSourceMatch.SAME else CapsuleSourceMatch.UNAVAILABLE
    }

    fun confirmsConversation(current: CapsuleSource?): Boolean {
        if (observe(current) != CapsuleSourceMatch.SAME) return false
        val expected = source.conversation ?: return false
        val actual = current?.conversation ?: return false
        return expected.title != null && expected.title == actual.title && expected.sharesIdentifiedMessage(actual)
    }

    fun <Editor : Any> writeIfCurrent(expected: Editor, readLive: () -> CapsuleEditor<Editor>?, write: (Editor) -> Boolean): Boolean {
        if (invalidated) return false
        val live = readLive() ?: return false
        return confirmsConversation(live.source) && live.node == expected && !invalidated && write(live.node)
    }
}

data class CapsuleEditor<Editor : Any>(val source: CapsuleSource, val node: Editor)

class CapsuleAttempt internal constructor(val source: CapsuleSourceGuard, val timeoutMs: Long) {
    private val started = System.nanoTime()
    private val cancelled = AtomicBoolean(false)
    private val task = AtomicReference<FutureTask<Unit>?>(null)
    private val call = AtomicReference<Call?>(null)

    val isCancelled get() = cancelled.get() || source.invalidated
    val expired get() = System.nanoTime() - started >= TimeUnit.MILLISECONDS.toNanos(timeoutMs)

    fun cancel() {
        cancelled.set(true)
        call.getAndSet(null)?.cancel()
        task.getAndSet(null)?.cancel(true)
    }

    fun requireActive(): Long {
        if (isCancelled) throw InterruptedIOException("capsule request cancelled")
        val remaining = TimeUnit.MILLISECONDS.toNanos(timeoutMs) - (System.nanoTime() - started)
        if (remaining <= 0) throw SocketTimeoutException("capsule request deadline exceeded")
        return TimeUnit.NANOSECONDS.toMillis(remaining).coerceAtLeast(1)
    }

    internal fun attachTask(value: FutureTask<Unit>) {
        task.set(value)
        if (isCancelled) task.getAndSet(null)?.cancel(true)
    }

    internal fun attachCall(value: Call) {
        call.set(value)
        if (isCancelled) call.getAndSet(null)?.cancel()
    }

    internal fun clearCall(value: Call) { call.compareAndSet(value, null) }
}

class CapsuleRequests<Result : Any>(private val timeoutMs: Long = 45_000) {
    private var active: CapsuleAttempt? = null
    private var completed: Result? = null

    fun start(source: CapsuleSourceGuard, current: CapsuleSource?): CapsuleAttempt? {
        if (source.observe(current) != CapsuleSourceMatch.SAME) return null
        cancel()
        return CapsuleAttempt(source, timeoutMs).also { active = it }
    }

    fun isCurrent(attempt: CapsuleAttempt) = active === attempt

    fun timeout(attempt: CapsuleAttempt): Boolean {
        if (!isCurrent(attempt)) return false
        cancel()
        return true
    }

    fun complete(attempt: CapsuleAttempt, result: Result) {
        if (isCurrent(attempt) && !attempt.isCancelled && !attempt.expired) completed = result
    }

    fun take(current: CapsuleSource?): Result? {
        val attempt = active ?: return null
        val result = completed ?: return null
        if (attempt.expired || attempt.source.observe(current) != CapsuleSourceMatch.SAME) return null
        active = null
        completed = null
        return result
    }

    fun cancel() {
        active?.cancel()
        active = null
        completed = null
    }
}

class CapsuleRequestExecutor(name: String) : AutoCloseable {
    private val executor = ThreadPoolExecutor(0, 2, 15, TimeUnit.SECONDS, SynchronousQueue()) { action ->
        Thread(action, name).apply { isDaemon = true }
    }

    fun submit(attempt: CapsuleAttempt, action: () -> Unit): Boolean {
        val task = FutureTask {
            if (!attempt.isCancelled) action()
        }
        attempt.attachTask(task)
        return try {
            executor.execute(task)
            true
        } catch (_: RejectedExecutionException) {
            task.cancel(false)
            false
        }
    }

    override fun close() { executor.shutdownNow() }
}
