package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * R27.13 vision roles.
 *
 * Two roles exist and both are answered by the model that can see, never by the
 * model that drives the tools:
 *
 *  - describe: tell a blind assistant what is on one screenshot, in four fixed
 *    sections, describing only and never advising;
 *  - locate: find one element in one screenshot and return its box in 0..1000
 *    coordinates plus the text actually seen there, or null when it is absent.
 *    The confirm variant answers yes or no for a box that is already marked.
 *
 * Neither role may carry tools, and neither role ever receives a protected or
 * payment screen.
 */
object VisionRoles {

    enum class Role { DESCRIBE, LOCATE, CONFIRM }

    const val COORDINATE_SPACE = 1000

    fun confirmationBox(value: Any?): List<Int>? {
        val input = value as? List<*> ?: return null
        if (input.size != 4) return null
        val box = input.map {
            val number = (it as? Number)?.toDouble() ?: return null
            if (number !in 0.0..COORDINATE_SPACE.toDouble() || number % 1.0 != 0.0) return null
            number.toInt()
        }
        return box.takeIf { it[0] < it[2] && it[1] < it[3] }
    }

    fun pixelBox(box: List<Int>, width: Int, height: Int): List<Int>? {
        if (width <= 0 || height <= 0 || confirmationBox(box) == null) return null
        val pixels = box.mapIndexed { index, point ->
            val size = if (index % 2 == 0) width else height
            (point.toLong() * size / COORDINATE_SPACE).toInt()
        }
        return pixels.takeIf { it[2] - it[0] >= 3 && it[3] - it[1] >= 3 }
    }
    const val MAX_INTERACTIVE_LINES = 15
    const val MAX_CLUE_LINES = 2

    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    /** The fixed four-section describe contract. */
    const val DESCRIBE_SECTIONS = "SCREEN / INTERACTIVE / NOTABLE / CLUES"

    fun describePrompt(): String = buildString {
        append("You are describing one phone screenshot to an assistant that cannot see it. ")
        append("Describe only. Do not advise, do not propose actions, do not judge what to tap.\n")
        append("Answer with exactly four sections, in this order, each on its own line:\n")
        append("SCREEN: one sentence saying what screen this is.\n")
        append("INTERACTIVE: at most ")
        append(MAX_INTERACTIVE_LINES)
        append(" lines, one per element a person could interact with, each as ")
        append("'- <what it is> @ (x, y)' with x and y in 0..")
        append(COORDINATE_SPACE)
        append(" measured on the screenshot.\n")
        append("NOTABLE: anomalies, popups, warnings, empty or broken areas, or 'none'.\n")
        append("CLUES: at most ")
        append(MAX_CLUE_LINES)
        append(" lines naming what on this screen bears on the task, or 'none'.\n")
        append("Never invent text you cannot read. If the screenshot is unreadable, say so in SCREEN.")
    }

    fun locatePrompt(target: String): String = buildString {
        append("You are looking at one phone screenshot. Find this element: ")
        append(target.trim())
        append("\nAnswer with a single JSON object and nothing else: ")
        append("{\"bbox_2d\": [x1, y1, x2, y2], \"seen\": \"<text you actually read there>\"} ")
        append("with x1,y1,x2,y2 in 0..")
        append(COORDINATE_SPACE)
        append(" on the screenshot. ")
        append("If the element is not present, or more than one element could be meant, answer exactly null. ")
        append("Never guess a box for something you cannot see.")
    }

    fun confirmPrompt(target: String): String = buildString {
        append("You are looking at one phone screenshot. A red box is drawn on it. ")
        append("Answer with exactly one word, yes or no: does the red box contain ")
        append(target.trim())
        append("? Answer no when the box is empty, ambiguous or shows something else.")
    }

    fun prompt(role: Role, target: String? = null): String = when (role) {
        Role.DESCRIBE -> describePrompt()
        Role.LOCATE -> locatePrompt(target.orEmpty())
        Role.CONFIRM -> confirmPrompt(target.orEmpty())
    }

    /** Every vision request carries no tools at all. */
    fun request(role: Role, image: ModelImagePart, target: String? = null): ModelRequest =
        ModelRequest(
            messages = listOf(
                AgentMessage.System(prompt(role, target)),
                AgentMessage.User(role.name.lowercase() + " this screenshot", listOf(image)),
            ),
            tools = emptyList(),
        )

    /** Null when the screen may be shown to the vision model, otherwise the denial code. */
    fun denialFor(
        packageName: String?,
        sensitive: Boolean,
        sensitiveReason: String?,
        hasPasswordNode: Boolean,
        locked: Boolean = false,
    ): String? = when {
        packageName != null && ActionSafetyPolicy.isPaymentPackage(packageName) -> "PAYMENT_HARD_DENIED"
        packageName != null && AppCatalog.isPaymentRestricted(packageName) -> "PAYMENT_HARD_DENIED"
        locked -> "SCREEN_LOCKED"
        hasPasswordNode -> "PROTECTED_SCREEN"
        sensitive -> "PROTECTED_SCREEN"
        else -> null
    }

    data class Located(val box: List<Int>?, val seen: String?) {
        val found: Boolean get() = box != null
    }

    /** Parse a locate answer. Anything unparseable is "not found", never a guess. */
    fun parseLocate(raw: String): Located {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed == "null") return Located(null, null)
        val obj = runCatching { json.parseToJsonElement(trimmed).jsonObject }.getOrNull() ?: return Located(null, null)
        val box = (obj["bbox_2d"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() }
        if (box == null || box.size != 4) return Located(null, null)
        if (box.any { it < 0 || it > COORDINATE_SPACE }) return Located(null, null)
        if (box[0] >= box[2] || box[1] >= box[3]) return Located(null, null)
        val seen = (obj["seen"] as? JsonPrimitive)?.content?.trim()?.takeIf { it.isNotEmpty() }
        return Located(box, seen)
    }

    /** Parse a confirm answer. Null means the answer was not a clean yes or no. */
    fun parseConfirm(raw: String): Boolean? {
        val word = raw.trim().lowercase().split(Regex("[\\s,.:;]")).firstOrNull().orEmpty().trim()
        return when (word) {
            "yes" -> true
            "no" -> false
            else -> null
        }
    }

    data class Description(
        val screen: String,
        val interactive: List<String>,
        val notable: String,
        val clues: List<String>,
    ) {
        /** A description that breaks the contract is not usable as evidence. */
        val wellFormed: Boolean
            get() = screen.isNotBlank() && interactive.size <= MAX_INTERACTIVE_LINES && clues.size <= MAX_CLUE_LINES
    }

    fun parseDescribe(raw: String): Description {
        val lines = raw.lines().map { it.trim() }.filter { it.isNotEmpty() }
        fun section(prefix: String): List<String> = lines
            .filter { it.startsWith(prefix, ignoreCase = true) }
            .map { it.removePrefix(prefix).removePrefix(":").trim() }
            .filter { it.isNotEmpty() }
        val screen = section("SCREEN").firstOrNull().orEmpty()
        val interactive = section("INTERACTIVE").flatMap { it.split("; ") }.filter { it.isNotBlank() }
        val notable = section("NOTABLE").firstOrNull().orEmpty()
        val clues = section("CLUES").flatMap { it.split("; ") }.filter { it.isNotBlank() }
        return Description(screen, interactive.take(MAX_INTERACTIVE_LINES), notable, clues.take(MAX_CLUE_LINES))
    }

    /** The model-facing receipt for a locate answer. */
    fun locateReceipt(target: String, located: Located): JsonObject = buildJsonObject {
        put("role", "locate")
        put("target", target)
        if (located.box == null) {
            put("found", false)
        } else {
            put("found", true)
            put("bbox_2d", buildJsonArray { located.box.forEach { add(JsonPrimitive(it)) } })
            put("seen", located.seen ?: "")
        }
    }
}
