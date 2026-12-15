package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BackgroundKeepAlivePolicyTest {
    @Test fun liveRunsRenewBeforeTimeoutAndEmptyRunsReleaseOnce() {
        val half = BackgroundKeepAlivePolicy.WAKE_TIMEOUT_MS / 2
        assertFalse(BackgroundKeepAlivePolicy.renewLease(true, true, true, half - 1))
        assertTrue(BackgroundKeepAlivePolicy.renewLease(true, true, true, half))
        assertTrue(BackgroundKeepAlivePolicy.renewLease(true, true, false, 1))
        assertTrue(BackgroundKeepAlivePolicy.renewLease(false, false, true, 1))
        assertFalse(BackgroundKeepAlivePolicy.renewLease(true, false, false, half))
    }
    @get:Rule val files = TemporaryFolder()
    @Test fun offScreenDependsOnRealToolAndDisplay() {
        for (id in listOf(-1, 0, 7)) for (name in listOf(null, "web_search", "workspace_write", "doc_create_pdf", "phone_device_info")) {
            assertFalse(BackgroundKeepAlivePolicy.needsMainScreen(name, id, false))
        }
        for (name in listOf("phone_screen", "phone_wait_for", "phone_do_steps", "phone_handoff", "app_shortcut_open")) {
            assertTrue(BackgroundKeepAlivePolicy.needsMainScreen(name, 0, false))
            assertFalse(BackgroundKeepAlivePolicy.needsMainScreen(name, -1, false))
            assertFalse(BackgroundKeepAlivePolicy.needsMainScreen(name, 7, false))
        }
        assertTrue(BackgroundKeepAlivePolicy.needsMainScreen(null, 7, true))
        assertTrue(BackgroundKeepAlivePolicy.needsMainScreen("phone_open_url", 7, false))
        assertTrue(BackgroundKeepAlivePolicy.WAKE_TIMEOUT_MS in 1..1_200_000L)
    }
    @Test fun coldRecoveryKeepsOriginAndReportsOnlyOnceAcrossReopen() {
        val root = files.newFolder().toPath()
        val store = FileRunStore(root)
        store.begin(RunSpec("r23", "文档整理", sessionId = "original"))
        store.step("r23", 3)
        store.recordEvent("r23", RunEventRecord(1,"tool_finished", "workspace_write", "OK", "private text"))
        store.toolStarted("r23", "c", "phone_type", "hash", true)
        val cold = FileRunStore(root)
        val interrupted = RunRecovery.recover(cold)!!
        assertEquals("original", interrupted.sessionId)
        val note = BackgroundKeepAlivePolicy.interruption(interrupted)!!
        assertTrue(note.contains("第 3 步") && note.contains("写入工作区") && note.contains("待核对"))
        assertFalse(note.contains("private text"))
        cold.markInterruptionReported("r23")
        val after = FileRunStore(root).snapshot("r23")!!
        assertNull(BackgroundKeepAlivePolicy.interruption(after))
        assertTrue(after.requiresReconciliation)
    }
    @Test fun historicalOrCleanlyStoppedRunsStaySilent() {
        val run = RunSnapshot("old", RunPhase.INTERRUPTED, reason = "process-interrupted: run was not resumed")
        assertNull(BackgroundKeepAlivePolicy.interruption(run))
        assertNull(BackgroundKeepAlivePolicy.interruption(run.copy(sessionId = "s", reason = "screen-off")))
    }
}
