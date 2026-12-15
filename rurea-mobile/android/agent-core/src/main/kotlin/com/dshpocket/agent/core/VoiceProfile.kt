package com.dshpocket.agent.core

import java.net.URI
import kotlinx.serialization.json.*

class VoiceProfile private constructor(val id: String, val name: String, val mode: String, val speech: String,
    val transcription: String, val realtime: String, val voice: String, val speed: Double, val speechModel: String, val asrModel: String,
    val realtimeModel: String) {
    fun metadata() = buildJsonObject {
        put("id", id); put("name", name); put("mode", mode); put("speech", speech); put("transcription", transcription)
        put("realtime", realtime); put("voice", voice); put("speed", speed); put("speechModel", speechModel); put("asrModel", asrModel); put("realtimeModel", realtimeModel)
    }
    fun speechRequest(text: String) = buildJsonObject {
        put("model", speechModel); put("input", text); put("voice", voice); put("speed", speed); put("response_format", "wav")
    }.toString()
    companion object {
        fun parse(raw: String): VoiceProfile {
            val j = Json.parseToJsonElement(raw).jsonObject
            fun field(k: String, default: String = "") = (j[k]?.jsonPrimitive?.content ?: default).trim().also { require(it.length <= 2048) }
            val mode = field("mode", "compatible"); require(mode in setOf("compatible", "custom", "realtime"))
            fun endpoint(key: String): String = field(key).also { value -> if (value.isNotEmpty()) {
                val uri = URI(value)
                val loopback = uri.host in setOf("localhost", "127.0.0.1", "[::1]")
                val queryAllowed = uri.rawQuery == null || key == "realtime" && uri.rawQuery.matches(Regex("model=[A-Za-z0-9_.-]{1,100}"))
                require(uri.host != null && uri.rawUserInfo == null && uri.rawFragment == null && queryAllowed &&
                    if (key == "realtime") uri.scheme == "wss" || loopback && uri.scheme == "ws"
                    else uri.scheme == "https" || loopback && uri.scheme == "http") { "端点须使用安全连接，凭据请填入密钥或请求头" }
            } }
            val id = field("id"); require(id.matches(Regex("[A-Za-z0-9_-]{1,64}")) && id != "system")
            val name = field("name"); require(name.length in 1..64)
            val tts = endpoint("speech"); val asr = endpoint("transcription"); val rt = endpoint("realtime")
            require(if (mode == "realtime") rt.isNotEmpty() else tts.isNotEmpty() || asr.isNotEmpty())
            val rate = field("speed", "1").toDouble(); require(rate in 0.25..4.0)
            val legacyModel = URI(rt).rawQuery?.removePrefix("model=") ?: "gpt-realtime"
            val model = field("realtimeModel").ifEmpty { legacyModel }
            require(model.matches(Regex("[A-Za-z0-9_.-]{1,100}")))
            return VoiceProfile(id, name, mode, tts, asr, rt, field("voice", "alloy"), rate, field("speechModel", "tts-1"), field("asrModel", "whisper-1"), model)
        }
        fun headers(raw: String): Map<String,String> {
            val values = Json.parseToJsonElement(raw.ifBlank { "{}" }).jsonObject
            require(values.size <= 16)
            return values.mapValues { (name, value) ->
                require(name.matches(Regex("[a-zA-Z0-9-]{1,64}")) && name.lowercase() !in setOf("host", "content-length", "connection", "transfer-encoding", "upgrade", "content-type"))
                value.jsonPrimitive.also { require(it.isString) }.content.also { require(it.length <= 2048 && it.all { c -> c.code in 32..126 }) }
            }
        }
        fun transcript(raw: String) = Json.parseToJsonElement(raw).jsonObject.getValue("text").jsonPrimitive.also { require(it.isString) }.content.trim().take(4000)
    }
}

object VoicePlaybackPolicy {
    fun cloud(profile: VoiceProfile?, consent: Boolean, hasKey: Boolean) = consent && hasKey && profile != null && (profile.speech.isNotEmpty() || profile.mode == "realtime")
}
