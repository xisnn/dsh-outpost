package com.dshpocket.agent.core

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.*
import org.junit.Test

class SandboxBridgeTest {
    private fun sign(key: String, nonce: String, op: String, value: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.chunked(2).map { it.toInt(16).toByte() }.toByteArray(), mac.algorithm))
        return mac.doFinal("$nonce\n$op\n$value".toByteArray()).joinToString("") { "%02x".format(it) }
    }
    @Test fun authenticationFreshnessAndClosure() {
        val messages = mutableListOf<String>()
        val first = SandboxBridgeGrant({ true }, messages::add, null)
        val next = SandboxBridgeGrant({ true }, messages::add, null)
        val secret = first.environment.getValue("RUREA_BRIDGE_TOKEN")
        val nonce = first.challenge()
        val proof = sign(secret, nonce, "progress", "step")
        assertEquals("OK", first.request(nonce, "progress", "step", proof))
        assertEquals("DENIED", first.request(nonce, "progress", "step", proof))
        val fresh = next.challenge()
        assertEquals("DENIED", next.request(fresh, "progress", "step", sign(secret, fresh, "progress", "step")))
        assertNotEquals(first.socketName, next.socketName)
        val last = first.challenge()
        first.close()
        assertEquals("DENIED", first.request(last, "progress", "step", sign(secret, last, "progress", "step")))
        assertEquals(listOf("step"), messages)
        next.close()
    }
    @Test fun limitsPathsAndPause() {
        var active = true
        var time = 1234L
        val messages = mutableListOf<String>()
        val paths = mutableListOf<String>()
        val grant = SandboxBridgeGrant({ active }, messages::add, { paths.add(it); "out/$it" }) { time }
        val key = grant.environment.getValue("RUREA_BRIDGE_TOKEN")
        fun send(op: String, value: String): String {
            val nonce = grant.challenge()
            return grant.request(nonce, op, value, sign(key, nonce, op, value))
        }
        assertEquals("OK", send("progress", "文".repeat(320)))
        assertEquals(160, messages.single().length)
        assertEquals("LIMIT", send("progress", "第二条"))
        time += 1000
        assertEquals("OK", send("progress", "第二条"))
        for (path in listOf("/workspace/../other/a", "/workspace/SOUL.md", "/workspace/.private/x", "/etc/passwd", "/workspace//a"))
            assertEquals(path, "DENIED", send("artifact", path))
        assertEquals("DENIED", send("exec", "pwd"))
        assertEquals("OK", send("artifact", "/workspace/charts/图.png"))
        assertEquals(listOf("out/charts/图.png"), grant.registeredFiles())
        assertEquals("out/charts/图.png", grant.publishChanged("charts/图.png"))
        assertEquals("out/report.csv", grant.publishChanged("report.csv"))
        assertNull(grant.publishChanged(".private/report.csv"))
        assertEquals(listOf("charts/图.png", "report.csv"), paths)
        val nonce = grant.challenge()
        grant.finishGuest()
        assertEquals("DENIED", grant.request(nonce, "progress", "late", sign(key, nonce, "progress", "late")))
        assertTrue(runCatching { grant.challenge() }.isFailure)
        assertEquals("out/final.md", grant.publishChanged("final.md"))
        active = false
        assertNull(grant.publishChanged("late-report.csv"))
        assertEquals("DENIED", grant.request(nonce, "progress", "late", sign(key, nonce, "progress", "late")))
        grant.close()
    }
}
