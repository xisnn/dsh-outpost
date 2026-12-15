package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import kotlinx.serialization.json.*

/** One response per connection. Stop collecting immediately at completion or protocol failure. */
class RealtimeSpeechResponse(private val transcription: Boolean) {
    private val output = ByteArrayOutputStream()
    var complete = false; private set
    fun accept(raw: String, decode: (String) -> ByteArray): Boolean {
        if (complete) return true
        require(raw.length <= 2_000_000)
        val event = Json.parseToJsonElement(raw).jsonObject
        when (event["type"]?.jsonPrimitive?.content) {
            "response.audio.delta", "response.output_audio.delta" -> if (!transcription) {
                val bytes = decode(event.getValue("delta").jsonPrimitive.content)
                require(output.size() + bytes.size <= 8 * 1024 * 1024); output.write(bytes)
            }
            "response.done" -> if (!transcription) {
                require(event.getValue("response").jsonObject["status"]?.jsonPrimitive?.content == "completed" && output.size() > 0); complete = true
            }
            "conversation.item.input_audio_transcription.completed" -> if (transcription) {
                val value = event.getValue("transcript").jsonPrimitive; require(value.isString)
                output.write(value.content.trim().take(4000).toByteArray()); complete = true
            }
            "error", "conversation.item.input_audio_transcription.failed" -> error("语音服务未完成请求")
        }
        return complete
    }
    fun result(): ByteArray { check(complete); return output.toByteArray() }
}
