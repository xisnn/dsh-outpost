package com.dshpocket.agent

import android.os.Handler
import android.os.Looper
import com.dshpocket.agent.core.CapsuleAttempt
import com.dshpocket.agent.core.CapsuleRequests
import com.dshpocket.agent.core.CapsuleSource
import com.dshpocket.agent.core.CapsuleSourceGuard
import com.dshpocket.agent.core.CapsuleSourceMatch
import com.dshpocket.agent.core.CapsuleWindow

internal class FloatingCardRequest<Result : Any>(
    private val service: OutpostAccessibilityService,
    private val onSourceChanged: () -> Unit,
    private val onSourceAvailabilityChanged: (Boolean) -> Unit,
    private val onError: (String) -> Unit,
    private val onResult: (Result) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val settings = AgentSettingsStore(service)
    private val requests = CapsuleRequests<Result>()
    private var watchdog: Runnable? = null
    private var sourceAvailable = true
    var source: CapsuleSourceGuard? = null
        private set

    fun bind(value: CapsuleSourceGuard) {
        dismiss()
        source = value
        sourceAvailable = true
    }

    fun dismiss() {
        source?.invalidate()
        source = null
        requests.cancel()
        clearWatchdog()
    }

    fun inspectWindow(window: CapsuleWindow?) {
        val guard = source ?: return
        if (!allowed(guard)) guard.invalidate()
        when (guard.observeWindow(window)) {
            CapsuleSourceMatch.CHANGED -> onSourceChanged()
            CapsuleSourceMatch.UNAVAILABLE -> updateAvailability(false)
            CapsuleSourceMatch.SAME -> Unit
        }
    }

    fun inspectSource(current: CapsuleSource?) {
        val guard = source ?: return
        if (!allowed(guard)) guard.invalidate()
        when (guard.observe(current)) {
            CapsuleSourceMatch.CHANGED -> onSourceChanged()
            CapsuleSourceMatch.UNAVAILABLE -> updateAvailability(false)
            CapsuleSourceMatch.SAME -> {
                updateAvailability(true)
                requests.take(current)?.let { result ->
                    clearWatchdog()
                    onResult(result)
                }
            }
        }
    }

    fun useSource(action: (CapsuleSourceGuard) -> Unit) {
        val guard = source ?: return
        val current = readSource(guard)
        inspectSource(current)
        if (source === guard && sourceAvailable) action(guard)
    }

    private fun updateAvailability(available: Boolean) {
        if (sourceAvailable == available) return
        sourceAvailable = available
        onSourceAvailabilityChanged(available)
    }

    fun start(
        onLoading: () -> Unit,
        submit: (CapsuleAttempt, () -> CapsuleSource?, (Result) -> Unit) -> Unit,
    ) {
        val guard = source ?: return
        val current = readSource(guard)
        val attempt = requests.start(guard, current)
        if (attempt == null) {
            if (guard.invalidated) onSourceChanged()
            else onError("暂时无法确认原页面，请返回后重试")
            return
        }
        clearWatchdog()
        updateAvailability(true)
        val timeout = Runnable {
            if (!requests.timeout(attempt)) return@Runnable
            watchdog = null
            if (guard.invalidated) onSourceChanged()
            else onError("生成超时，请点「重试」")
        }
        watchdog = timeout
        main.postDelayed(timeout, attempt.timeoutMs)
        onLoading()
        if (!requests.isCurrent(attempt)) return
        submit(attempt, { readSource(guard) }) { result ->
            main.post {
                if (!requests.isCurrent(attempt)) return@post
                requests.complete(attempt, result)
                inspectSource(readSource(guard))
            }
        }
    }

    private fun readSource(guard: CapsuleSourceGuard): CapsuleSource? {
        if (!allowed(guard)) {
            guard.invalidate()
            return null
        }
        return service.currentCapsuleSource(guard.source)
    }

    private fun allowed(guard: CapsuleSourceGuard): Boolean =
        !guard.invalidated && settings.capsuleVisible() && settings.overlayDataConsent() &&
            !service.isMainScreenLocked() && guard.source.window.packageName !in settings.blockedPackages()

    private fun clearWatchdog() {
        watchdog?.let(main::removeCallbacks)
        watchdog = null
    }
}
