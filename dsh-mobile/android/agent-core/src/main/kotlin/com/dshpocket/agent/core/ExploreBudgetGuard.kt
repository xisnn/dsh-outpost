package com.dshpocket.agent.core

/** Counts model rounds (including rejected calls) and reserves the final three rounds for saving. */
class ExploreBudgetGuard {
    private val scrollsByPage = mutableMapOf<String, Int>()
    private var screenshots = 0
    var step = 0
        private set
    var loginWall = false
        private set

    val saving: Boolean get() = loginWall || step > EXPLORE_STEPS

    fun nextStep(): Boolean {
        if (step == MAX_STEPS) return false
        step++
        return true
    }

    fun foundLoginWall() { loginWall = true }

    fun reserve(tool: String, page: String?): String? {
        if (step !in 1..MAX_STEPS) return "EXPLORE_STEP_LIMIT"
        if (saving && tool != "app_playbook_save") return "EXPLORE_SAVE_REQUIRED"
        if (tool == "phone_screenshot") {
            if (screenshots == MAX_SCREENSHOTS) return "EXPLORE_SCREENSHOT_LIMIT"
            screenshots++
        }
        if (tool == "phone_scroll") {
            val key = page ?: return "EXPLORE_PAGE_UNVERIFIED"
            val used = scrollsByPage[key] ?: 0
            if (used == MAX_SCROLLS_PER_PAGE) return "EXPLORE_SCROLL_LIMIT"
            scrollsByPage[key] = used + 1
        }
        return null
    }

    companion object {
        const val MAX_STEPS = 10
        const val EXPLORE_STEPS = 7
        const val MAX_SCREENSHOTS = 3
        const val MAX_SCROLLS_PER_PAGE = 2
    }
}
