package com.dshpocket.agent.core

data class SplashBounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width get() = right - left
    val height get() = bottom - top
    val centerX get() = left + width / 2
    val centerY get() = top + height / 2
    fun contains(x: Int, y: Int) = x in left until right && y in top until bottom

    fun badgeIn(frame: SplashBounds): Boolean {
        if (width <= 0 || height <= 0 || frame.width <= 0 || frame.height <= 0 ||
            left < frame.left || right > frame.right || top < frame.top || bottom > frame.bottom) return false
        return width <= frame.width * 0.36 && height <= frame.height * 0.13 &&
            width.toDouble() * height <= frame.width.toDouble() * frame.height * 0.035 &&
            (centerX - frame.left <= frame.width * 0.30 || frame.right - centerX <= frame.width * 0.30) &&
            (centerY - frame.top <= frame.height * 0.22 || frame.bottom - centerY <= frame.height * 0.22)
    }
}

object SplashSkipPolicy {
    val texts = listOf("跳过", "跳過", "skip", "关闭广告", "關閉廣告")
    val commonNames = listOf("splash_skip", "splash_skip_button", "ad_skip_button", "skip_ad", "tt_splash_skip_btn", "ksad_splash_skip_view")
    private val countdown = Regex("^(?:跳过|跳過|skip)(?: ?(?:[0-9]{1,2}[s秒]?|\\([0-9]{1,2}\\)))?$|^[0-9]{1,2}[s秒]? ?(?:跳过|跳過|skip)$", RegexOption.IGNORE_CASE)
    fun skipLabel(label: String) = label.length <= 8 && (label.trim() in texts || countdown.matches(label.trim()))
    fun queryIds(pkg: String, remembered: List<String>) = (remembered + commonNames.map { "$pkg:id/$it" }).distinct()

    fun source(pkg: String, node: QuickPassNode, remembered: List<String>, frame: SplashBounds?): String? {
        val label = node.targetLabel()
        if (label != null && !skipLabel(label)) return null
        if (node.bounds != null && frame != null && node.bounds.badgeIn(frame) &&
            node.labels().all(::skipLabel) && SplashSkipMemory.validId(pkg, node.resourceId)) {
            if (node.resourceId in remembered) return "memory"
            if (node.resourceId.substringAfter(":id/") in commonNames) return "common-id"
        }
        return if (label != null) "text" else null
    }

    fun allowsWindow(config: QuickPassConfig, pkg: String, taskDisplay: Int?, display: Int?, currentTask: Boolean,
        taskPackage: String?, protectedApp: Boolean, accessBlocked: Boolean, locked: Boolean): Boolean =
        config.allows(pkg, taskDisplay, display) && !protectedApp && !accessBlocked && !locked &&
            (config.scope != QuickPassScope.TASK_ONLY || (currentTask && (taskPackage == null || taskPackage == pkg)))

    fun clearGesturePoint(screen: QuickPassScreen, target: Int, bounds: SplashBounds): Boolean {
        val frame = screen.nodes.first().bounds ?: return false
        val ancestors = generateSequence(target) { screen.nodes[it].parent }.toSet()
        return screen.nodes.indices.none { i ->
            val node = screen.nodes[i]
            if (i in ancestors) node.editable || node.checkable || node.labels().any(QuickPassSafety::riskyText) ||
                QuickPassSafety.riskyText(node.resourceId.substringAfter(":id/")) ||
                (node.clickable && node.bounds?.badgeIn(frame) != true)
            else node.bounds?.contains(bounds.centerX, bounds.centerY) == true
        }
    }

    fun confirmsDeparture(sameVisit: Boolean, elapsedMs: Long) = sameVisit && elapsedMs in 350L..30_000L

    enum class FollowUp { FINISH, GESTURE, STOP }
    fun followUp(sameApp: Boolean, present: Boolean, sameButton: Boolean, safeBadge: Boolean, gestures: Int): FollowUp = when {
        !sameApp -> FollowUp.STOP
        !present -> FollowUp.FINISH
        sameButton && safeBadge && gestures in 0..1 -> FollowUp.GESTURE
        else -> FollowUp.STOP
    }
}
