package com.dshpocket.agent

import android.os.Handler
import android.os.Looper
import android.util.Base64
import com.dshpocket.agent.core.PcmVoiceDetector
import com.dshpocket.agent.core.RealtimeCallTurns
import okhttp3.*
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** A single socket for the call. Final user text still goes through the originating chat's execution gate. */
internal class RealtimeCallSession(
    private val selection: VoiceProfileStore.Selection,
    private val fixture: VoiceCallFixture?,
    private val authorized: () -> Boolean,
    private val onReady: () -> Unit,
    private val onStart: () -> Long?,
    private val onTranscript: (Long, String, Boolean) -> Unit,
    private val onCaption: (String) -> Unit,
    private val onFallback: (ByteArray?) -> Unit,
) : CallVoice {
    companion object {
        private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).connectTimeout(4, TimeUnit.SECONDS).pingInterval(10, TimeUnit.SECONDS).build()
    }
    private val main = Handler(Looper.getMainLooper())
    private val turns = RealtimeCallTurns()
    private val pcm = ByteArrayOutputStream()
    private val audio = DuplexCallAudio(fixture, ::speech, ::failed)
    private var ws: WebSocket? = null
    private var ready = false
    private var closed = false
    private var muted = false
    private var capturing: Long? = null
    private var pendingInput = false
    private var hearing = ""
    private var saying = ""
    private var completion: ((Boolean) -> Unit)? = null
    private var responseDone = false
    private var receivedAudio = false
    private val connectionTimeout = Runnable { failed() }
    private val inputTimeout = Runnable { failed() }
    private val outputTimeout = Runnable { failed() }
    private val pendingBytes = AtomicInteger()
    override val playbackLevel get() = audio.outputLevel
    val inputLevel get() = audio.inputLevel

    fun open() {
        val profile = selection.profile
        val request = Request.Builder().url(profile.socketEndpoint).header("Authorization", "Bearer " + selection.key).apply {
            selection.headers.forEach { (k, v) -> header(k, v) }
        }.build()
        main.postDelayed(connectionTimeout, 6000)
        ws = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = post {
                send(profile.sessionUpdate())
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.length > 1_000_000 || pendingBytes.addAndGet(text.length) > 3_000_000) {
                    webSocket.cancel(); post(::failed); return
                }
                post { try { receive(JSONObject(text)) } finally { pendingBytes.addAndGet(-text.length) } }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = post(::failed)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = post(::failed)
        })
    }
    private fun post(action: () -> Unit) { main.post { if (!closed) try { action() } catch (_: Exception) { failed() } } }
    private fun event(type: String) = JSONObject().put("type", type)
    private fun send(json: JSONObject) {
        val socket = checkNotNull(ws)
        check(socket.queueSize() < 1024 * 1024 && socket.send(json.toString()))
    }
    private fun speech(frame: PcmVoiceDetector.Frame) {
        if (!ready || closed || muted) return
        try {
            if (!authorized()) { failed(); return }
            if (frame.started) {
                capturing = if (pendingInput) null else onStart()
                fixture?.trace("vad.start", "frames=" + frame.audio.size + " upload=" + (capturing != null))
                if (capturing != null) pcm.reset()
            }
            val turn = capturing ?: return
            val bytes = if (frame.audio.size == 1) frame.audio.first() else ByteArrayOutputStream().apply { frame.audio.forEach(::write) }.toByteArray()
            pcm.write(bytes)
            send(event("input_audio_buffer.append").put("audio", Base64.encodeToString(bytes, Base64.NO_WRAP)))
            if (frame.ended) {
                fixture?.trace("vad.end", "bytes=" + pcm.size())
                turns.commit(turn); pendingInput = true; capturing = null; hearing = ""
                send(event("input_audio_buffer.commit")); main.postDelayed(inputTimeout, 12000)
            }
        } catch (_: Exception) { failed() }
    }
    private fun receive(e: JSONObject) {
        if (!authorized()) { failed(); return }
        val type = e.optString("type")
        val response = e.optJSONObject("response")
        val id = e.optString("response_id")
        when (type) {
            "session.updated" -> if (!ready) {
                main.removeCallbacks(connectionTimeout); check(authorized()); audio.open(muted); ready = true; onReady()
            }
            "input_audio_buffer.committed" -> turns.committed(e.getString("item_id"))
            "conversation.item.input_audio_transcription.delta", "conversation.item.input_audio_transcription.completed" -> {
                val final = type.endsWith(".completed")
                val turn = turns.transcript(e.getString("item_id"), final) ?: return
                hearing = if (final) e.getString("transcript").take(4000) else (hearing + e.getString("delta")).take(4000)
                if (final) { pendingInput = false; main.removeCallbacks(inputTimeout); pcm.reset() }
                onTranscript(turn, hearing, final)
            }
            "conversation.item.input_audio_transcription.failed" -> if (turns.transcript(e.getString("item_id"), true) != null) failed()
            "response.created" -> if (response != null) turns.created(response.getString("id"),
                response.optJSONObject("metadata")?.optString("turn")?.toLongOrNull())
            "response.audio.delta", "response.output_audio.delta" -> if (turns.owns(id) && !responseDone) {
                audio.enqueue(Base64.decode(e.getString("delta"), Base64.DEFAULT)); receivedAudio = true; watchOutput()
            } else fixture?.trace("audio.staleDropped", "discarded")
            "response.audio_transcript.delta", "response.output_audio_transcript.delta" -> if (turns.owns(id) && !responseDone) {
                saying = (saying + e.getString("delta")).take(4000); onCaption(saying); watchOutput()
            }
            "response.done" -> if (response != null && turns.owns(response.optString("id")) && !responseDone) {
                check(response.optString("status") == "completed" && receivedAudio)
                responseDone = true
                main.removeCallbacks(outputTimeout); main.postDelayed(outputTimeout, 48000)
                val owner = response.getString("id")
                audio.drain { if (!closed && turns.owns(owner)) {
                    main.removeCallbacks(outputTimeout); turns.cancel()
                    val done = completion; completion = null; done?.invoke(true)
                } }
            }
            "error" -> if (e.optJSONObject("error")?.optString("code") != "response_cancel_not_active") failed()
        }
    }
    private fun watchOutput() { main.removeCallbacks(outputTimeout); main.postDelayed(outputTimeout, 12000) }
    override fun speak(text: String, done: (Boolean) -> Unit) {
        try {
            stop(); check(ready && !closed && authorized()); completion = done; receivedAudio = false; responseDone = false; saying = ""
            val token = turns.request()
            send(readingResponse(text, token)); watchOutput()
        } catch (_: Exception) { failed() }
    }
    override fun stop() {
        val active = completion != null; completion = null; main.removeCallbacks(outputTimeout)
        val id = turns.cancel()
        if (ready && active) {
            audio.flush()
            if (!responseDone) {
                val cancel = event("response.cancel"); if (id != null) cancel.put("response_id", id)
                runCatching { send(cancel) }.onFailure { post(::failed) }
            }
        }
    }
    fun mute(value: Boolean) {
        if (closed) return
        try {
            muted = value; audio.mute(value)
            if (value) {
                if (capturing != null) send(event("input_audio_buffer.clear"))
                capturing = null; pendingInput = false; pcm.reset(); turns.discardInput(); main.removeCallbacks(inputTimeout)
            }
        } catch (_: Exception) { failed() }
    }
    private fun failed() {
        if (closed) return
        // Only a committed local endpoint may be replayed through ASR after a disconnect.
        val recover = if (pendingInput && !muted) pcm.toByteArray() else null
        close(); onFallback(recover)
    }
    override fun close() {
        if (closed) return
        closed = true; ready = false; completion = null; main.removeCallbacksAndMessages(null)
        try { audio.close() } finally { ws?.cancel(); ws = null; pcm.reset() }
    }
}
