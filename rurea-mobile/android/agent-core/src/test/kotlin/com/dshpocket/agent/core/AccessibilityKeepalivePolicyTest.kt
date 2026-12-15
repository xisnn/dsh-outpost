package com.dshpocket.agent.core

import com.dshpocket.agent.core.AccessibilityKeepalivePolicy.ForegroundRecoveryAction
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy.ForegroundRecoveryInputs
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy.HostPackageState
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy.ShellChannelStatus
import com.dshpocket.agent.core.AccessibilityRepairMonitor.Observation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AccessibilityKeepalivePolicyTest {

    private val rureaComponent = "com.dshoutpost.p1.rurea/com.dshpocket.agent.OutpostAccessibilityService"

    @Test
    fun cellular5555KeepaliveCountsAsAvailableWhenAdbWifiDisabled() {
        val status = AccessibilityKeepalivePolicy.evaluateShellChannel(
            adbWifiEnabled = false,
            tcpKeepaliveAllowed = true,
            adbTcpPort = 5555,
            loopback5555Reachable = true,
        )
        assertEquals(ShellChannelStatus.AVAILABLE, status)
        assertTrue(
            AccessibilityKeepalivePolicy.shouldRetainDaemon(
                repairEnabled = true,
                channel = status,
                packageState = HostPackageState.ACTIVE,
            ),
        )
        assertEquals(
            Observation.CONNECTED,
            AccessibilityKeepalivePolicy.classifyObservation(
                channel = status,
                packageState = HostPackageState.ACTIVE,
                grantPresent = true,
                canRestoreGrant = true,
                serviceConnected = true,
                clientBindingLost = false,
                safeScreenContext = true,
            ),
        )
    }

    @Test
    fun cellular5555KeepaliveRespectsUserToggleAndRealSocket() {
        assertEquals(
            ShellChannelStatus.UNAVAILABLE,
            AccessibilityKeepalivePolicy.evaluateShellChannel(
                adbWifiEnabled = false,
                tcpKeepaliveAllowed = false,
                adbTcpPort = 5555,
                loopback5555Reachable = true,
            ),
        )
        assertEquals(
            ShellChannelStatus.UNAVAILABLE,
            AccessibilityKeepalivePolicy.evaluateShellChannel(
                adbWifiEnabled = false,
                tcpKeepaliveAllowed = true,
                adbTcpPort = null,
                loopback5555Reachable = true,
            ),
        )
        assertEquals(
            ShellChannelStatus.UNAVAILABLE,
            AccessibilityKeepalivePolicy.evaluateShellChannel(
                adbWifiEnabled = false,
                tcpKeepaliveAllowed = true,
                adbTcpPort = 5555,
                loopback5555Reachable = false,
            ),
        )
        assertEquals(
            ShellChannelStatus.AVAILABLE,
            AccessibilityKeepalivePolicy.evaluateShellChannel(
                adbWifiEnabled = true,
                tcpKeepaliveAllowed = false,
                adbTcpPort = null,
                loopback5555Reachable = false,
            ),
        )
        assertEquals(
            ShellChannelStatus.INDETERMINATE,
            AccessibilityKeepalivePolicy.evaluateShellChannel(
                adbWifiEnabled = null,
                tcpKeepaliveAllowed = true,
                adbTcpPort = null,
                loopback5555Reachable = false,
            ),
        )
    }

    @Test
    fun swipeUpCleanStoppedDisabledAndUninstalledNeverRetainedOrRecovered() {
        assertEquals(HostPackageState.ACTIVE, AccessibilityKeepalivePolicy.classifyHostPackage(true, true, false))
        assertEquals(HostPackageState.STOPPED, AccessibilityKeepalivePolicy.classifyHostPackage(true, true, true))
        assertEquals(HostPackageState.DISABLED, AccessibilityKeepalivePolicy.classifyHostPackage(true, false, false))
        assertEquals(HostPackageState.UNINSTALLED, AccessibilityKeepalivePolicy.classifyHostPackage(false, true, false))

        for (blockedState in listOf(HostPackageState.STOPPED, HostPackageState.DISABLED, HostPackageState.UNINSTALLED)) {
            assertFalse(
                AccessibilityKeepalivePolicy.shouldRetainDaemon(
                    repairEnabled = true,
                    channel = ShellChannelStatus.AVAILABLE,
                    packageState = blockedState,
                ),
            )
            assertEquals(
                Observation.NEEDS_CONFIRMATION,
                AccessibilityKeepalivePolicy.classifyObservation(
                    channel = ShellChannelStatus.AVAILABLE,
                    packageState = blockedState,
                    grantPresent = false,
                    canRestoreGrant = true,
                    serviceConnected = false,
                    clientBindingLost = true,
                    safeScreenContext = true,
                ),
            )
        }
        assertFalse(
            AccessibilityKeepalivePolicy.shouldRetainDaemon(
                repairEnabled = false,
                channel = ShellChannelStatus.AVAILABLE,
                packageState = HostPackageState.ACTIVE,
            ),
        )
    }

    @Test
    fun wipedGrantRecoversOnlyWhenPriorGrantAuthorizedAndSafeForeground() {
        assertEquals(
            Observation.NEEDS_CONFIRMATION,
            AccessibilityKeepalivePolicy.classifyObservation(
                channel = ShellChannelStatus.AVAILABLE,
                packageState = HostPackageState.ACTIVE,
                grantPresent = false,
                canRestoreGrant = false,
                serviceConnected = false,
                clientBindingLost = true,
                safeScreenContext = true,
            ),
        )
        assertEquals(
            Observation.AUTHORIZED,
            AccessibilityKeepalivePolicy.classifyObservation(
                channel = ShellChannelStatus.AVAILABLE,
                packageState = HostPackageState.ACTIVE,
                grantPresent = false,
                canRestoreGrant = true,
                serviceConnected = false,
                clientBindingLost = true,
                safeScreenContext = true,
            ),
        )
        assertEquals(
            Observation.PROTECTED,
            AccessibilityKeepalivePolicy.classifyObservation(
                channel = ShellChannelStatus.AVAILABLE,
                packageState = HostPackageState.ACTIVE,
                grantPresent = false,
                canRestoreGrant = true,
                serviceConnected = false,
                clientBindingLost = true,
                safeScreenContext = false,
            ),
        )
        assertEquals(
            Observation.SHELL_DISCONNECTED,
            AccessibilityKeepalivePolicy.classifyObservation(
                channel = ShellChannelStatus.INDETERMINATE,
                packageState = HostPackageState.ACTIVE,
                grantPresent = true,
                canRestoreGrant = true,
                serviceConnected = true,
                clientBindingLost = false,
                safeScreenContext = true,
            ),
        )
    }

    @Test
    fun safeRepairForegroundAllowsSelfAndHomeBlocksLockedSensitiveAndThirdParty() {
        val selfPkg = "com.dshoutpost.p1.rurea"
        assertTrue(
            AccessibilityKeepalivePolicy.isSafeRepairForeground(
                deviceLocked = false,
                keyguardLocked = false,
                screenInteractive = true,
                topPackage = selfPkg,
                topClassName = "com.dshpocket.MainActivity",
                homePackage = "com.miui.home",
                homeClassName = "com.miui.home.launcher.Launcher",
                selfPackage = selfPkg,
                sensitiveOrPayment = false,
            ),
        )
        assertTrue(
            AccessibilityKeepalivePolicy.isSafeRepairForeground(
                deviceLocked = false,
                keyguardLocked = false,
                screenInteractive = true,
                topPackage = "com.miui.home",
                topClassName = "com.miui.home.launcher.Launcher",
                homePackage = "com.miui.home",
                homeClassName = "com.miui.home.launcher.Launcher",
                selfPackage = selfPkg,
                sensitiveOrPayment = false,
            ),
        )
        assertFalse(
            AccessibilityKeepalivePolicy.isSafeRepairForeground(
                deviceLocked = false,
                keyguardLocked = true,
                screenInteractive = true,
                topPackage = selfPkg,
                topClassName = "com.dshpocket.MainActivity",
                homePackage = "com.miui.home",
                homeClassName = "com.miui.home.launcher.Launcher",
                selfPackage = selfPkg,
                sensitiveOrPayment = false,
            ),
        )
        assertFalse(
            AccessibilityKeepalivePolicy.isSafeRepairForeground(
                deviceLocked = false,
                keyguardLocked = false,
                screenInteractive = true,
                topPackage = "com.eg.android.AlipayGphone",
                topClassName = "com.eg.android.AlipayGphone.AlipayLogin",
                homePackage = "com.miui.home",
                homeClassName = "com.miui.home.launcher.Launcher",
                selfPackage = selfPkg,
                sensitiveOrPayment = true,
            ),
        )
        assertFalse(
            AccessibilityKeepalivePolicy.isSafeRepairForeground(
                deviceLocked = false,
                keyguardLocked = false,
                screenInteractive = true,
                topPackage = "com.android.settings",
                topClassName = "com.android.settings.SubSettings",
                homePackage = "com.miui.home",
                homeClassName = "com.miui.home.launcher.Launcher",
                selfPackage = selfPkg,
                sensitiveOrPayment = false,
            ),
        )
    }

    @Test
    fun foregroundRecoveryReconnectsDaemonVia5555WhenReopenedAfterSwipeClean() {
        val base = ForegroundRecoveryInputs(
            repairEnabled = true,
            accessibilityConnected = false,
            priorGrantAuthorized = true,
            systemGrantPresent = false,
            builtinPaired = true,
            tcpKeepaliveEnabled = true,
            hasLiveDaemonBinder = false,
            hasReachableConnectEndpoint = true,
            screenInteractive = true,
            keyguardLocked = false,
        )
        assertEquals(
            ForegroundRecoveryAction.RECONNECT_DAEMON_AND_REPAIR,
            AccessibilityKeepalivePolicy.decideForegroundRecovery(base),
        )
        assertEquals(
            ForegroundRecoveryAction.REPAIR_VIA_EXISTING_DAEMON,
            AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(hasLiveDaemonBinder = true)),
        )
    }

    @Test
    fun foregroundRecoveryBlocksWhenDisabledUnpairedNeverAuthorizedLockedOrNoEndpoint() {
        val base = ForegroundRecoveryInputs(
            repairEnabled = true,
            accessibilityConnected = false,
            priorGrantAuthorized = true,
            systemGrantPresent = false,
            builtinPaired = true,
            tcpKeepaliveEnabled = true,
            hasLiveDaemonBinder = false,
            hasReachableConnectEndpoint = true,
            screenInteractive = true,
            keyguardLocked = false,
        )
        assertEquals(ForegroundRecoveryAction.NONE, AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(repairEnabled = false)))
        assertEquals(ForegroundRecoveryAction.NONE, AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(accessibilityConnected = true)))
        assertEquals(
            ForegroundRecoveryAction.NONE,
            AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(priorGrantAuthorized = false, systemGrantPresent = false)),
        )
        assertEquals(ForegroundRecoveryAction.NONE, AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(builtinPaired = false)))
        assertEquals(ForegroundRecoveryAction.NONE, AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(hasReachableConnectEndpoint = false)))
        assertEquals(ForegroundRecoveryAction.NONE, AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(keyguardLocked = true)))
        assertEquals(ForegroundRecoveryAction.NONE, AccessibilityKeepalivePolicy.decideForegroundRecovery(base.copy(screenInteractive = false)))
    }

    @Test
    fun explicitSettingsRevocationDistinguishedFromRecentsSwipeClean() {
        assertTrue(AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(false, "com.android.settings"))
        assertTrue(AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(false, "com.miui.securitycenter"))
        assertFalse(AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(false, "com.miui.home"))
        assertFalse(AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(false, "com.dshoutpost.p1.rurea"))
        assertFalse(AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(false, null))
        assertFalse(AccessibilityKeepalivePolicy.isExplicitSettingsRevocation(true, "com.android.settings"))
    }

    @Test
    fun mergeAndRemoveServicePreserveOtherEnabledAccessibilityServices() {
        val talkBack = "com.google.android.marvin.talkback/.TalkBackService"
        assertEquals(rureaComponent, AccessibilityKeepalivePolicy.mergeServicePreservingOthers("null", rureaComponent))
        assertEquals(rureaComponent, AccessibilityKeepalivePolicy.mergeServicePreservingOthers("", rureaComponent))
        assertEquals(
            "$talkBack:$rureaComponent",
            AccessibilityKeepalivePolicy.mergeServicePreservingOthers(talkBack, rureaComponent),
        )
        assertEquals(
            "$talkBack:$rureaComponent",
            AccessibilityKeepalivePolicy.mergeServicePreservingOthers("$talkBack:$rureaComponent", rureaComponent),
        )
        assertTrue(AccessibilityKeepalivePolicy.containsService("$talkBack:$rureaComponent", rureaComponent))
        assertFalse(AccessibilityKeepalivePolicy.containsService("null", rureaComponent))
        assertEquals(talkBack, AccessibilityKeepalivePolicy.removeServicePreservingOthers("$talkBack:$rureaComponent", rureaComponent))
        assertEquals("", AccessibilityKeepalivePolicy.removeServicePreservingOthers(rureaComponent, rureaComponent))
        assertEquals(5555, AccessibilityKeepalivePolicy.parseAdbTcpPort("5555\n"))
        assertNull(AccessibilityKeepalivePolicy.parseAdbTcpPort(""))
        assertNull(AccessibilityKeepalivePolicy.parseAdbTcpPort("-1"))
        assertNull(AccessibilityKeepalivePolicy.parseAdbTcpPort("70000"))
    }
}
