package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DisplayDialogGuardTest {
    @Test
    fun knownSystemSecurityPackagesAreRecognized() {
        for (pkg in listOf(
            "com.miui.securitycenter",
            "com.miui.packageinstaller",
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.vivo.appfilter",
        )) {
            assertTrue(pkg, DisplayDialogGuard.isSystemSecurityPackage(pkg))
        }
        assertTrue(DisplayDialogGuard.isSystemSecurityPackage("com.miui.securitycenter.remote"))
    }

    @Test
    fun ordinaryPackagesAreNotSystemSecurity() {
        assertFalse(DisplayDialogGuard.isSystemSecurityPackage("tv.danmaku.bili"))
        assertFalse(DisplayDialogGuard.isSystemSecurityPackage("com.example.r16fixture"))
        assertFalse(DisplayDialogGuard.isSystemSecurityPackage("com.android.settings"))
        assertFalse(DisplayDialogGuard.isSystemSecurityPackage(null))
        assertFalse(DisplayDialogGuard.isSystemSecurityPackage("  "))
    }

    @Test
    fun idleDisplayIsReleasedBeforeSystemAuthorization() {
        assertEquals(
            DisplayDialogGuard.AuthDecision.RELEASE_IDLE_DISPLAY,
            DisplayDialogGuard.beforeSystemAuthorization(agentTaskRunning = false, backgroundDisplayActive = true),
        )
    }

    @Test
    fun aRunningTaskMustBeStoppedFirst() {
        assertEquals(
            DisplayDialogGuard.AuthDecision.STOP_TASK_FIRST,
            DisplayDialogGuard.beforeSystemAuthorization(agentTaskRunning = true, backgroundDisplayActive = true),
        )
    }

    @Test
    fun withoutADisplayAuthorizationProceedsRegardlessOfRunState() {
        assertEquals(
            DisplayDialogGuard.AuthDecision.PROCEED,
            DisplayDialogGuard.beforeSystemAuthorization(agentTaskRunning = false, backgroundDisplayActive = false),
        )
        assertEquals(
            DisplayDialogGuard.AuthDecision.PROCEED,
            DisplayDialogGuard.beforeSystemAuthorization(agentTaskRunning = true, backgroundDisplayActive = false),
        )
    }

    @Test
    fun aSecurityWindowOnTheVirtualDisplayYieldsToMain() {
        assertEquals(
            DisplayDialogGuard.WindowVerdict.YIELD_TO_MAIN,
            DisplayDialogGuard.onVirtualDisplayWindow("com.miui.securitycenter", 7),
        )
        assertEquals(
            DisplayDialogGuard.WindowVerdict.YIELD_TO_MAIN,
            DisplayDialogGuard.onVirtualDisplayWindow("com.android.packageinstaller", 2),
        )
    }

    @Test
    fun ordinaryWindowsAndMainDisplayWindowsDoNotYield() {
        assertEquals(
            DisplayDialogGuard.WindowVerdict.NONE,
            DisplayDialogGuard.onVirtualDisplayWindow("com.example.r16fixture", 7),
        )
        assertEquals(
            DisplayDialogGuard.WindowVerdict.NONE,
            DisplayDialogGuard.onVirtualDisplayWindow("com.miui.securitycenter", 0),
        )
        assertEquals(
            DisplayDialogGuard.WindowVerdict.NONE,
            DisplayDialogGuard.onVirtualDisplayWindow(null, 7),
        )
    }

    @Test
    fun hintsNeverOfferToBypassSystemConfirmations() {
        assertTrue(DisplayDialogGuard.YIELD_HINT.contains("绝不会自动点击"))
        assertTrue(DisplayDialogGuard.YIELD_HINT.contains("我来处理"))
        assertTrue(DisplayDialogGuard.AUTH_RELEASE_HINT.contains("主屏"))
        assertTrue(DisplayDialogGuard.AUTH_BLOCK_HINT.contains("先停止任务"))
    }
}
