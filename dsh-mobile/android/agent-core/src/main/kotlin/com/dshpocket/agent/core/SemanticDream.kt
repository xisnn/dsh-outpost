package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import java.util.Locale

/**
 * Pure JVM semantic memory consolidation contract and merge engine for background dreaming.
 *
 * Translates natural-language conversation turns into structured topic-card mutations
 * (`upsert`, `temporal_update`, `conflict_resolve`, `remove`) while strictly enforcing
 * privacy filters (`ChatSearchText.safe`) and persona boundaries (`SoulPersonaPolicy.reserved`).
 * Runs exclusively in background consolidation calls and never touches the main chat static prefix.
 */
object SemanticDream {
    const val MAX_TURNS = 40
    const val MAX_INPUT_CHARS = 12_000
    const val MAX_TURN_CHARS = 600
    const val MAX_CARD_BODY_IN_PROMPT = 1_200
    const val MAX_ACTIONS = 24
    const val MAX_TITLE_LEN = 48
    const val MAX_KEY_LEN = 40
    const val MAX_VALUE_LEN = 240
    const val MAX_PIN_LEN = 80
    const val MAX_BODY_LEN = 12_000
    const val DREAM_MAX_OUTPUT_TOKENS = 1_024
    const val DREAM_TIMEOUT_MS = 20_000L

    data class Card(
        val title: String,
        val body: String,
        val pin: String = "",
    )

    data class Turn(
        val role: String,
        val text: String,
        val at: Long,
        val excludeFromMemory: Boolean = false,
    )

    enum class Op(val wire: String) {
        UPSERT("upsert"),
        TEMPORAL_UPDATE("temporal_update"),
        CONFLICT_RESOLVE("conflict_resolve"),
        REMOVE("remove"),
        ;

        companion object {
            fun parse(raw: String?): Op? {
                val norm = raw?.trim()?.lowercase(Locale.ROOT) ?: return null
                return entries.firstOrNull { it.wire == norm }
            }
        }
    }

    data class Action(
        val op: Op,
        val topic: String,
        val key: String,
        val value: String = "",
        val pin: String? = null,
        val reason: String = "",
    )

    data class Plan(val actions: List<Action>)

    data class ApplyResult(
        val cards: List<Card>,
        val appliedCount: Int,
        val changes: List<String>,
        val skippedCount: Int,
        val removedTitles: Set<String> = emptySet(),
    )

    private val json = Json { ignoreUnknownKeys = true; isLenient = false }
    private val codeFence = Regex("""(?s)^```(?:json)?\s*\n?(.*?)\n?\s*```$""")

    private const val SYSTEM_PROMPT =
        "You are a silent background memory consolidator. Given today's date, existing topic cards, and recent conversation turns, " +
            "extract durable, long-term useful facts about the user (preferences, habits, projects, people, device/tool workflows, constraints) " +
            "even when expressed in casual natural language.\n\n" +
            "Rules:\n" +
            "1. Only store facts that will remain useful in future conversations. Skip one-off chit-chat, greetings, transient questions, and assistant speculation.\n" +
            "2. NEVER store passwords, verification codes, tokens, API keys, bank/card numbers, secrets, or anything referencing SOUL.md or altering assistant persona/tone.\n" +
            "3. Use four exact operation types in `actions`:\n" +
            "   - `upsert`: add a new durable fact or refine an existing fact with the same (topic, key).\n" +
            "   - `temporal_update`: compare time-bound facts in existing cards against `todayIsoDate`; rewrite past future-plans into completed/past state or update stale dates.\n" +
            "   - `conflict_resolve`: when newer turns or stronger repeated signals contradict an existing card fact, overwrite the outdated fact with the current truth.\n" +
            "   - `remove`: prune an existing entry that is obsolete, expired, retracted, or no longer meaningful.\n" +
            "4. Keep `topic` concise (2-12 chars, e.g. 习惯与偏好 / 项目与决定 / 人物 / 工具与分工), `key` concise (<= 40 chars), `value` factual and concise (<= 240 chars).\n" +
            "5. Respond ONLY with a single JSON object of shape:\n" +
            "   {\"actions\":[{\"op\":\"upsert|temporal_update|conflict_resolve|remove\",\"topic\":\"...\",\"key\":\"...\",\"value\":\"...\",\"pin\":\"optional\"}]}\n" +
            "   If nothing durable should change, respond with {\"actions\":[]}."

    private fun isSafeText(text: String, safe: (String) -> Boolean): Boolean =
        text.isNotBlank() && safe(text) && !SoulPersonaPolicy.reserved(text)

    private fun cleanSingleLine(raw: String): String =
        raw.replace(Regex("[\\r\\n\\t]+"), " ").replace(Regex(" {2,}"), " ").trim()

    /**
     * Builds a bounded single-turn non-tool consolidation request, or returns null when no
     * eligible user turns exist after privacy & exclusion filtering.
     */
    fun buildRequest(
        todayIsoDate: String,
        existingCards: List<Card>,
        recentTurns: List<Turn>,
        safe: (String) -> Boolean = ChatSearchText::safe,
    ): ModelRequest? {
        val cleanDate = cleanSingleLine(todayIsoDate).take(32)
        require(cleanDate.isNotBlank()) { "todayIsoDate required" }

        val safeTurns = recentTurns.filter { turn ->
            turn.role in setOf("user", "assistant") &&
                !turn.excludeFromMemory &&
                isSafeText(turn.text, safe)
        }
        if (safeTurns.none { it.role == "user" }) return null

        val safeCards = existingCards.filter { card ->
            isSafeText(card.title, safe) &&
                (card.body.isBlank() || isSafeText(card.body, safe)) &&
                (card.pin.isBlank() || isSafeText(card.pin, safe))
        }

        val userPayload = buildString {
            append("todayIsoDate: ").append(cleanDate).append("\n\n")
            append("## Existing Topic Cards\n")
            if (safeCards.isEmpty()) {
                append("(none)\n")
            } else {
                for (card in safeCards) {
                    if (length > MAX_INPUT_CHARS / 2) break
                    append("### ").append(card.title.take(MAX_TITLE_LEN)).append('\n')
                    if (card.pin.isNotBlank()) append("pin: ").append(card.pin.take(MAX_PIN_LEN)).append('\n')
                    append(card.body.take(MAX_CARD_BODY_IN_PROMPT)).append("\n\n")
                }
            }
            append("## New Conversation Turns\n")
            val selected = mutableListOf<String>()
            var remaining = (MAX_INPUT_CHARS - length).coerceAtLeast(1_000)
            for (turn in safeTurns.takeLast(MAX_TURNS).asReversed()) {
                val line = "[${turn.role}] ${cleanSingleLine(turn.text).take(MAX_TURN_CHARS)}"
                if (line.length + 1 > remaining && selected.isNotEmpty()) break
                selected += line
                remaining -= (line.length + 1)
            }
            for (line in selected.asReversed()) {
                append(line).append('\n')
            }
        }

        return ModelRequest(
            messages = listOf(
                AgentMessage.System(SYSTEM_PROMPT),
                AgentMessage.User(userPayload.trim()),
            ),
            tools = emptyList(),
            sessionId = null,
        )
    }

    /**
     * Parses and strictly validates the model's JSON output.
     * Tolerates markdown code fences. Returns null if the output is malformed JSON or missing `actions`
     * so callers can seamlessly fall back to local rule extraction.
     */
    fun parsePlan(
        raw: String,
        safe: (String) -> Boolean = ChatSearchText::safe,
    ): Plan? {
        val stripped = stripFence(raw) ?: return null
        val root = runCatching { json.parseToJsonElement(stripped).jsonObject }.getOrNull() ?: return null
        val actionsEl = root["actions"] as? JsonArray ?: return null

        val accepted = mutableListOf<Action>()
        for (item in actionsEl) {
            if (accepted.size >= MAX_ACTIONS) break
            val obj = item as? JsonObject ?: continue
            val op = Op.parse(obj.stringField("op")) ?: continue
            val topic = cleanSingleLine(obj.stringField("topic").orEmpty())
            val key = cleanSingleLine(obj.stringField("key").orEmpty())
            val value = cleanSingleLine(obj.stringField("value").orEmpty())
            val rawPin = obj.stringField("pin")?.let(::cleanSingleLine)
            val reason = cleanSingleLine(obj.stringField("reason").orEmpty()).take(120)

            if (!validField(topic, MAX_TITLE_LEN, safe)) continue
            if (!validField(key, MAX_KEY_LEN, safe)) continue
            if (op != Op.REMOVE && !validField(value, MAX_VALUE_LEN, safe)) continue
            val validatedPin = when {
                rawPin == null -> null
                rawPin.isEmpty() -> null
                validField(rawPin, MAX_PIN_LEN, safe) -> rawPin
                else -> continue
            }

            accepted += Action(
                op = op,
                topic = topic,
                key = key,
                value = if (op == Op.REMOVE) "" else value,
                pin = validatedPin,
                reason = reason,
            )
        }
        return Plan(accepted)
    }

    /**
     * Deterministically applies a validated [Plan] onto [existingCards] while preserving
     * withheld/protected titles and rejecting any mutation that violates safety or length bounds.
     */
    fun applyPlan(
        existingCards: List<Card>,
        plan: Plan,
        protectedTitles: Set<String> = emptySet(),
        safe: (String) -> Boolean = ChatSearchText::safe,
    ): ApplyResult {
        val draft = LinkedHashMap<String, Card>()
        for (card in existingCards) {
            draft[card.title] = card
        }
        val changes = mutableListOf<String>()
        val removedTitles = linkedSetOf<String>()
        var applied = 0
        var skipped = 0

        for (action in plan.actions) {
            if (action.topic in protectedTitles ||
                !validField(action.topic, MAX_TITLE_LEN, safe) ||
                !validField(action.key, MAX_KEY_LEN, safe) ||
                (action.op != Op.REMOVE && !validField(action.value, MAX_VALUE_LEN, safe)) ||
                (action.pin != null && action.pin.isNotEmpty() && !validField(action.pin, MAX_PIN_LEN, safe))
            ) {
                skipped++
                continue
            }

            when (action.op) {
                Op.REMOVE -> {
                    val current = draft[action.topic]
                    if (current == null) {
                        skipped++
                        continue
                    }
                    val lines = if (current.body.isEmpty()) mutableListOf() else current.body.lines().toMutableList()
                    val beforeSize = lines.size
                    lines.removeAll { matchesKeyLine(it, action.key) }
                    if (lines.size == beforeSize) {
                        skipped++
                        continue
                    }
                    val nextBody = lines.joinToString("\n").trim()
                    if (nextBody.isEmpty() && current.pin.isBlank()) {
                        draft.remove(action.topic)
                        removedTitles += action.topic
                    } else {
                        draft[action.topic] = current.copy(body = nextBody)
                    }
                    applied++
                    changes += "清理「${action.key}」"
                }

                Op.UPSERT, Op.TEMPORAL_UPDATE, Op.CONFLICT_RESOLVE -> {
                    val current = draft[action.topic] ?: Card(action.topic, "", "")
                    val lines = if (current.body.isEmpty()) mutableListOf() else current.body.lines().toMutableList()
                    val canonicalLine = "- ${action.key}：${action.value}"
                    val matchedIndices = lines.indices.filter { matchesKeyLine(lines[it], action.key) }
                    val nextPin = action.pin?.takeIf { it.isNotBlank() } ?: current.pin
                    if (matchedIndices.size == 1 && lines[matchedIndices.first()] == canonicalLine && nextPin == current.pin) {
                        skipped++
                        continue
                    }
                    if (matchedIndices.isEmpty()) {
                        lines.add(canonicalLine)
                    } else {
                        val first = matchedIndices.first()
                        lines[first] = canonicalLine
                        for (idx in matchedIndices.drop(1).asReversed()) {
                            lines.removeAt(idx)
                        }
                    }
                    val nextBody = lines.joinToString("\n")
                    if (nextBody.length > MAX_BODY_LEN || !isSafeText(nextBody, safe)) {
                        skipped++
                        continue
                    }
                    draft[action.topic] = Card(action.topic, nextBody, nextPin)
                    removedTitles.remove(action.topic)
                    applied++
                    changes += when (action.op) {
                        Op.UPSERT -> if (matchedIndices.isEmpty()) "新增「${action.key}」" else "更新「${action.key}」"
                        Op.TEMPORAL_UPDATE -> "演化「${action.key}」"
                        Op.CONFLICT_RESOLVE -> "修正「${action.key}」"
                        Op.REMOVE -> "清理「${action.key}」"
                    }
                }
            }
        }

        return ApplyResult(
            cards = draft.values.sortedBy { it.title },
            appliedCount = applied,
            changes = changes,
            skippedCount = skipped,
            removedTitles = removedTitles,
        )
    }

    private fun matchesKeyLine(line: String, key: String): Boolean {
        val trimmed = line.trimStart()
        return trimmed.startsWith("- $key：") || trimmed.startsWith("- $key:")
    }

    private fun validField(value: String, maxLen: Int, safe: (String) -> Boolean): Boolean =
        value.isNotBlank() &&
            value.length <= maxLen &&
            value.none(Char::isISOControl) &&
            safe(value) &&
            !SoulPersonaPolicy.reserved(value)

    private fun stripFence(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        val unfenced = codeFence.matchEntire(trimmed)?.groupValues?.get(1)?.trim() ?: trimmed
        if (unfenced.startsWith("{") && unfenced.endsWith("}")) return unfenced
        val firstBrace = unfenced.indexOf('{')
        val lastBrace = unfenced.lastIndexOf('}')
        if (firstBrace >= 0 && lastBrace > firstBrace) {
            return unfenced.substring(firstBrace, lastBrace + 1)
        }
        return null
    }

    private fun JsonObject.stringField(name: String): String? =
        (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
}
