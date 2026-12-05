package com.dshpocket.agent.core

import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Test

class DuplexVoiceTest {
    private val vad = PcmVoiceDetector(24000)
    private val silence = ByteArray(vad.frameBytes)
    private fun tone(hz: Int = 300, gain: Int = 5000) = ByteArray(vad.frameBytes).also { pcm ->
        for (n in 0 until pcm.size / 2) {
            val v = (sin(n * 2 * Math.PI * hz / 24000) * gain).toInt()
            pcm[2*n] = v.toByte(); pcm[2*n+1] = (v shr 8).toByte()
        }
    }
    @Test fun keepsTwelveFramesBeforeConfirmedOnset() {
        val before = List(20) { silence.copyOf() }; before.forEach { assertTrue(vad.push(it).audio.isEmpty()) }
        val onset = List(4) { tone() }; val first = onset.map(vad::push).last()
        assertTrue(first.started); assertEquals(before.takeLast(12) + onset, first.audio)
    }
    @Test fun rejectsImpulseDcAndHighCrossingNoise() {
        val dc = ByteArray(960) { if (it % 2 == 0) 0 else 45 }
        repeat(20) { assertTrue(vad.push(dc).audio.isEmpty()); assertTrue(vad.push(tone(11800)).audio.isEmpty()) }
        repeat(3) { assertTrue(vad.push(tone()).audio.isEmpty()) }; assertTrue(vad.push(silence).audio.isEmpty())
    }
    @Test fun endsAfterSilenceAndLevelsDecaySmoothly() {
        val last = List(10) { vad.push(tone()) }.last().level
        val pause = List(23) { vad.push(silence) }
        assertTrue(pause.first().level in 0.001f..last); assertTrue(pause.dropLast(1).none { it.ended }); assertTrue(pause.last().ended)
        assertTrue(vad.push(silence).audio.isEmpty())
    }
    @Test fun resetDropsPriorAudioAndEchoCannotStartTurn() {
        repeat(3) { vad.push(tone()) }; vad.reset()
        assertFalse(vad.push(tone()).started); repeat(24) { assertTrue(vad.push(tone(), true).audio.isEmpty()) }
    }
    @Test fun delayedSpeakerReferenceRejectsEchoAndAllowsDifferentVoice() {
        val ref = PlaybackEchoReference(); val out = tone(300)
        repeat(12) { ref.played(out, 0, out.size) }; repeat(3) { ref.played(silence, 0, silence.size) }
        assertTrue(ref.matches(tone(300, 2000))); assertFalse(ref.matches(tone(760, 3500)))
    }
    @Test fun hugeUtteranceHasAFiniteCommit() {
        val frame = tone(); val ends = (1..1500).filter { vad.push(frame).ended }; assertEquals(listOf(1500), ends)
    }
    @Test fun lateCreatedAndDeltasAfterCancellationCannotOwnPlayback() {
        val t = RealtimeCallTurns(); val first = t.request(); t.cancel(); val second = t.request()
        t.created("old", first); assertFalse(t.owns("old")); t.created("new", second); assertTrue(t.owns("new"))
        assertEquals("new", t.cancel()); assertFalse(t.owns("new"))
    }
    @Test fun staleInputAfterMuteIsNeverDeliveredOrCommittedTwice() {
        val t = RealtimeCallTurns(); t.commit(1); t.discardInput(); t.commit(2)
        t.committed("old"); t.committed("next"); assertNull(t.transcript("old", true)); assertEquals(2L, t.transcript("next", false))
        assertEquals(2L, t.transcript("next", true)); assertNull(t.transcript("next", true))
    }
    @Test fun legacyEndpointModelAndExplicitReplacementRoundTrip() {
        val json = """{"id":"v","name":"test","mode":"realtime","realtime":"ws://127.0.0.1/voice?model=previous"}"""
        assertEquals("previous", VoiceProfile.parse(json).realtimeModel)
        val p = VoiceProfile.parse(json.dropLast(1) + """, "realtimeModel":"next"}""")
        assertEquals("next", VoiceProfile.parse(p.metadata().toString()).realtimeModel)
    }
}
