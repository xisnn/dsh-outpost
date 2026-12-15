package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class StepWaitPolicyTest {
    @Test fun burstsCoalesceButALateAnimationRestartsTheQuietPeriod() {
        var time = 0L
        var probes = 0
        val policy = StepWaitPolicy("ready", null, null, true, 3000)
        fun sample(): StepScreen {
            probes++
            return initial.copy(fingerprint = if (time < 300L) "changing" else "settled", labels = listOf("ready"))
        }
        val result = policy.await(initial, ::sample, { null }, { time }, { time }, { _, ms -> time += minOf(16L, ms) })
        assertNull(result)
        assertTrue(time in 650L..730L)
        assertTrue(probes <= 11)
        time = 0L
        assertEquals("CANCELLED", policy.await(initial, ::sample, { if (time >= 32) "CANCELLED" else null },
            { time }, { time }, { _, ms -> time += minOf(16L, ms) }))
        assertEquals(32L, time)
    }

    private val initial = StepScreen("example.app", 0, 1, "a", listOf("加载中"), true)
    @Test fun validatesBoundsAndTypes() {
        assertEquals(6000L, StepWaitPolicy.parse(emptyMap<String, Any>()).timeoutMs)
        for (bad in listOf(0, 16, 3.1, "5")) assertTrue(runCatching { StepWaitPolicy.parse(mapOf("timeoutSeconds" to bad)) }.isFailure)
        assertTrue(runCatching { StepWaitPolicy.parse(mapOf("wait_stable" to 1)) }.isFailure)
    }
    @Test fun waitsForAllConditionsAndStableFingerprint() {
        var time = 0L
        val condition = StepWaitPolicy("完成", "加载", "example.app", true, 6000)
        val result = condition.await(initial, { if (time == 0L) initial else initial.copy(labels = listOf("完成"), fingerprint = "b") },
            { null }, { time }, { time }, { _, delay -> time += minOf(100, delay) })
        assertNull(result); assertEquals(450L, time)
    }
    @Test fun absenceRequiresCompleteTreeAndNoEventsStillTimesOut() {
        var time = 0L
        assertEquals("WAIT_TIMEOUT", StepWaitPolicy(null,"missing",null,false,6000).await(initial,
            { initial.copy(complete = false) }, { null }, { time }, { 1L }, { _, delay -> time += delay }))
        assertEquals(6000L,time)
    }
    @Test fun silentWindowIsResampledAndEmptyLabelsCannotConfirmAbsence() {
        var time = 0L
        val policy = StepWaitPolicy(null, "old", null, false, 2000)
        val result = policy.await(initial, { initial.copy(labels = if (time < 400) emptyList() else listOf("ready")) },
            { null }, { time }, { 0L }, { _, delay -> time += delay })
        assertNull(result)
        assertTrue(time in 400L..650L)
    }
    @Test fun interruptAndDialogWinOverMatchingText() {
        val policy = StepWaitPolicy("加载",null,null,false,15000)
        for ((screen, code) in listOf(initial.copy(window = 2) to "UNEXPECTED_WINDOW", initial.copy(pkg = "other") to "UNEXPECTED_PACKAGE",
            initial.copy(display = 1) to "BACKGROUND_DISPLAY_LOST", initial.copy(denial = "APP_BLOCKED") to "APP_BLOCKED")) {
            assertEquals(code, policy.await(initial,{ screen },{ null },{ 1L },{ 0L },{ _,_ -> fail() }))
        }
        assertEquals("skipped_for_new_message", policy.await(initial,{ initial },{ "skipped_for_new_message" },{ 1L },{ 0L },{ _,_ -> fail() }))
    }
}
