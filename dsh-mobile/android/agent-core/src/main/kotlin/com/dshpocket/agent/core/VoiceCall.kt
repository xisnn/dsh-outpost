package com.dshpocket.agent.core

import java.util.Locale

enum class VoiceCallState { Idle, Connecting, Listening, Thinking, Speaking, Ended, Error }

/** Owners carry the call generation. Late callbacks cannot revive a closed call. */
class VoiceCallMachine {
    var state = VoiceCallState.Idle
        private set
    var generation = 0L
        private set

    fun begin(): Long? {
        if (state !in setOf(VoiceCallState.Idle, VoiceCallState.Ended, VoiceCallState.Error)) return null
        state = VoiceCallState.Connecting
        return ++generation
    }

    fun move(owner: Long, next: VoiceCallState): Boolean {
        if (owner != generation) return false
        val allowed = when (state) {
            VoiceCallState.Idle, VoiceCallState.Ended, VoiceCallState.Error -> return false
            VoiceCallState.Connecting -> next == VoiceCallState.Listening
            VoiceCallState.Listening -> next == VoiceCallState.Thinking || next == VoiceCallState.Speaking
            VoiceCallState.Thinking -> next == VoiceCallState.Speaking || next == VoiceCallState.Listening
            VoiceCallState.Speaking -> next == VoiceCallState.Listening
        }
        if (!allowed && next != VoiceCallState.Ended && next != VoiceCallState.Error) return false
        state = next
        return true
    }
}

object VoiceSentenceSplitter {
    fun split(text: String): List<String> = buildList {
        val buffer = StringBuilder()
        for (ch in text) {
            buffer.append(ch)
            if (ch in "。！？；.!?;\n" || buffer.length >= 1000 && !ch.isHighSurrogate()) {
                buffer.toString().trim().takeIf(String::isNotEmpty)?.let(::add)
                buffer.clear()
            }
        }
        buffer.toString().trim().takeIf(String::isNotEmpty)?.let(::add)
    }
}

class VoiceCallEchoGuard {
    private var spoken = ""
    private var until = Long.MIN_VALUE
    fun remember(chunk: String, now: Long) {
        spoken = ((if (now <= until) spoken else "") + normalize(chunk)).takeLast(3000)
        until = Long.MAX_VALUE
    }
    fun stopped(now: Long) { until = now + 1800 }
    fun rejects(text: String, now: Long, playing: Boolean): Boolean {
        val heard = normalize(text)
        if (heard.isEmpty()) return true
        if (playing && heard.length < 3) return true
        if (now > until || spoken.isEmpty()) return false
        if (heard in spoken || spoken.length >= 4 && spoken in heard) return true
        val pairs = heard.zipWithNext { a, b -> "$a$b" }
        return pairs.size >= 3 && pairs.count { it in spoken } >= pairs.size * 0.8
    }
    private fun normalize(text: String) = text.lowercase(Locale.ROOT).filter(Char::isLetterOrDigit)
}

/** Speech overlapping playback or a pending answer may interrupt, but cannot start another task. */
object VoiceTurnPolicy {
    fun interruptOnly(state: VoiceCallState) = state == VoiceCallState.Speaking || state == VoiceCallState.Thinking
    fun approval(risk: ToolRisk, verdict: ActionSafetyPolicy.Verdict): ActionSafetyPolicy.Verdict {
        if (risk == ToolRisk.READ || verdict.tier != ActionSafetyPolicy.Tier.AUTONOMOUS) return verdict
        return ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, "VOICE_ACTION_APPROVAL", "语音操作需要在聊天中确认")
    }
}

class VoiceExecutionGate {
    private var next = 0L
    private var current: Long? = null
    fun listen(): Long = (++next).also { current = it }
    fun cancel() { current = null }
    fun accept(turn: Long, final: Boolean, text: String, echo: Boolean): Boolean {
        if (current != turn || !final) return false
        cancel()
        return text.isNotBlank() && !echo
    }
}

class VoiceCallIdlePolicy(start: Long, private val timeout: Long = 300_000L, private val warning: Long = 30_000L) {
    enum class Decision { Wait, Remind, End }
    private var last = start
    private var reminded = false
    fun content(now: Long) { last = now; reminded = false }
    fun check(now: Long): Decision {
        val elapsed = now - last
        if (elapsed >= timeout) return Decision.End
        if (!reminded && elapsed >= timeout - warning) {
            reminded = true
            return Decision.Remind
        }
        return Decision.Wait
    }
}

object VoiceCallAudioRoute {
    enum class Device { Bluetooth, Speaker, Earpiece }
    fun select(speaker: Boolean, available: Set<Device>): Device? =
        listOf(Device.Bluetooth, if (speaker) Device.Speaker else Device.Earpiece, Device.Speaker).firstOrNull { it in available }
    data class Saved<T>(val mode: Int, val device: T?, val speaker: Boolean)
}
