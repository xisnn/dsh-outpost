package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MainScreenSpillPolicyTest {
    private fun window(
        since: Long = 1_000L,
        topBefore: Int = 1,
        handedOver: Boolean = false,
        userTaps: List<MainScreenSpillPolicy.Tap> = emptyList(),
    ) = MainScreenSpillPolicy.ActionWindow(
        since = since,
        topBefore = topBefore,
        handedOver = handedOver,
        selfPackages = setOf("com.dshoutpost.p1.rurea", "com.dshpocket"),
        homePackages = setOf("com.android.launcher", "com.miui.home"),
        userTaps = userTaps,
    )

    private fun arrival(
        taskId: Int = 20,
        packageName: String? = "com.example.target",
        at: Long = 1_500L,
        fromDisplay: Int = MainScreenSpillPolicy.UNKNOWN_DISPLAY,
        nowDisplay: Int = 0,
        standard: Boolean = true,
    ) = MainScreenSpillPolicy.Arrival(taskId, packageName, at, fromDisplay, nowDisplay, standard)

    @Test
    fun freshOrdinaryArrivalInsideTheActionWindowPullsBack() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.PULL_BACK,
            MainScreenSpillPolicy.decide(arrival(), window()),
        )
    }

    @Test
    fun arrivalsOutsideTheWindowAreIgnored() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(at = 999L), window()),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(at = 4_001L), window()),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.PULL_BACK,
            MainScreenSpillPolicy.decide(arrival(at = 4_000L), window()),
        )
    }

    @Test
    fun handedOverTakeoverNeverPullsAnythingBack() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(), window(handedOver = true)),
        )
    }

    @Test
    fun rureaItselfAndHomeAreNeverSpill() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(packageName = "com.dshpocket"), window()),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(packageName = "com.miui.home"), window()),
        )
    }

    @Test
    fun unknownPackageAndNonStandardTasksAreIgnored() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(packageName = null), window()),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(standard = false), window()),
        )
    }

    @Test
    fun systemSecurityDialogsStayForTheUser() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER,
            MainScreenSpillPolicy.decide(
                arrival(packageName = "com.miui.securitycenter"),
                window(),
                MainScreenSpillPolicy.WindowKind(systemSecurityDialog = true),
            ),
        )
    }

    @Test
    fun systemPickersStayForTheUser() {
        assertTrue(MainScreenSpillPolicy.isSystemPickerPackage("android"))
        assertFalse(MainScreenSpillPolicy.isSystemPickerPackage("com.example.target"))
        assertEquals(
            MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER,
            MainScreenSpillPolicy.decide(
                arrival(packageName = "android"),
                window(),
                MainScreenSpillPolicy.WindowKind(systemPicker = true),
            ),
        )
    }

    @Test
    fun authenticatorsAndPasswordWindowsStayForTheUser() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER,
            MainScreenSpillPolicy.decide(arrival(), window(), MainScreenSpillPolicy.WindowKind(authenticator = true)),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER,
            MainScreenSpillPolicy.decide(arrival(), window(), MainScreenSpillPolicy.WindowKind(passwordField = true)),
        )
    }

    @Test
    fun userDrivenNavigationBeforeTheArrivalIsNotSpill() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(
                arrival(),
                window(userTaps = listOf(MainScreenSpillPolicy.Tap(1_200L, "com.android.launcher"))),
            ),
        )
    }

    @Test
    fun aUserAlreadyOperatingTheArrivedAppKeepsIt() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER,
            MainScreenSpillPolicy.decide(
                arrival(),
                window(userTaps = listOf(MainScreenSpillPolicy.Tap(1_800L, "com.example.target"))),
            ),
        )
    }

    @Test
    fun thePreviousMainTopTaskIsNotSpill() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(taskId = 1), window(topBefore = 1)),
        )
    }

    @Test
    fun arrivalsFromAnotherSecondaryDisplayOrNotOnMainAreIgnored() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(fromDisplay = 5), window()),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.IGNORE,
            MainScreenSpillPolicy.decide(arrival(nowDisplay = 7), window()),
        )
        assertEquals(
            MainScreenSpillPolicy.Verdict.PULL_BACK,
            MainScreenSpillPolicy.decide(arrival(fromDisplay = 0), window()),
        )
    }

    @Test
    fun leaveForUserWinsOverPullBackEvenWithUserTaps() {
        assertEquals(
            MainScreenSpillPolicy.Verdict.LEAVE_FOR_USER,
            MainScreenSpillPolicy.decide(
                arrival(packageName = "com.android.permissioncontroller"),
                window(userTaps = listOf(MainScreenSpillPolicy.Tap(1_200L, null))),
                MainScreenSpillPolicy.WindowKind(systemSecurityDialog = true),
            ),
        )
    }
}
