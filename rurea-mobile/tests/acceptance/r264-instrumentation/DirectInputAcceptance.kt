package com.dshpocket.acceptance

import android.app.UiAutomation
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.OutpostAccessibilityService
import com.dshpocket.agent.background.BackgroundDisplayBinderProvider
import com.dshpocket.agent.background.BackgroundDisplayController
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DirectInputAcceptance {
    @Test fun normalMissingAndSensitiveOnOwnedDisplay() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val ctx = inst.targetContext
        val pkg = ctx.packageName
        require(pkg == "com.dshoutpost.p1.r264" && android.os.Build.MODEL.contains("sdk_gphone"))
        val ui = inst.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        fun shell(command: String): String = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).bufferedReader().use { it.readText().trim() }
        fun until(message: String, check: () -> Boolean) {
            val end = SystemClock.elapsedRealtime() + 20000
            while (!check()) { assertTrue(message, SystemClock.elapsedRealtime() < end); SystemClock.sleep(200) }
        }
        fun receipt(label: String, result: JSONObject, code: String) {
            inst.sendStatus(0, Bundle().apply { putString("r264", "$label $result") })
            assertEquals(label, code, result.getString("code")); assertEquals(code == "OK", result.getBoolean("ok"))
        }
        // This test owns a fresh accessibility configuration on the managed emulator.
        require(shell("settings get secure enabled_accessibility_services") == "null")
        val controller = BackgroundDisplayController.get(ctx)
        try {
            val session = BackgroundDisplayBinderProvider.armPendingToken(ctx)
            val script = controller.buildDaemonLaunchCommand(pkg, ctx.applicationInfo.sourceDir, session.authority, session.token)
            val pipes = ui.executeShellCommandRw("sh")
            ParcelFileDescriptor.AutoCloseOutputStream(pipes[1]).bufferedWriter().use { it.write(script); it.newLine() }
            ParcelFileDescriptor.AutoCloseInputStream(pipes[0]).use { it.readBytes() }
            assertNotNull("authenticated helper registration", session.await(12000))
            controller.start(false)
            until("secondary display frame") { controller.activeDisplayId() > 0 && controller.status().optBoolean("frameAvailable") }
            val id = controller.activeDisplayId()
            val fixture = inst.context.packageName
            shell("am start -W --display $id -n $fixture/com.dshpocket.acceptance.DirectPage")
            until("fixture in foreground") { controller.foregroundAppInfo().optString("packageName") == fixture }
            receipt("missing tap display=$id", controller.injectDirectTap(0.4,0.4,id), "PAGE_UNVERIFIED")
            receipt("missing swipe", controller.injectDirectSwipe(0.5,0.7,0.5,0.3,450,id), "PAGE_UNVERIFIED")
            shell("settings put secure enabled_accessibility_services $pkg/com.dshpocket.agent.OutpostAccessibilityService")
            shell("settings put secure accessibility_enabled 1")
            fun page() = OutpostAccessibilityService.instance?.snapshotSummary(id)
            until("readable synthetic page") { page()?.elements?.any { it.text.contains("Open sample form", true) } == true }
            val rect = page()!!.elements.first { it.text.contains("Open sample form", true) }.bounds
            val size = requireNotNull(controller.currentDisplaySize(id))
            receipt("ordinary tap", controller.injectDirectTap(rect.centerX().toDouble() / size.first,
                rect.centerY().toDouble() / size.second, id), "OK")
            until("fixture acknowledged tap") { page()?.elements?.any { it.text.contains("Tap received", true) } == true }
            receipt("ordinary swipe", controller.injectDirectSwipe(0.5, 0.75, 0.5, 0.25, 450, id), "OK")
            until("scroll changed visible rows") { page()?.elements?.let { rows ->
                rows.any { it.text.startsWith("Sample row") } && rows.none { it.text.contains("Tap received", true) }
            } == true }
            inst.sendStatus(0, Bundle().apply { putString("fixture", shell("am start -W --display $id -n $fixture/com.dshpocket.acceptance.SampleLogin")) })
            until("sample login visible") { page()?.elements?.any { it.text == "登录验证" || it.isPassword } == true }
            val reason = if (page()!!.elements.any { it.isPassword }) "PASSWORD_FIELD_BLOCKED" else "SENSITIVE_SCREEN_BLOCKED"
            receipt("sensitive tap", controller.injectDirectTap(0.4,0.4,id), reason)
            receipt("sensitive swipe", controller.injectDirectSwipe(0.5,0.7,0.5,0.3,450,id), reason)
            assertTrue(page()!!.elements.any { it.isPassword || it.text == "登录验证" })
            receipt("verified password page back", controller.injectDirectKey("back", id), "OK")
        } finally {
            controller.stop()
            shell("settings delete secure enabled_accessibility_services")
            shell("settings put secure accessibility_enabled 0")
        }
    }
}
