package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ScreenGuardTest {
    private fun sig(id: String, text: String, bounds: String = "[0,0][10,10]") =
        ScreenGuard.ElementSig(id, text, "", "android.widget.Button", bounds, "truefalsefalsetruefalse")

    @Before
    fun reset() {
        ScreenGuard.reset()
    }

    @Test
    fun verifiedScrollCanContinueWithoutPublishingClickableTargets() {
        ScreenGuard.publish("start")
        ScreenGuard.beginModelTurn()
        assertTrue(ScreenGuard.staleDecision(false, "middle"))
        ScreenGuard.publish("middle", emptySet())
        assertFalse(ScreenGuard.staleDecision(false, "middle"))
        assertTrue(ScreenGuard.staleDecision(false, "changed-again"))
        assertTrue(ScreenGuard.isStaleForElement("middle", "n1"))
        ScreenGuard.beginModelTurn()
        assertTrue(ScreenGuard.isStaleForElement("middle", "n1"))
        ScreenGuard.publish("final")
        ScreenGuard.beginModelTurn()
        assertFalse(ScreenGuard.isStaleForElement("final", "n1"))
    }

    @Test
    fun `no published snapshot means every action is stale`() {
        val fp = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        assertTrue(ScreenGuard.isStale(fp))
    }

    @Test
    fun `identical screen is not stale after publish`() {
        val fp = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(fp)
        assertFalse(ScreenGuard.isStale(fp))
    }

    @Test
    fun `same package but changed element text is stale`() {
        val before = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        val after = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "Confirm")))
        ScreenGuard.publish(before)
        assertNotEquals(before, after)
        assertTrue(ScreenGuard.isStale(after))
    }

    @Test
    fun `same package but moved bounds is stale`() {
        val before = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK", "[0,0][10,10]")))
        val after = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK", "[0,400][10,410]")))
        ScreenGuard.publish(before)
        assertTrue(ScreenGuard.isStale(after))
    }

    @Test
    fun `element added or removed is stale`() {
        val before = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        val after = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK"), sig("n2", "Cancel")))
        ScreenGuard.publish(before)
        assertTrue(ScreenGuard.isStale(after))
    }

    @Test
    fun `package change is stale`() {
        val before = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        val after = ScreenGuard.fingerprint("com.other", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(before)
        assertTrue(ScreenGuard.isStale(after))
    }

    @Test
    fun `lock and sensitivity changes are stale`() {
        val base = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(base)
        assertTrue(ScreenGuard.isStale(ScreenGuard.fingerprint("com.example", 0, true, false, listOf(sig("n1", "OK")))))
        assertTrue(ScreenGuard.isStale(ScreenGuard.fingerprint("com.example", 0, false, true, listOf(sig("n1", "OK")))))
    }

    @Test
    fun `display change is stale`() {
        val before = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(before)
        assertTrue(ScreenGuard.isStale(ScreenGuard.fingerprint("com.example", 2, false, false, listOf(sig("n1", "OK")))))
    }

    @Test
    fun `fingerprint is stable across calls and order sensitive`() {
        val a = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK"), sig("n2", "Cancel")))
        val b = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK"), sig("n2", "Cancel")))
        assertEquals(a, b)
        val swapped = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n2", "Cancel"), sig("n1", "OK")))
        assertNotEquals(a, swapped)
    }

    @Test
    fun `reset forgets the published snapshot`() {
        val fp = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(fp)
        assertFalse(ScreenGuard.isStale(fp))
        ScreenGuard.reset()
        assertTrue(ScreenGuard.isStale(fp))
    }

    // ── P4-0.2 negative tests: the guard must REFUSE every unverified screen ──
    // These pin the safety direction (fail closed): an action may only run when
    // the live screen provably matches the published snapshot. Any uncertainty
    // must yield isStale == true (refuse), never false (allow).

    @Test
    fun `negative - unpublished guard refuses even a matching empty screen`() {
        val fp = ScreenGuard.fingerprint("com.example", 0, false, false, emptyList())
        // Nothing published: even an identical fingerprint must be refused.
        assertTrue(ScreenGuard.isStale(fp))
    }

    @Test
    fun `negative - sensitivity flipping to sensitive is refused`() {
        val base = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(base)
        val sensitive = ScreenGuard.fingerprint("com.example", 0, false, true, listOf(sig("n1", "OK")))
        assertTrue(ScreenGuard.isStale(sensitive))
    }

    @Test
    fun `negative - lock state flipping to locked is refused`() {
        val base = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(base)
        val locked = ScreenGuard.fingerprint("com.example", 0, true, false, listOf(sig("n1", "OK")))
        assertTrue(ScreenGuard.isStale(locked))
    }

    @Test
    fun `negative - a screen with no elements is not blindly accepted`() {
        val published = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(published)
        val empty = ScreenGuard.fingerprint("com.example", 0, false, false, emptyList())
        assertNotEquals(published, empty)
        assertTrue(ScreenGuard.isStale(empty))
    }

    // ── P4-0.2 supplemental: isStaleScreen fail-closed on snapshot failure ──
    // The service decides via ScreenGuard.staleDecision. A snapshot failure means
    // the screen cannot be verified, so the action MUST be refused (true).

    @Test
    fun `staleDecision refuses on snapshot error (fail-closed)`() {
        val fp = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(fp)
        assertTrue(ScreenGuard.staleDecision(true, fp))
    }

    @Test
    fun `staleDecision refuses on snapshot error even when nothing published`() {
        assertTrue(ScreenGuard.staleDecision(true, null))
    }

    @Test
    fun `staleDecision allows a matching screen when there is no error`() {
        val fp = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        ScreenGuard.publish(fp)
        assertFalse(ScreenGuard.staleDecision(false, fp))
    }

    @Test
    fun `staleDecision refuses a changed screen when there is no error`() {
        val before = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "OK")))
        val after = ScreenGuard.fingerprint("com.example", 0, false, false, listOf(sig("n1", "Confirm")))
        ScreenGuard.publish(before)
        assertTrue(ScreenGuard.staleDecision(false, after))
    }

    @Test
    fun `staleDecision refuses a null fingerprint when there is no error`() {
        assertTrue(ScreenGuard.staleDecision(false, null))
    }
}