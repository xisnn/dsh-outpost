package com.dshpocket.agent.core

import kotlin.math.sqrt

/** Mono little-endian PCM16, in 20 ms frames. Only confirmed speech leaves the preroll. */
class PcmVoiceDetector(val rate: Int) {
    val frameBytes = rate / 50 * 2
    data class Frame(val level: Float, val started: Boolean, val audio: List<ByteArray>, val ended: Boolean)
    private val pre = ArrayDeque<ByteArray>(16)
    private var floor = 0.002
    private var candidate = 0
    private var quiet = 0
    private var duration = 0
    private var smooth = 0f

    fun reset() {
        pre.clear(); candidate = 0; quiet = 0; duration = 0; smooth = 0f
    }

    fun push(pcm: ByteArray, echo: Boolean = false): Frame {
        require(pcm.size == frameBytes)
        var sum = 0L
        var squares = 0L
        var crossings = 0
        var previous = 0
        for (i in pcm.indices step 2) {
            val sample = (pcm[i + 1].toInt() shl 8) or (pcm[i].toInt() and 255)
            sum += sample; squares += sample.toLong() * sample
            if (i > 0 && (sample < 0) != (previous < 0)) crossings++
            previous = sample
        }
        val count = pcm.size / 2
        val mean = sum.toDouble() / count
        val rms = sqrt((squares.toDouble() / count - mean * mean).coerceAtLeast(0.0)) / 32768
        val zcr = crossings.toDouble() / count
        val voiced = !echo && zcr in 0.001..0.43 && rms > maxOf(0.007, floor * if (duration > 0) 2.1 else 3.1)
        if (!voiced && !echo && duration == 0) floor += 0.035 * (rms.coerceIn(0.0008, 0.06) - floor)
        val target = if (echo) 0f else (rms * 7).coerceIn(0.0, 1.0).toFloat()
        smooth += (target - smooth) * if (target > smooth) 0.55f else 0.18f
        if (duration == 0) {
            candidate = if (voiced) candidate + 1 else 0
            if (pre.size == 16) pre.removeFirst()
            pre.addLast(if (echo) ByteArray(frameBytes) else pcm)
            if (candidate < 4) return Frame(smooth, false, emptyList(), false)
            duration = candidate
            val opening = pre.toList(); pre.clear()
            return Frame(smooth, true, opening, false)
        }
        duration++
        quiet = if (voiced) 0 else quiet + 1
        val end = quiet >= 23 || duration >= 1500
        if (end) { candidate = 0; quiet = 0; duration = 0 }
        return Frame(smooth, false, listOf(if (echo) ByteArray(frameBytes) else pcm), end)
    }
}

/** Recent samples actually written to the output stream, decimated to 2 kHz for lag comparison. */
class PlaybackEchoReference {
    private val history = IntArray(720)
    private var cursor = 0
    private var size = 0
    private var samplePhase = 0
    private val probe = IntArray(40)

    @Synchronized fun played(bytes: ByteArray, offset: Int, length: Int) {
        for (i in offset until offset + length step 2) {
            if (samplePhase == 0) {
                history[cursor] = (bytes[i + 1].toInt() shl 8) or (bytes[i].toInt() and 255)
                cursor = (cursor + 1) % history.size
                size = minOf(history.size, size + 1)
            }
            samplePhase = (samplePhase + 1) % 12
        }
    }
    @Synchronized fun matches(pcm: ByteArray): Boolean {
        if (size < probe.size) return false
        var inputPower = 0.0
        for (i in probe.indices) {
            val at = i * 24
            probe[i] = (pcm[at + 1].toInt() shl 8) or (pcm[at].toInt() and 255)
            inputPower += probe[i].toDouble() * probe[i]
        }
        if (inputPower < 40000) return false
        for (delay in 0..size - probe.size) {
            var index = (cursor + history.size - delay - probe.size) % history.size
            var cross = 0.0; var power = 0.0
            for (sample in probe) {
                val ref = history[index].toDouble()
                power += ref * ref; cross += sample * ref
                if (++index == history.size) index = 0
            }
            if (power > 40000 && inputPower < power * 3 && cross * cross > 0.78 * power * inputPower) return true
        }
        return false
    }
}
