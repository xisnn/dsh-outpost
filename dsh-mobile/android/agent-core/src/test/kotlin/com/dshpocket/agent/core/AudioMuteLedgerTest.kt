package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class AudioMuteLedgerTest {
    @Test fun persistsOriginalModeOnlyOnceAndRestoresEverything() {
        var stored = ""
        val ledger = AudioMuteLedger({ stored }, { stored = it })
        assertFalse(ledger.beforeMute("com.example.app", null))
        assertTrue(ledger.beforeMute("com.example.app", "default"))
        assertFalse(ledger.beforeMute("com.example.app", "deny"))
        assertTrue(AudioMuteLedger({ stored }).snapshot().containsKey("com.example.app"))
        val writes = mutableMapOf<String, String>()
        assertTrue(ledger.restoreAll { pkg, mode -> writes[pkg] = mode; true })
        assertEquals("default", writes["com.example.app"])
        assertEquals("", stored)
        assertTrue(ledger.restoreAll { _, _ -> error("unknown packages must not be written") })
    }
    @Test fun unknownWindowsRestoreEveryRemainingMode() {
        val ledger = AudioMuteLedger()
        ledger.beforeMute("com.example.first", "default")
        ledger.beforeMute("com.example.second", "allow")
        val written = mutableMapOf<String, String>()
        val write = { pkg: String, mode: String -> written[pkg] = mode; true }
        assertTrue(ledger.restoreVisible(setOf("com.example.first"), write))
        assertEquals(mapOf("com.example.first" to "default"), written)
        assertEquals(mapOf("com.example.second" to "allow"), ledger.snapshot())
        assertTrue(ledger.restoreVisible(null, write))
        assertEquals("allow", written["com.example.second"])
        assertTrue(ledger.snapshot().isEmpty())
    }
    @Test fun oneFailedRestoreDoesNotStrandOtherPackages() {
        var disk = "com.one.app deny\ncom.two.app default\n"
        val ledger = AudioMuteLedger({ disk }, { disk = it })
        val restored = mutableListOf<String>()
        assertFalse(ledger.restoreAll { pkg, _ ->
            if (pkg == "com.one.app") throw java.io.IOException("unavailable")
            restored += pkg
            true
        })
        assertEquals(listOf("com.two.app"), restored)
        assertEquals("com.one.app deny\n", disk)
        assertTrue(AudioMuteLedger({ disk }, { disk = it }).restoreAll { _, mode -> mode == "deny" })
        assertEquals("", disk)
    }
    @Test fun failedRestoreKeepsEntryAndParsesAppOps() {
        val ledger = AudioMuteLedger({ "com.example.app deny\n" })
        assertFalse(ledger.restoreAll { _, _ -> false })
        assertEquals("deny", ledger.snapshot()["com.example.app"])
        assertEquals("ignore", AudioMuteLedger.parseSetMode("PLAY_AUDIO: ignore; time=..."))
        assertEquals("allow", AudioMuteLedger.parseSetMode("No operations."))
        assertNull(AudioMuteLedger.parseSetMode("Error: package not found"))
    }
}
