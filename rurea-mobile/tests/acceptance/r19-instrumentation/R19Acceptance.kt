package com.dshpocket.agent

import androidx.test.uiautomator.By
import android.app.UiAutomation
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.UiDevice
import com.dshpocket.agent.background.BackgroundModeStore
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class R19Acceptance {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext
    private val runtime = AgentRuntime.get(app)
    private val fixtures = "com.example.rurea.r19fixture"
    private val evidence = File(app.filesDir,"r19-evidence").apply { mkdirs() }
    private val ui by lazy { UiDevice.getInstance(inst) }
    private fun until(label: String, ms: Long = 18000, condition: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + ms
        while (SystemClock.elapsedRealtime() < end) { if (condition()) return; Thread.sleep(80) }
        if (label.contains("control") || label.contains("composer")) {
            ui.takeScreenshot(File(evidence,"09-ui-error.png"))
        }
        error(label + ": " + runtime.snapshot().let { listOf(it.optString("phase"),it.optString("error"),it.optJSONArray("events")?.toString()?.takeLast(650)) })
    }
    private fun rows(a: JSONArray?) = (0 until (a?.length() ?: 0)).map { a!!.getJSONObject(it) }
    private fun events() = rows(runtime.snapshot().optJSONArray("events"))
    private fun thread() = rows(runtime.thread())
    private fun start(goal: String): String {
        val s = runtime.startCloud(goal); assertTrue(s.toString(),s.optBoolean("ok")); return s.getString("runId")
    }
    private fun idle() = until("run finalization") { !runtime.hasActiveRun() }
    private fun detail(name: String) = events().last { it.optString("toolName") == name && it.optString("type") == "tool_finished" }.getString("fullDetail")
    private fun save(name: String, value: Any) = File(evidence,name+".json").writeText(value.toString())
    private fun shot(name: String) { assertTrue(ui.takeScreenshot(File(evidence,name+".png"))) }
    private fun fixture(canvas: Boolean = false, review: Boolean = false) {
        ui.executeShellCommand("am force-stop " + fixtures)
        ui.executeShellCommand("am start -W -n " + fixtures + "/.FixtureActivity --ez canvas " + canvas + " --ez review " + review)
        until("fixture visible") { PhoneBridge.snapshot().let { it.packageName == fixtures && (canvas || it.elements.any { e -> e.text == "Ready" }) } }
        ui.waitForIdle(1000)
        if (canvas) {
            // A tree with zero text can also belong to the activity's launch window.
            // Wait for the canvas window and its bounds to settle before the OCR capture.
            var lastWindow: Pair<Int, Rect>? = null
            var stableSince = SystemClock.elapsedRealtime()
            until("canvas window settled") {
                val screen = PhoneBridge.snapshot()
                val window = OutpostAccessibilityService.instance?.unobscuredBounds(0, screen.windowId)
                    ?.takeIf { screen.packageName == fixtures && screen.elements.isEmpty() }
                    ?.let { screen.windowId to it }
                val now = SystemClock.elapsedRealtime()
                if (window != lastWindow || window == null) stableSince = now
                lastWindow = window
                now - stableSince >= 1000
            }
        }
    }
    private fun waiting() = until("second child waiting") { events().any { it.optString("type") == "tool_started" && it.optString("toolName") == "phone_wait_for" && it.optString("detail").endsWith("/2") } }
    private fun assertBatch(name: String, expected: List<String>, code: String? = null) {
        val result = JSONObject(detail("phone_do_steps")); save(name,result)
        assertEquals(result.toString(),expected,rows(result.getJSONArray("steps")).map { it.getString("status") })
        if (code != null) assertEquals(code,result.getString("reason"))
    }

    private fun control(label: String): AccessibilityNodeInfo? {
        val root = inst.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES).rootInActiveWindow ?: return null
        if (root.packageName != app.packageName) return null
        return root.findAccessibilityNodeInfosByText(label).firstOrNull { it.contentDescription?.toString()?.startsWith(label) == true && it.isVisibleToUser && it.isEnabled }
    }
    private fun scrollToMessage(text: String) {
        val width = ui.displayWidth
        val height = ui.displayHeight
        var settled = 0
        until("visible chat message " + text, 15000) {
            val root = inst.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES).rootInActiveWindow
            val row = root?.findAccessibilityNodeInfosByText(text)?.firstOrNull { node ->
                node.isVisibleToUser && (node.text?.contains(text) == true || node.contentDescription?.contains(text) == true)
            }
            val bounds = Rect().also { row?.getBoundsInScreen(it) }
            // RN can expose a row while it is still behind the composer or moving into view.
            if (bounds.height() >= 12 && bounds.top >= height / 12 && bounds.bottom <= height * 4 / 5) {
                settled++
            } else {
                settled = 0
                ui.swipe(width / 2, height * 2 / 3, width / 2, height / 4, 16)
            }
            Thread.sleep(250)
            settled >= 3
        }
    }
    private fun tapControl(label: String) {
        var target: AccessibilityNodeInfo? = null
        until("visible control " + label) { target = control(label); target != null }
        val rect = Rect().also(target!!::getBoundsInScreen)
        check(ui.click(rect.centerX(),rect.centerY()))
    }

    private fun assertReviewGuards() {
        val settings = AgentSettingsStore(app)
        fixture(review = true)
        val service = requireNotNull(OutpostAccessibilityService.instance)
        val tree = service.snapshot(0)
        val field = tree.elements.first { it.masked && !it.paymentTarget }
        assertFalse(PhoneBridge.screenJson(tree).contains("456789"))
        val payment = tree.elements.first { it.masked && it.paymentTarget }
        com.dshpocket.agent.core.ScreenGuard.beginModelTurn()
        val press = com.dshpocket.agent.core.PhoneGesture.parse(mapOf("action" to "long_press", "durationMs" to 500, "id" to payment.id))
        for (mode in listOf("strict", "balanced", "full_access")) {
            settings.setApprovalMode(mode)
            assertEquals("PAYMENT_HARD_DENIED", service.gestureBinding(press, 0).verdict?.code)
            assertEquals("PAYMENT_HARD_DENIED", service.tapCoordinates(payment.bounds.exactCenterX(), payment.bounds.exactCenterY()))
        }
        val shot = PhoneBridge.captureScreenshot(app)
        val visible = requireNotNull(service.unobscuredBounds(0, tree.windowId, false))
        val filtered = requireNotNull(SomScreenshotRenderer.redact(shot, tree, visible))
        assertNull(SomScreenshotRenderer.redact(shot, tree.copy(windowId = -1), visible))
        val bytes = requireNotNull(filtered.jpegBytes)
        val bitmap = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        try {
            val x = (field.bounds.exactCenterX() * bitmap.width / shot.displayWidth).toInt()
            val y = (field.bounds.exactCenterY() * bitmap.height / shot.displayHeight).toInt()
            assertTrue(android.graphics.Color.red(bitmap.getPixel(x,y)) < 10)
            if (visible.top > 0) assertTrue(android.graphics.Color.red(bitmap.getPixel(x,0)) < 10)
        } finally { bitmap.recycle() }
        assertTrue("Unreliable display metrics", SomScreenshotRenderer.redact(shot.copy(displayWidth = 1), tree, visible) == null)
        settings.setPackageBlocked(fixtures, true)
        try {
            assertEquals("APP_BLOCKED", runCatching { runtime.startAppPlaybookLearning(fixtures) }.exceptionOrNull()?.message)
            assertEquals("APP_BLOCKED", service.tapCoordinates(20f, 20f))
            assertEquals("APP_BLOCKED", service.gestureBinding(press, 0).verdict?.code)
        } finally { settings.setPackageBlocked(fixtures, false); settings.setApprovalMode("balanced") }
        assertTrue(settings.setApprovalMode("balanced").has("profiles"))
    }

    @Test fun r19() {
        check(app.packageName == "com.dshoutpost.p1.r19")
        Configurator.getInstance().waitForIdleTimeout = 180
        Configurator.getInstance().uiAutomationFlags = UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES
        check(ui.executeShellCommand("getprop ro.boot.qemu.avd_name").trim() == "cindy_EDF194E51D514C72AF6AC09BFD030477")
        evidence.listFiles()?.filter { it.isFile }?.forEach { check(it.delete()) }
        val settings = AgentSettingsStore(app)
        settings.save("OPENAI_COMPAT","http://127.0.0.1:28919/v1","r19-fixture","local-fixture")
        settings.setApprovalMode("balanced"); settings.setPackageBlocked(fixtures,false)
        BackgroundModeStore(app).setEnabled(false)
        until("accessibility binding",25000) { PhoneBridge.isConnected() }
        assertReviewGuards()
        runtime.createSession("R19 手机工具验收")
        fixture(); start("R19 batch"); idle(); assertBatch("01-batch",listOf("completed","completed")); shot("01-batch")
        fixture(); start("R19 payment"); idle(); assertBatch("02-payment",listOf("completed","aborted","skipped"),"PAYMENT_HARD_DENIED")
        fixture(); start("R19 blocked"); waiting(); settings.setPackageBlocked(fixtures,true)
        try { idle(); assertBatch("03-blocked", listOf("completed","aborted","skipped"),"APP_BLOCKED") } finally { settings.setPackageBlocked(fixtures,false) }
        fixture(); val id = start("R19 steer"); waiting()
        val then = SystemClock.elapsedRealtime(); val pending = runtime.startCloudWithAttachments("R19 adjust",null,id)
        assertEquals(1,pending.getJSONArray("pendingSteers").length()); idle(); assertTrue(SystemClock.elapsedRealtime()-then < 5000)
        assertBatch("04-steer",listOf("completed","aborted","skipped"),"skipped_for_new_message")
        assertTrue(thread().any { it.optString("steerStatus") == "applied" && it.optString("text") == "R19 adjust" })
        assertEquals("Adjusted task finished",thread().last().getString("text"))
        fixture(true); start("R19 OCR"); idle(); val screen = JSONObject(detail("phone_screen")); save("05-ocr",screen); shot("05-canvas")
        val lines = rows(screen.getJSONArray("ocrLines")); assertTrue(lines.toString(), lines.any { it.getString("text").contains("Open",true) && it.getJSONArray("bounds1000").length() == 4 }); assertTrue(lines.any { it.getString("text") == "[敏感文本已隐藏]" }); assertFalse(screen.toString().contains("4321"))
        fixture(); start("R19 stop"); waiting(); runtime.stop(); idle()
        val summary = thread().last().getString("text"); save("06-stop",JSONObject().put("text",summary))
        assertEquals(4,summary.lines().size); assertTrue(summary.contains("0 次")); assertTrue(summary.contains("等待界面")); assertFalse(summary.contains("Never appears")); start("R19 continue"); idle(); assertEquals("Resume point received",thread().last().getString("text"))

        // The final two runs exercise the production RN composer, chat history and Stop control.
        runtime.createSession("R19 对话验收")
        ui.executeShellCommand("am start -W -n " + app.packageName + "/com.dshpocket.SplashActivity")
        var composerSamples = 0
        until("chat composer after phone setup", 30000) {
            val defer = control("稍后设置")
            if (defer != null) {
                composerSamples = 0
                if (!defer.performAction(AccessibilityNodeInfo.ACTION_CLICK)) tapControl("稍后设置")
            } else if (control("消息输入框") != null) {
                composerSamples++
            } else {
                composerSamples = 0
            }
            Thread.sleep(200)
            composerSamples >= 3
        }
        fun send(value: String) {
            val editor = checkNotNull(control("消息输入框"))
            val input = android.os.Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,value) }
            check(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,input))
            tapControl("发送消息")
        }
        send("R19 network")
        until("consent or network fragment") { ui.hasObject(By.text("同意")) || runtime.snapshot().optString("streamText").contains("Working fragment") }
        ui.findObject(By.text("同意"))?.let {
            it.click()
            until("consent dismissed") { !ui.hasObject(By.text("同意")) && control("消息输入框") != null }
            tapControl("发送消息")
        }
        until("network fragment") { runtime.snapshot().optString("streamText").contains("Working fragment") }
        tapControl("下一轮处理"); send("R19 queued")
        until("queue") { runtime.snapshot().getJSONArray("queue").length() == 1 }
        tapControl("插话到当前轮"); send("R19 adjust")
        until("queue auto-start and finish") { thread().last().optString("text") == "Queued task finished" }
        assertTrue(thread().any { it.optString("text").contains("Working fragment") && it.optString("text").contains("被插话打断") }); assertFalse(runtime.thread().toString().contains("syntheticFixtureCredential")); save("07-dialogue",runtime.thread()); scrollToMessage("Queued task finished"); shot("07-steer-queue")
        send("R19 network"); until("stop fragment") { runtime.snapshot().optString("streamText").contains("Working fragment") }
        tapControl("打断当前回复"); idle(); until("stop record") { thread().last().optString("text").contains("0 次") }; scrollToMessage("已确认对外发送或写入 0 次"); shot("08-stop-ui")
    }
}
