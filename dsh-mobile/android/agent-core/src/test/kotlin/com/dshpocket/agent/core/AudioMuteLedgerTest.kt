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
    @Test fun failedRestoreKeepsEntryAndParsesAppOps() {
        val ledger = AudioMuteLedger({ "com.example.app deny\n" })
        assertFalse(ledger.restoreAll { _, _ -> false })
        assertEquals("deny", ledger.snapshot()["com.example.app"])
        assertEquals("ignore", AudioMuteLedger.parseSetMode("PLAY_AUDIO: ignore; time=..."))
        assertEquals("allow", AudioMuteLedger.parseSetMode("No operations."))
        assertNull(AudioMuteLedger.parseSetMode("Error: package not found"))
    }
}
