package com.dshpocket.agent

import android.util.Base64
import com.dshpocket.agent.core.RealtimeSpeechResponse
import com.dshpocket.agent.core.wave
import com.dshpocket.agent.core.SpeechPackIO
import com.dshpocket.agent.core.VoiceProfile
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

internal class CloudSpeech(private val selection: VoiceProfileStore.Selection) {
    private val p = selection.profile
    @Volatile private var call: Call? = null
    @Volatile private var socket: WebSocket? = null
    @Volatile private var cancelled = false
    fun cancel() { cancelled = true; call?.cancel(); socket?.cancel() }
    private fun request(url: String): Request.Builder = Request.Builder().url(url).header("Authorization", "Bearer " + selection.key).apply {
        selection.headers.forEach { (k, v) -> header(k, v) }
    }
    private fun post(url: String, body: RequestBody, limit: Long): ByteArray {
        val c = client.newCall(request(url).post(body).build()); call = c
        try {
            check(!cancelled)
            c.execute().use { response ->
                check(response.isSuccessful)
                val input = requireNotNull(response.body); require(input.contentLength() <= limit)
                return ByteArrayOutputStream().use { out -> input.byteStream().use { SpeechPackIO.copy(it, out, limit) }; out.toByteArray() }
            }
        } finally { call = null }
    }
    fun speech(text: String): ByteArray {
        if (p.mode == "realtime") return wave(realtime(text, null), 24000)
        return post(p.speech, p.speechRequest(text).toRequestBody("application/json".toMediaType()), MAX_AUDIO)
    }
    fun transcribe(pcm: ByteArray): String {
        if (p.mode == "realtime") return realtime(null, pcm).toString(Charsets.UTF_8)
        val body = MultipartBody.Builder().setType(MultipartBody.FORM).addFormDataPart("model", p.asrModel)
            .addFormDataPart("file", "voice.wav", wave(pcm, 16000).toRequestBody("audio/wav".toMediaType())).build()
        return VoiceProfile.transcript(post(p.transcription, body, 65536).toString(Charsets.UTF_8))
    }
    private fun realtime(text: String?, pcm: ByteArray?): ByteArray {
        val done = CountDownLatch(1); val collector = RealtimeSpeechResponse(pcm != null)
        val ws = client.newWebSocket(request(p.realtime).header("OpenAI-Beta", "realtime=v1").build(), object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                val session = JSONObject().put("voice", p.voice).put("turn_detection", JSONObject.NULL)
                    .put("input_audio_format", "pcm16").put("output_audio_format", "pcm16")
                    .put("input_audio_transcription", JSONObject().put("model", p.asrModel))
                ws.send(JSONObject().put("type", "session.update").put("session", session).toString())
                if (pcm != null) {
                    val samples = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                    val up = ByteBuffer.allocate(samples.limit() * 3 / 2 * 2).order(ByteOrder.LITTLE_ENDIAN)
                    for (i in 0 until up.capacity() / 2) up.putShort(samples[i * 2 / 3])
                    ws.send(JSONObject().put("type", "input_audio_buffer.append").put("audio", Base64.encodeToString(up.array(), Base64.NO_WRAP)).toString())
                    ws.send(JSONObject().put("type", "input_audio_buffer.commit").toString())
                } else {
                    val item = JSONObject().put("type", "message").put("role", "user").put("content", JSONArray().put(JSONObject().put("type", "input_text").put("text", text)))
                    ws.send(JSONObject().put("type", "conversation.item.create").put("item", item).toString())
                    ws.send(JSONObject().put("type", "response.create").put("response", JSONObject().put("instructions", "逐字朗读用户提供的文本。").put("modalities", JSONArray(listOf("audio", "text")))).toString())
                }
            }
            override fun onMessage(ws: WebSocket, text: String) {
                try {
                    if (collector.accept(text) { Base64.decode(it, Base64.DEFAULT) }) done.countDown()
                } catch (_: Exception) { done.countDown() }
            }
            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) { done.countDown() }
            override fun onClosing(ws: WebSocket, code: Int, reason: String) { done.countDown() }
        }); socket = ws
        try { check(!cancelled && done.await(9, TimeUnit.SECONDS)); return collector.result() }
        finally { ws.cancel(); socket = null }
    }
    companion object {
        private const val MAX_AUDIO = 8L * 1024 * 1024
        private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .connectTimeout(3, TimeUnit.SECONDS).callTimeout(9, TimeUnit.SECONDS).readTimeout(6, TimeUnit.SECONDS).build()
    }
}
