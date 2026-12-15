package com.dshpocket.agent.core

/**
 * R27.13 page budget and user interrupt.
 *
 * One task may only look at so many pages, or change screen so many times, per
 * site or per app package. Reaching the cap returns an explicit code carrying
 * the used count and the cap, so the model can say exactly where it stopped
 * instead of quietly running out.
 *
 * Before turning a page the run dwells. A new user message interrupts that dwell
 * and the page is not turned.
 */
class PageBudget(
    private val defaultPageCap: Int = DEFAULT_PAGE_CAP,
    private val defaultScreenCap: Int = DEFAULT_SCREEN_CAP,
    private val overrides: Map<String, Int> = emptyMap(),
) {

    data class Reached(
        val code: String,
        val scope: String,
        val used: Int,
        val cap: Int,
    ) {
        fun content(): String =
            "{\"code\":\"" + code + "\",\"scope\":\"" + scope + "\",\"used\":" + used + ",\"cap\":" + cap + "}"
    }

    private val pages = LinkedHashMap<String, Int>()
    private val screens = LinkedHashMap<String, Int>()

    fun pageCap(scope: String): Int = overrides[scope] ?: defaultPageCap

    fun screenCap(scope: String): Int = overrides[scope] ?: defaultScreenCap

    fun pagesUsed(scope: String): Int = pages[scope] ?: 0

    fun screensUsed(scope: String): Int = screens[scope] ?: 0

    /** Count one page view. Returns a receipt when the cap is reached. */
    fun visitPage(scope: String): Reached? {
        val used = pagesUsed(scope) + 1
        pages[scope] = used
        val cap = pageCap(scope)
        return if (used > cap) Reached(PAGE_LIMIT, scope, used, cap) else null
    }

    /** Count one screen change. Returns a receipt when the cap is reached. */
    fun changeScreen(scope: String): Reached? {
        val used = screensUsed(scope) + 1
        screens[scope] = used
        val cap = screenCap(scope)
        return if (used > cap) Reached(SCREEN_LIMIT, scope, used, cap) else null
    }

    /** Would the next page view exceed the cap? Checked before acting, not after. */
    fun pageExhausted(scope: String): Boolean = pagesUsed(scope) >= pageCap(scope)

    fun screenExhausted(scope: String): Boolean = screensUsed(scope) >= screenCap(scope)

    fun reset() {
        pages.clear()
        screens.clear()
    }

    enum class Signal { NONE, USER_MESSAGE, CANCELLED }

    enum class DwellOutcome { ELAPSED, INTERRUPTED, CANCELLED }

    /**
     * Wait before turning a page.
     *
     * [signal] is polled every [sliceMs]; [sleep] is injected so this stays a
     * pure decision. A user message interrupts the dwell and the caller must not
     * turn the page.
     */
    fun dwell(
        waitMs: Long,
        signal: () -> Signal,
        sleep: (Long) -> Unit,
        sliceMs: Long = DEFAULT_SLICE_MS,
    ): DwellOutcome {
        var remaining = waitMs
        while (remaining > 0L) {
            when (signal()) {
                Signal.USER_MESSAGE -> return DwellOutcome.INTERRUPTED
                Signal.CANCELLED -> return DwellOutcome.CANCELLED
                Signal.NONE -> Unit
            }
            val slice = minOf(remaining, sliceMs.coerceAtLeast(1L))
            sleep(slice)
            remaining -= slice
        }
        return when (signal()) {
            Signal.USER_MESSAGE -> DwellOutcome.INTERRUPTED
            Signal.CANCELLED -> DwellOutcome.CANCELLED
            Signal.NONE -> DwellOutcome.ELAPSED
        }
    }

    companion object {
        const val PAGE_LIMIT = "page_limit"
        const val SCREEN_LIMIT = "screen_change_limit"
        const val DEFAULT_PAGE_CAP = 12
        const val DEFAULT_SCREEN_CAP = 24
        const val DEFAULT_SLICE_MS = 100L
    }
}