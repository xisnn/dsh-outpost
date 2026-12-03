package com.dshpocket.agent.core

import com.dshpocket.agent.core.VoiceCallAudioRoute.Device.*
import com.dshpocket.agent.core.VoiceCallIdlePolicy.Decision.*
import com.dshpocket.agent.core.VoiceCallState.*
import org.junit.Assert.*
import org.junit.Test

class VoiceCallTest {
    private fun at(target: VoiceCallState): VoiceCallMachine = VoiceCallMachine().apply {
        if (target == Idle) return@apply
        val id = begin()!!
        if (target == Connecting) return@apply
        if (target == Ended || target == Error) { move(id, target); return@apply }
        move(id, Listening)
        if (target != Listening) move(id, target)
    }
    @Test fun everyStateTransition() {
        val transitions = mapOf(Connecting to setOf(Listening), Listening to setOf(Thinking, Speaking),
            Thinking to setOf(Listening, Speaking), Speaking to setOf(Listening))
        for (source in VoiceCallState.entries) for (target in VoiceCallState.entries) {
            val call = at(source)
            val allowed = transitions[source]?.let { target in it || target == Error || target == Ended } == true
            assertEquals("$source -> $target", allowed, call.move(call.generation, target))
            assertEquals(if (allowed) target else source, call.state)
        }
    }
    @Test fun repeatedStartAndCancelledGenerations() {
        for (state in VoiceCallState.entries) {
            val call = at(state)
            val old = call.generation
            assertEquals(state in setOf(Idle, Ended, Error), call.begin() != null)
            assertFalse(call.move(old - 1, Listening))
        }
        val call = at(Connecting); val old = call.generation
        call.move(old, Ended); call.begin(); assertFalse(call.move(old, Listening))
    }
    @Test fun punctuationTailAndBoundedUtf16() {
        assertEquals(emptyList<String>(), VoiceSentenceSplitter.split(" \n "))
        assertEquals(listOf("甲。", "乙！", "丙", "tail"), VoiceSentenceSplitter.split("甲。乙！ 丙\n tail"))
        val long = "a".repeat(999) + "🌱" + "b".repeat(1002)
        val chunks = VoiceSentenceSplitter.split(long)
        assertEquals(long, chunks.joinToString("")); assertEquals(3, chunks.size)
        assertFalse(chunks.any { it.last().isHighSurrogate() })
    }
    @Test fun echoWindowAndBargeIn() {
        val guard = VoiceCallEchoGuard()
        assertFalse(guard.rejects("你好", 0, false)); assertTrue(guard.rejects("!", 0, false))
        guard.remember("你好。abcdefg", 10); guard.remember("hijkl", 20)
        assertTrue(guard.rejects("ABcd", 100, true)); assertTrue(guard.rejects("停", 100, true))
        assertTrue(guard.rejects("转写你好abcdefghijkl啊", 100, false))
        assertTrue(guard.rejects("abcdefghijklZ", 100, false)); assertFalse(guard.rejects("换个话题", 100, true))
        guard.stopped(200); assertTrue(guard.rejects("abcdefg", 2000, false)); assertFalse(guard.rejects("abcdefg", 2001, false))
        guard.remember("新的回答", 2002); assertFalse(guard.rejects("abc", 2003, false))
        val short = VoiceCallEchoGuard()
        short.remember("！", 5); assertFalse(short.rejects("早上好", 6, false))
        short.remember("好", 7); assertFalse(short.rejects("准备好了", 8, false))
    }
    @Test fun onlyOneCurrentFinalCanExecute() {
        val gate = VoiceExecutionGate(); val old = gate.listen(); val turn = gate.listen()
        assertFalse(gate.accept(old, true, "过期", false)); assertFalse(gate.accept(turn, false, "草稿", false))
        assertTrue(gate.accept(turn, true, "确认", false)); assertFalse(gate.accept(turn, true, "重复", false))
        assertFalse(gate.accept(gate.listen(), true, " ", false)); assertFalse(gate.accept(gate.listen(), true, "回声", true))
        val cancelled = gate.listen(); gate.cancel(); assertFalse(gate.accept(cancelled, true, "迟到", false))
    }
    @Test fun reminderDoesNotResetClock() {
        val idle = VoiceCallIdlePolicy(20)
        assertEquals(Wait, idle.check(270019)); assertEquals(Remind, idle.check(270020)); assertEquals(Wait, idle.check(300019))
        assertEquals(End, idle.check(300020)); idle.content(400000)
        assertEquals(Wait, idle.check(400000)); assertEquals(Remind, idle.check(670000)); assertEquals(End, idle.check(999999))
    }
    @Test fun playbackRecognitionCanOnlyInterruptAndWritesNeedAnIndependentDecision() {
        assertTrue(VoiceTurnPolicy.interruptOnly(Speaking)); assertTrue(VoiceTurnPolicy.interruptOnly(Thinking))
        assertFalse(VoiceTurnPolicy.interruptOnly(Listening))
        val auto = ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.AUTONOMOUS, "test", "sample")
        val denied = auto.copy(tier = ActionSafetyPolicy.Tier.HARD_DENY)
        assertEquals(auto, VoiceTurnPolicy.approval(ToolRisk.READ, auto))
        for (risk in listOf(ToolRisk.WRITE, ToolRisk.DANGEROUS, ToolRisk.PHONE)) {
            assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, VoiceTurnPolicy.approval(risk, auto).tier)
            assertEquals(denied, VoiceTurnPolicy.approval(risk, denied))
        }
    }

    @Test fun routesAndSavedMode() {
        for (speaker in listOf(false, true)) {
            assertEquals(Bluetooth, VoiceCallAudioRoute.select(speaker, setOf(Speaker, Earpiece, Bluetooth)))
            assertEquals(if (speaker) Speaker else Earpiece, VoiceCallAudioRoute.select(speaker, setOf(Speaker, Earpiece)))
            assertEquals(Speaker, VoiceCallAudioRoute.select(speaker, setOf(Speaker))); assertNull(VoiceCallAudioRoute.select(speaker, emptySet()))
        }
        val saved = VoiceCallAudioRoute.Saved(2, Bluetooth, false)
        assertEquals(2, saved.mode); assertEquals(Bluetooth, saved.device); assertFalse(saved.speaker)
    }
}
