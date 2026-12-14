package com.dshpocket.agent.core

import java.nio.ByteBuffer
import java.nio.ByteOrder

/** PCM16 little-endian mono. The same envelope goes to transcription and to the audio player. */
fun wave(pcm: ByteArray, rate: Int): ByteArray {
    require(rate in 8000..48000 && pcm.size % 2 == 0)
    val b = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
    b.put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray()).putInt(16)
    b.putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
    return b.put("data".toByteArray()).putInt(pcm.size).put(pcm).array()
}

class VoiceRetryWindow(private val delayMs: Long = 20000) {
    private var retryAt = 0L
    fun available(now: Long) = now >= retryAt
    fun failed(now: Long) { retryAt = now + delayMs }
}
