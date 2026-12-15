package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** R27.14 第三层：直接写系统设置（settle 观察 / 退避 / 收回 / 去掉再加回 / 退出码标记）。 */
class R2714SystemSettingsWriteTest {

    private class FakeSettingsHost(
        private val pkg: String = "com.dshpocket",
        var canWrite: Boolean = true,
    ) : SystemSettingsAutoWrite.SystemSettingsHost {
        val values = mutableMapOf<String, Int>()
        val execCommands = mutableListOf<String>()
        var now = 0L
        var writes = 0
        var grantSucceeds = false
        var writesTakeEffect = true
        var revertAfterFirstRead = false
        var revokeFails = false
        private var readsSinceWrite = 0

        override fun packageName() = pkg
        override fun canWriteSecureSettings() = canWrite

        override fun writeGlobal(name: String, value: Int): Boolean {
            writes += 1
            readsSinceWrite = 0
            if (writesTakeEffect) values[name] = value
            return true
        }

        override fun readGlobal(name: String): Int? {
            if (revertAfterFirstRead && writes > 0 && name == SystemSettingsAutoWrite.KEY_WIRELESS) {
                readsSinceWrite += 1
                return if (readsSinceWrite == 1) 1 else 0
            }
            return values[name]
        }

        override fun exec(command: String): String {
            execCommands.add(command)
            val exit = if (command.startsWith("pm grant")) {
                if (grantSucceeds) {
                    canWrite = true
                    0
                } else {
                    1
                }
            } else if (command.startsWith("pm revoke") && revokeFails) {
                1
            } else {
                0
            }
            return "output\n${SystemSettingsAutoWrite.EXIT_MARK}$exit"
        }

        override fun nowMs() = now
        override fun sleepMs(ms: Long) {
            now += ms
        }
    }

    private class FakeListHost(
        var list: String,
        private val ours: String,
        private val addBackWorks: Boolean,
    ) : SystemSettingsAutoWrite.AccessibilityListHost {
        val writes = mutableListOf<String>()
        var gaps = 0

        override fun readEnabledServices() = list

        override fun writeEnabledServices(value: String): Boolean {
            writes.add(value)
            if (value.split(':').contains(ours) && !addBackWorks) return false
            list = value
            return true
        }

        override fun serviceComponent() = ours

        override fun sleepMs(ms: Long) {
            gaps += 1
        }
    }

    @Test
    fun alreadyOnWritesNothing() {
        val host = FakeSettingsHost()
        host.values[SystemSettingsAutoWrite.KEY_WIRELESS] = 1
        val result = SystemSettingsAutoWrite.enableWireless(host)
        assertEquals(SystemSettingsAutoWrite.WriteStatus.ALREADY_ON, result.status)
        assertEquals(0, host.writes)
        assertTrue(host.execCommands.isEmpty())
    }

    @Test
    fun withoutPermissionWeStopAndHandBackTheCommand() {
        val host = FakeSettingsHost(canWrite = false)
        val result = SystemSettingsAutoWrite.enableWireless(host)
        assertEquals(SystemSettingsAutoWrite.WriteStatus.NO_PERMISSION, result.status)
        assertEquals(0, host.writes)
        val command = SystemSettingsAutoWrite.grantCommand("com.dshpocket")
        assertTrue(command.contains("pm grant"))
        assertTrue(command.contains(SystemSettingsAutoWrite.PERMISSION))
    }

    @Test
    fun grantOutcomeSeparatesTheThreeCases() {
        assertEquals(
            SystemSettingsAutoWrite.GrantOutcome.GRANTED,
            SystemSettingsAutoWrite.grantOutcome(0, canWriteAfter = true),
        )
        assertEquals(
            SystemSettingsAutoWrite.GrantOutcome.NOT_GRANTED,
            SystemSettingsAutoWrite.grantOutcome(1, canWriteAfter = true),
        )
        assertEquals(
            SystemSettingsAutoWrite.GrantOutcome.NOT_GRANTED,
            SystemSettingsAutoWrite.grantOutcome(null, canWriteAfter = true),
        )
        assertEquals(
            SystemSettingsAutoWrite.GrantOutcome.SYSTEM_REFUSED,
            SystemSettingsAutoWrite.grantOutcome(0, canWriteAfter = false),
        )
    }

    @Test
    fun revertedSwitchStopsAfterOneWriteAndRecordsWhy() {
        val host = FakeSettingsHost()
        host.revertAfterFirstRead = true
        val result = SystemSettingsAutoWrite.enableWireless(host)
        assertEquals(SystemSettingsAutoWrite.WriteStatus.REVERTED, result.status)
        // 不再反复写：每写一次系统就弹一次框
        assertEquals(1, result.writes)
        assertNotNull(result.reason)
    }

    @Test
    fun silentFailureRetriesAtMostThreeTimesWithBackoff() {
        val host = FakeSettingsHost()
        host.writesTakeEffect = false
        val result = SystemSettingsAutoWrite.enableWireless(host)
        assertEquals(SystemSettingsAutoWrite.WriteStatus.REFUSED, result.status)
        assertEquals(SystemSettingsAutoWrite.MAX_WRITES, result.writes)
        // 至少等过 10s + 20s 两段退避
        assertTrue(host.now >= SystemSettingsAutoWrite.backoffMs(1) + SystemSettingsAutoWrite.backoffMs(2))
    }

    @Test
    fun backoffIsTenSecondsDoublingAndCappedAtFiveMinutes() {
        assertEquals(10_000L, SystemSettingsAutoWrite.backoffMs(1))
        assertEquals(20_000L, SystemSettingsAutoWrite.backoffMs(2))
        assertEquals(40_000L, SystemSettingsAutoWrite.backoffMs(3))
        assertEquals(SystemSettingsAutoWrite.BACKOFF_CAP_MS, SystemSettingsAutoWrite.backoffMs(20))
    }

    @Test
    fun execCommandsCarryTheirOwnExitCodeMarker() {
        val command = SystemSettingsAutoWrite.execCommand("pm grant com.dshpocket x")
        assertTrue(command.startsWith("pm grant com.dshpocket x 2>&1; echo "))
        assertTrue(command.contains(SystemSettingsAutoWrite.EXIT_MARK))
        assertEquals(0, SystemSettingsAutoWrite.parseExitCode("noise\n${SystemSettingsAutoWrite.EXIT_MARK}0"))
        assertEquals(255, SystemSettingsAutoWrite.parseExitCode("noise\n${SystemSettingsAutoWrite.EXIT_MARK}255"))
        assertNull(SystemSettingsAutoWrite.parseExitCode("no marker here"))
        assertNull(SystemSettingsAutoWrite.parseExitCode(null))
    }

    @Test
    fun borrowedPermissionIsAlwaysRevoked() {
        val host = FakeSettingsHost(canWrite = false)
        host.grantSucceeds = true
        val result = SystemSettingsAutoWrite.enableWireless(host)
        assertEquals(SystemSettingsAutoWrite.WriteStatus.WRITTEN, result.status)
        assertTrue(result.permissionBorrowed)
        assertTrue(result.permissionRevoked)
        assertTrue(host.execCommands.any { it.contains("pm revoke") })
        assertTrue(host.execCommands.any { it.contains("deviceidle whitelist -") })
    }

    @Test
    fun revokeAllTakesBackEveryBorrowedGrant() {
        val host = FakeSettingsHost()
        assertTrue(SystemSettingsAutoWrite.revokeAll(host))
        assertEquals(2, host.execCommands.size)
        assertTrue(host.execCommands[0].contains("pm revoke"))
        assertTrue(host.execCommands[1].contains("deviceidle whitelist -"))
        assertFalse(SystemSettingsAutoWrite.revokeCommands("com.dshpocket").isEmpty())
    }
    @Test
    fun failedRevokeIsReportedNotAssumed() {
        // 收不回（pm revoke 退出码非 0 / 读不到退出码）时，permissionRevoked 必须是 false，不能当成已经收回。
        val host = FakeSettingsHost(canWrite = false)
        host.grantSucceeds = true
        host.revokeFails = true
        val result = SystemSettingsAutoWrite.enableWireless(host)
        assertEquals(SystemSettingsAutoWrite.WriteStatus.WRITTEN, result.status)
        assertTrue(result.permissionBorrowed)
        assertFalse(result.permissionRevoked)
        assertTrue(result.reason?.contains("没能收回") == true)
        assertFalse(SystemSettingsAutoWrite.revokeAll(host))

        // 收得回时才是 true
        val ok = FakeSettingsHost(canWrite = false)
        ok.grantSucceeds = true
        val fine = SystemSettingsAutoWrite.enableWireless(ok)
        assertTrue(fine.permissionRevoked)
        // 没借过：无所谓收回，字段保持 false
        assertFalse(SystemSettingsAutoWrite.enableWireless(FakeSettingsHost()).permissionRevoked)
    }

    @Test
    fun rebindRemovesThenRestoresTheService() {
        val ours = "com.dshpocket/com.dshpocket.agent.OutpostAccessibilityService"
        val original = "com.other/.Service:$ours"
        val host = FakeListHost(original, ours, addBackWorks = true)
        assertEquals(SystemSettingsAutoWrite.RebindResult.REBOUND, SystemSettingsAutoWrite.rebind(host))
        // 先去掉
        assertEquals("com.other/.Service", host.writes.first())
        // 中间等过 gap
        assertTrue(host.gaps >= 1)
        // 再加回
        assertTrue(host.writes.last().split(':').contains(ours))
    }

    @Test
    fun rebindFailureRestoresTheOriginalList() {
        val ours = "com.dshpocket/com.dshpocket.agent.OutpostAccessibilityService"
        val original = "com.other/.Service:$ours"
        val host = FakeListHost(original, ours, addBackWorks = false)
        assertEquals(SystemSettingsAutoWrite.RebindResult.RESTORED_ORIGINAL, SystemSettingsAutoWrite.rebind(host))
        // 宁可回到「有却没绑定」，也不让 Rurea 从列表里消失
        assertEquals(original, host.writes.last())
    }
}
