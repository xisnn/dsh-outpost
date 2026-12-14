package com.dshpocket.agent

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.SpeechRecognizer
import com.dshpocket.agent.core.*
import com.dshpocket.agent.core.VoiceCallState.*
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Application-owned call. All methods and device callbacks run on the main looper. */
internal class VoiceCallController private constructor(private val app: Context) {
    companion object {
        private var instance: VoiceCallController? = null
        fun get(context: Context) = instance ?: VoiceCallController(context.applicationContext).also { instance = it }
    }
    private val main = Handler(Looper.getMainLooper())
    private val runtime get() = AgentRuntime.get(app, origin.takeIf { it.isNotEmpty() })
    private val machine = VoiceCallMachine()
    private val gate = VoiceExecutionGate()
    private val mic = VoiceRecognitionRouter(app).also { it.notice = { message -> status = message } }
    private var echo = VoiceCallEchoGuard()
    private var idle = VoiceCallIdlePolicy(0)
    private var route: CallAudioRoute? = null
    private var voice: CallVoice? = null
    private val profiles = VoiceProfileStore(app)
    private var realtime: RealtimeCallSession? = null
    private var realtimeSelection: VoiceProfileStore.Selection? = null
    private var replayPcm: ByteArray? = null
    private var playbackText = ""
    private val output get() = realtime ?: voice
    private var freeNotice = ""
    private var fixture: VoiceCallFixture? = null
    private var origin = ""
    private var started = 0L
    private var startedLabel = ""
    private var duration = 0L
    private var run: String? = null
    private var recognitionTurn: Long? = null
    private var nextListen = 0L
    private var spokenTurns = 0
    private var heardSpeech = false
    private var connected = false
    private var muted = false
    private var speaker = true
    private var level = 0f
    private var partial = ""
    private var spokenLine = ""
    private var status = ""
    private var attention = ""
    private var offset = 0L

    private val captions = ArrayDeque<String>()
    private val queue = ArrayDeque<String>()
    private var batch = 0L
    private val now get() = SystemClock.elapsedRealtime() + offset
    val id get() = machine.generation
    val active get() = machine.state !in setOf(Idle, Ended, Error)

    fun snapshot() = JSONObject().put("id", id).put("state", machine.state.name).put("muted", muted)
        .put("speaker", speaker).put("level", meter.toDouble())
        .put("partial", partial).put("status", status.ifEmpty { freeNotice })
        .put("spokenLine", if (machine.state == Speaking) spokenLine else "")
        .put("captions", JSONArray(captions.toList())).put("elapsed", if (active) now - started else duration)
        .put("sessionId", origin).toString()

    val meter: Float get() = if (machine.state == Speaking) output?.playbackLevel ?: 0f else realtime?.inputLevel ?: level

    fun start() {
        val owner = machine.begin() ?: return
        offset = 0; started = now; duration = 0
        idle = VoiceCallIdlePolicy(started); echo = VoiceCallEchoGuard()
        spokenTurns = 0; heardSpeech = false; muted = false; speaker = true; connected = false; partial = ""; status = ""; attention = ""
        captions.clear(); level = 0f; nextListen = 0L
        mic.localOnly = false; freeNotice = ""; replayPcm = null; playbackText = ""; spokenLine = ""
        try {
            origin = AgentRuntime.get(app).voiceOrigin()
            startedLabel = SimpleDateFormat("HH:mm", Locale.ROOT).format(Date())
            fixture = VoiceCallFixture.open(app)
            if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                finish("需要麦克风权限，请在设置中允许后重试。"); return
            }
            val wantsRealtime = profiles.realtimeSelected()
            val selection = if (wantsRealtime) profiles.active() else null
            if (!wantsRealtime && fixture == null && !mic.available()) { finish(VoiceRecognitionRouter.INSTALL_MESSAGE); return }
            val intent = Intent(app, VoiceCallService::class.java).putExtra("owner", owner)
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(intent) else app.startService(intent)
            route = CallAudioRoute(app) {
                if (owner == id && active) finish("通话被其他音频打断，可在回到应用后重新拨打。")
            }
            route?.open()
            val ready: (String?) -> Unit = { error -> if (owner == id && machine.state == Connecting && !wantsRealtime) {
                if (error != null) finish(error) else connected(owner)
            } }
            voice = if (fixture?.fakeVoice == true) fixture!!.voice().also { main.postDelayed({ ready(null) }, 2200) }
                else ProfileCallVoice(app, ready) { message -> status = message }
            if (wantsRealtime) {
                mic.localOnly = true; (voice as? ProfileCallVoice)?.localOnly = true
                if (selection == null) fallback("此档案未配置密钥，已切换本机语音。", null)
                else {
                    realtimeSelection = selection
                    val channel = RealtimeCallSession(selection, fixture, ::authorized,
                        { if (id == owner && active) { status = "实时语音已连接"; connected(owner) } },
                        ::startUtterance, ::recognized, { delta -> if (machine.state == Speaking) spokenLine = delta },
                        { retained -> if (id == owner && active) fallback("实时连接暂不可用，已切换本机语音。", retained) })
                    realtime = channel
                    try { channel.open() } catch (_: Exception) { fallback("实时连接未就绪，已切换本机语音。", null) }
                }
            }
            main.post(tick)
        } catch (failure: Exception) { finish("无法启动通话：" + (failure.localizedMessage ?: "音频服务暂不可用")) }
    }

    private fun connected(owner: Long) {
        connected = true; machine.move(owner, Listening); listen()
    }
    private fun authorized() = realtimeSelection?.let(profiles::permitsRealtime) == true
    private fun startUtterance(): Long? {
        if (VoiceTurnPolicy.interruptOnly(machine.state)) { idle.content(now); interrupt(); return null }
        if (muted || machine.state != Listening || recognitionTurn != null) return null
        idle.content(now); return gate.listen().also { recognitionTurn = it }
    }
    private fun fallback(message: String, retained: ByteArray?) {
        realtime?.close(); realtime = null; realtimeSelection = null; stopListening()
        // Convert a fully delimited 24 kHz utterance for the existing 16 kHz local routes.
        replayPcm = retained?.let { pcm -> ByteArray(pcm.size / 6 * 4) { i -> pcm[(i / 2 * 3 / 2) * 2 + i % 2] } }
        freeNotice = message; status = ""; caption(message); fixture?.trace("fallback", message)
        if (machine.state == Connecting) connected(id)
        else if (machine.state == Speaking && playbackText.isNotEmpty()) {
            queue.addFirst(playbackText); playNext(++batch)
        }
        listen()
    }
    private fun listen() {
        if (realtime != null || muted || recognitionTurn != null || now < nextListen || machine.state !in setOf(Listening, Thinking, Speaking)) return
        val turn = gate.listen(); recognitionTurn = turn
        val recorded = replayPcm ?: fixture?.takePcm(); replayPcm = null
        if (fixture?.holdsRecognizer == true && recorded == null) return
        try {
            mic.listen({ level = it }, { text, final -> recognized(turn, text, final) }, { code ->
                if (recognitionTurn == turn) {
                    stopListening()
                    if (code in setOf(SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_RECOGNIZER_BUSY)) nextListen = now + 400
                    else if (mic.localOnly && code != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        status = freeNotice + if (code == VoiceRecognitionRouter.NEEDS_PACK) VoiceRecognitionRouter.INSTALL_MESSAGE else " 本机识别正在重试，可安装离线语音包。"
                        nextListen = now + if (code == VoiceRecognitionRouter.NEEDS_PACK) 5000 else 1500
                    }
                    else if (code == VoiceRecognitionRouter.NEEDS_PACK) finish(VoiceRecognitionRouter.INSTALL_MESSAGE)
                    else finish("语音识别中断（$code），请检查麦克风和识别服务后重试。")
                }
            }, recorded)
            if (mic.localOnly) fixture?.route(mic.lastRoute.name)
        } catch (failure: Exception) { finish("无法连接语音识别服务，请检查系统服务后重试。") }
    }
    private fun stopListening() {
        recognitionTurn = null; gate.cancel(); mic.close(); level = 0f; partial = ""
    }
    private fun recognized(turn: Long, text: String, final: Boolean) {
        if (recognitionTurn != turn || muted) return
        val playing = machine.state == Speaking || attention.isNotEmpty()
        val rejected = echo.rejects(text, now, playing)
        if (VoiceTurnPolicy.interruptOnly(machine.state)) {
            if (!rejected) interrupt()
            else if (final) { stopListening(); nextListen = now + 400 }
            return
        }
        if (!final) { if (!rejected) partial = text; return }
        val accepted = gate.accept(turn, true, text, rejected)
        stopListening(); nextListen = now + 180
        if (!accepted || !machine.move(id, Thinking)) return
        heardSpeech = true
        idle.content(now); caption("我 · $text"); status = "正在处理"; attention = ""
        val result = AgentService.launchCloud(app, text, null, voiceOrigin = origin,
            firstVoiceMarker = if (spokenTurns == 0) "语音通话 · $startedLabel" else null)
        if (!result.optBoolean("ok")) {
            status = when (result.optString("code")) {
                "RUN_ACTIVE" -> "当前任务仍在运行，请稍后再说。"
                "DATA_CONSENT_REQUIRED" -> "请收起通话，在聊天中确认数据说明。"
                "MODEL_NOT_CONFIGURED" -> "请收起通话，在设置中配置对话模型。"
                else -> "无法开始本轮：" + result.optString("code")
            }
            machine.move(id, Listening); return
        }
        spokenTurns++; run = result.getString("runId")
    }
    private fun caption(line: String) {
        captions.addLast(line); if (captions.size > 32) captions.removeFirst()
    }
    private fun updateBrain(task: String) {
        val snap = runtime.overlaySnapshot()
        if (snap.optString("runId") == task && snap.optBoolean("active")) {
            val prompt = when {
                snap.optJSONObject("pendingApproval") != null -> "需要你审批，请收起通话后查看。"
                snap.optJSONObject("pendingHandoff") != null -> "需要你接管手机，请收起通话后处理。"
                else -> ""
            }
            status = prompt.ifEmpty { "第 " + snap.optInt("step").coerceAtLeast(1) + " 步 · " + snap.optString("actionLabel") }
            if (prompt.isNotEmpty() && prompt != attention) { caption(prompt); echo.remember(prompt, now); output?.speak(prompt) { echo.stopped(now) } }
            attention = prompt
            return
        }
        val answer = runtime.voiceAnswer(origin, task) ?: return
        run = null; status = ""; attention = ""; idle.content(now); caption("Rurea · $answer"); speak(answer)
    }
    private fun speak(text: String) {
        if (!machine.move(id, Speaking)) return
        stopListening()
        queue.clear(); queue.addAll(VoiceSentenceSplitter.split(text)); playNext(++batch); listen()
    }
    private fun playNext(token: Long) {
        if (batch != token || machine.state != Speaking) return
        val line = queue.removeFirstOrNull()
        if (line == null) { endPlayback(); return }
        playbackText = line; spokenLine = if (realtime == null) line else ""
        echo.remember(line, now)
        output?.speak(line) { ok -> if (batch == token) {
            if (mic.localOnly && realtime == null) fixture?.trace("local.playback", "completed=" + ok)
            if (ok) playNext(token) else { endPlayback(); status = "本句已保留在字幕中，可以继续说话。" }
        } }
    }
    private fun endPlayback() {
        if (!machine.move(id, Listening)) return
        stopListening()
        batch++; queue.clear(); output?.stop(); echo.stopped(now); playbackText = ""; spokenLine = ""
        nextListen = now + if (realtime == null) 1800 else 0
    }
    fun interrupt() {
        if (!VoiceTurnPolicy.interruptOnly(machine.state)) return
        val task = run
        run = null
        task?.let { runtime.stopNotificationRun(it, "voice-turn-ended") }
        endPlayback()
        attention = ""; status = "已打断，请说下一句。"
    }
    fun mute() { if (active) { muted = !muted; realtime?.mute(muted); if (muted) stopListening() else listen() } }
    fun speaker() { if (active) { speaker = !speaker; route?.speaker(speaker) } }

    private val tick = object : Runnable {
        override fun run() {
            if (!active) return
            try {
                if (realtime != null && !authorized()) fallback("已按当前设置切换本机语音。", null)
                fixture?.takeInput()?.let { (kind, value) -> when (kind) {
                    "partial", "final" -> recognitionTurn?.let { recognized(it, value, kind == "final") }
                    "advance" -> offset += value.toLongOrNull()?.coerceIn(0, 300_000) ?: 0
                } }
                if (machine.state == Connecting && now - started > 15000) {
                    if (realtime != null) fallback("实时连接超时，已切换本机语音。", null)
                    else finish("系统朗读服务连接超时，请重试。")
                }
                run?.let(::updateBrain)
                when (idle.check(now)) {
                    VoiceCallIdlePolicy.Decision.End -> finish()
                    VoiceCallIdlePolicy.Decision.Remind -> { val reminder = "还在吗？半分钟后会结束通话。"; caption(reminder); if (machine.state == Listening) speak(reminder) }
                    VoiceCallIdlePolicy.Decision.Wait -> Unit
                }
                if (now >= nextListen) listen()
            } catch (failure: Exception) { finish("通话中断：" + (failure.localizedMessage ?: "请重试")) }
            if (active) main.postDelayed(this, 200)
        }
    }
    fun finish(error: String? = null) {
        if (!machine.move(id, if (error == null) Ended else Error)) return
        duration = (now - started).coerceAtLeast(0); status = error.orEmpty()
        main.removeCallbacksAndMessages(null); batch++; queue.clear(); replayPcm = null
        try { runCatching { stopListening() }; runCatching { realtime?.close() }; runCatching { voice?.close() } }
        finally {
            realtime = null; realtimeSelection = null; voice = null
            try { runCatching { route?.close() } } finally { route = null; VoiceCallService.end(id) }
        }
        fixture?.trace("call.closed", "state=" + machine.state.name)
        val task = run; run = null
        task?.let { runtime.stopNotificationRun(it, "voice-turn-ended") }
        if (connected) {
            val seconds = duration / 1000
            val elapsed = String.format(Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60)
            runtime.voiceMarker(origin, when {
                spokenTurns > 0 -> "通话结束 · $elapsed"
                heardSpeech -> "语音通话 · $elapsed · 本轮未提交"
                else -> "语音通话 · $elapsed · 没有说话"
            }, task)
        }
    }
}
