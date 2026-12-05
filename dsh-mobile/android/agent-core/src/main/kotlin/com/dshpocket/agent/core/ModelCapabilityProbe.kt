package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import java.util.zip.CRC32
import java.util.zip.DeflaterOutputStream

object ModelCapabilityProbe {
    enum class Status { SUPPORTED, UNSUPPORTED, UNKNOWN }
    data class Result(val connected: Boolean, val vision: Status, val tools: Status, val error: String? = null)
    private val random = SecureRandom()
    private val palette = mapOf("red" to 0xe53935, "blue" to 0x194ad8, "green" to 0x168535,
        "yellow" to 0xffdf00, "black" to 0x151515, "white" to 0xffffff)

    fun run(model: ModelClient): Result {
        val ping = model.complete(ModelRequest(listOf(AgentMessage.User("Reply with OK.")), emptyList()))
        if (ping is ModelReply.Failure) return Result(false, Status.UNKNOWN, Status.UNKNOWN, safeError(ping))
        val colors = palette.keys.shuffled(random).take(3)
        val image = ModelImagePart("image/png", Base64.getEncoder().encodeToString(stripes(colors.map(palette::getValue))))
        val prompt = "Name the three vertical bands from left to right using only English color words, separated by commas."
        val visual = model.complete(ModelRequest(listOf(AgentMessage.User(prompt, listOf(image))), emptyList()))
        val vision = classify(visual, visual is ModelReply.Text && visual.text.trim().lowercase(Locale.ROOT)
            .trimEnd('.').split(Regex("[,，\\s]+")) == colors)
        val nonce = (100000 + random.nextInt(900000)).toString()
        val spec = ToolSpec("confirm_sample", "Return the supplied sample code.", mapOf("type" to "object",
            "properties" to mapOf("code" to mapOf("type" to "string")), "required" to listOf("code")))
        val structured = model.complete(ModelRequest(listOf(AgentMessage.User("Call confirm_sample with code " + nonce)), listOf(spec)))
        val call = (structured as? ModelReply.Calls)?.calls?.singleOrNull()
        val tools = classify(structured, call?.name == spec.name && call.arguments == mapOf("code" to nonce))
        return Result(true, vision, tools)
    }

    private fun classify(reply: ModelReply, valid: Boolean): Status = when {
        valid -> Status.SUPPORTED
        reply !is ModelReply.Failure -> Status.UNSUPPORTED
        reply.code in setOf("http-400", "http-415", "http-422", "provider-blocked") -> Status.UNSUPPORTED
        else -> Status.UNKNOWN
    }

    private fun safeError(failure: ModelReply.Failure): String = when {
        failure.message.contains("timed out", true) || failure.message.contains("timeout", true) ||
            failure.code in setOf("http-408", "http-504") -> "timeout"
        failure.code in setOf("http-401", "http-403", "http-429", "missing-key", "missing-model") -> failure.code
        else -> "model-transport"
    }

    private fun stripes(rgb: List<Int>): ByteArray {
        val width = 96
        val height = 48
        val result = ByteArrayOutputStream()
        val png = DataOutputStream(result)
        png.write(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))
        fun chunk(name: String, data: ByteArray) {
            val type = name.toByteArray(Charsets.US_ASCII)
            png.writeInt(data.size)
            png.write(type)
            png.write(data)
            png.writeInt(CRC32().apply { update(type); update(data) }.value.toInt())
        }
        val header = ByteArrayOutputStream()
        DataOutputStream(header).use { it.writeInt(width); it.writeInt(height); it.write(byteArrayOf(8, 2, 0, 0, 0)) }
        chunk("IHDR", header.toByteArray())
        val pixels = ByteArrayOutputStream()
        DeflaterOutputStream(pixels).use { out -> repeat(height) {
            out.write(0)
            repeat(width) { x ->
                val value = rgb[x * rgb.size / width]
                out.write(value shr 16); out.write(value shr 8); out.write(value)
            }
        } }
        chunk("IDAT", pixels.toByteArray())
        chunk("IEND", byteArrayOf())
        return result.toByteArray()
    }
}
