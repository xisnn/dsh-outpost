package com.dshpocket.agent

import android.util.Base64
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.AppPlaybookExplorer
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolStatus

/** Binds exploration to the display acquired for this run. Every device operation takes that ID. */
internal class PlaybookLearningPhone(
    private val settings: AgentSettingsStore,
    private val controller: BackgroundDisplayController,
    private val displayId: Int,
    private val packageName: String,
    private val cancelled: () -> Boolean,
) {
    private var published: PhoneSnapshot? = null
    private var markedElements: Set<String>? = null
    private val service get() = OutpostAccessibilityService.instance
    private fun ready() = controller.hasLearningDisplay(displayId) && service != null && !cancelled()
    private fun snapshot() = if (ready()) service?.explorationScreen(displayId) else null

    fun page(): AppPlaybookExplorer.Page {
        check(ready()) { if (cancelled()) "CANCELLED" else "BACKGROUND_DISPLAY_LOST" }
        val screen = snapshot()?.takeIf { it.packageName == packageName } ?: return AppPlaybookExplorer.Page(null)
        return AppPlaybookExplorer.Page(screen.explorePageKey, loginWall = loginWall(screen))
    }

    fun context(call: ToolCall, risk: ToolRisk): ActionSafetyPolicy.ActionContext {
        val screen = if (call.name.startsWith("phone_")) snapshot() else null
        val target = screen?.elements?.firstOrNull { it.id == call.arguments["element"] }
        return ActionSafetyPolicy.ActionContext(
            toolName = call.name, risk = risk, arguments = call.arguments, explorePackage = packageName,
            blockedPackages = settings.blockedPackages(),
            screenPackage = screen?.packageName, screenVerified = screen != null && screen.error == null,
            screenSensitive = screen?.sensitive == true, screenSensitiveReason = screen?.sensitiveReason,
            targetResolved = target?.enabled == true, targetClickable = target != null,
            targetText = target?.text, targetDescription = target?.description, targetHintText = target?.hintText,
            targetResourceId = target?.resourceId, targetPassword = target?.isPassword == true,
            targetEditable = target?.editable == true,
        )
    }

    fun execute(tool: AgentTool, call: ToolCall): ToolOutput {
        if (packageName in settings.blockedPackages()) return failure("APP_BLOCKED")
        if (!ready()) return failure(if (cancelled()) "CANCELLED" else "BACKGROUND_DISPLAY_LOST")
        val verdict = ActionSafetyPolicy.evaluate(context(call, tool.risk))
        if (verdict.tier != ActionSafetyPolicy.Tier.AUTONOMOUS) return failure(verdict.code)
        val current = snapshot()
        if (current?.packageName == packageName && loginWall(current) && call.name != "app_playbook_save") {
            return failure("EXPLORE_SAVE_REQUIRED")
        }
        return when (call.name) {
            "phone_open" -> navigate(packageName)
            "phone_key" -> navigate(null)
            "phone_screen" -> publish()
            "phone_screenshot" -> screenshot()
            "phone_tap", "phone_scroll" -> {
                if (call.name == "phone_tap" && markedElements?.contains(call.arguments["element"]) == false) {
                    return failure(ActionSafetyPolicy.EXPLORE_WRITE_DENIED)
                }
                val result = service?.exploreNavigation(displayId, packageName, call, published) { !ready() }
                    ?: "ACCESSIBILITY_NOT_CONNECTED"
                if (result == "OK") observeNavigation() else failure(result)
            }
            "app_playbook_get", "app_playbook_save" -> tool.execute(call)
            else -> failure(ActionSafetyPolicy.EXPLORE_WRITE_DENIED)
        }
    }

    private fun navigate(destination: String?): ToolOutput {
        val result = controller.navigateLearningDisplay(displayId, destination)
        return if (result == "OK") observeNavigation(attempts = if (destination == null) 8 else 20) else failure(result)
    }

    private fun observeNavigation(attempts: Int = 8): ToolOutput {
        published = null
        markedElements = null
        // Starting an activity can return before its accessibility window appears.
        repeat(attempts) {
            Thread.sleep(300)
            if (packageName in settings.blockedPackages()) return failure("APP_BLOCKED")
            if (!ready()) return failure(if (cancelled()) "CANCELLED" else "BACKGROUND_DISPLAY_LOST")
            val screen = snapshot()
            if (screen?.packageName == packageName && loginWall(screen)) return failure("EXPLORE_SAVE_REQUIRED")
            verified(screen)?.let { return publish(it) }
        }
        return ToolOutput(ToolStatus.OK, "Navigated. Target window is not available for inspection. Use Back or reopen the selected app.")
    }

    private fun verified(screen: PhoneSnapshot?) = screen?.takeIf {
        it.packageName == packageName && it.error == null && !it.sensitive && !it.locked && !loginWall(it)
    }

    private fun publish(): ToolOutput {
        val screen = verified(snapshot()) ?: return failure(ActionSafetyPolicy.EXPLORE_WRITE_DENIED)
        return publish(screen)
    }

    private fun publish(screen: PhoneSnapshot): ToolOutput {
        published = screen
        markedElements = null
        return ToolOutput(ToolStatus.OK, PhoneBridge.screenJson(screen))
    }

    private fun screenshot(): ToolOutput {
        val before = verified(snapshot()) ?: return failure(ActionSafetyPolicy.EXPLORE_WRITE_DENIED)
        val reader = service ?: return failure("ACCESSIBILITY_NOT_CONNECTED")
        val revision = reader.windowRevision
        val visible = reader.unobscuredBounds(displayId, before.windowId, false) ?: return failure("SCREEN_REDACTION_UNAVAILABLE")
        val shot = controller.captureScreenshotJpeg(displayId) ?: service?.captureDisplayJpeg(displayId)?.getOrNull()
            ?: return failure("EXPLORE_SCREENSHOT_UNAVAILABLE")
        val after = verified(snapshot()) ?: return failure(ActionSafetyPolicy.EXPLORE_WRITE_DENIED)
        if (service !== reader || revision != reader.windowRevision || visible != reader.unobscuredBounds(displayId, after.windowId, false) ||
            before.windowId != after.windowId || OutpostAccessibilityService.fingerprintOf(before) != OutpostAccessibilityService.fingerprintOf(after)) {
            return failure("SCREEN_CHANGED_DURING_CAPTURE")
        }
        val (bytes, dimensions) = shot
        val displaySize = service?.resolveDisplaySize(displayId) ?: dimensions
        val safe = SomScreenshotRenderer.redact(PhoneScreenshotResult(
            jpegBytes = bytes, width = dimensions.first, height = dimensions.second, displayId = displayId,
            displayWidth = displaySize.first, displayHeight = displaySize.second,
        ), after, visible) ?: return failure("SCREEN_REDACTION_UNAVAILABLE")
        val marked = SomScreenshotRenderer.render(safe, after)
        published = if (marked != null) after else null
        markedElements = marked?.elementIds
        return ToolOutput(
            ToolStatus.OK, marked?.legend ?: "Captured target window. Use phone_screen to find element IDs.",
            images = listOf(ModelImagePart("image/jpeg", Base64.encodeToString(marked?.jpegBytes ?: safe.jpegBytes ?: return failure("SCREENSHOT_EMPTY"), Base64.NO_WRAP))),
        )
    }

    private fun loginWall(screen: PhoneSnapshot): Boolean {
        val labels = screen.elements.map { "${it.text} ${it.description}".trim() }
        return labels.any(LOGIN_WALL::containsMatchIn) ||
            (screen.elements.any { it.isPassword || it.editable } && labels.any(LOGIN_CONTROL::matches))
    }

    private fun failure(code: String) = ToolOutput(
        if (code == ActionSafetyPolicy.EXPLORE_WRITE_DENIED || code == "PAYMENT_HARD_DENIED" || code == "APP_BLOCKED") ToolStatus.DENIED else ToolStatus.ERROR,
        code,
    )

    companion object {
        private val LOGIN_WALL = Regex("请先登录|必须登录|需要登录|登录后.{0,8}(?:继续|查看|使用)|登录继续|登录才能|sign in to|log in to|login required", RegexOption.IGNORE_CASE)
        private val LOGIN_CONTROL = Regex("登录|立即登录|一键登录|手机号登录|sign in|log in|login", RegexOption.IGNORE_CASE)
    }
}
