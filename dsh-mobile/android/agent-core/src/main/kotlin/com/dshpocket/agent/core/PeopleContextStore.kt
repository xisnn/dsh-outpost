package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID

data class PersonContextRecord(
    val id: String,
    val displayName: String,
    val aliases: List<String> = emptyList(),
    val relationship: String = "",
    val toneNote: String = "",
    val recentFacts: List<String> = emptyList(),
    val updatedAt: Long = 0L,
)

data class PeopleContextSnapshot(
    val version: Int = PeopleContextStore.SCHEMA_VERSION,
    val autoRecordFacts: Boolean = true,
    val people: List<PersonContextRecord> = emptyList(),
)

/**
 * Pure policy for per-person relationship memory (People Context).
 *
 * Enforces two hard privacy guarantees:
 * 1. Strict per-person isolation: a prompt card only ever carries one person's
 *    context and never mixes records from other contacts.
 * 2. Sensitive content rejection: verification codes, passwords, card/ID numbers,
 *    and payment/transfer amounts are never persisted into [recentFacts].
 */
object PeopleContextPolicy {
    val PRESET_RELATIONSHIPS: List<String> = listOf("家人", "朋友", "同事", "领导", "伴侣", "客户")
    const val MAX_PEOPLE = 120
    const val MAX_RECENT_FACTS = 6
    const val MAX_FACT_LEN = 120
    const val MAX_TONE_LEN = 240
    const val MAX_NAME_LEN = 40
    const val MAX_RELATIONSHIP_LEN = 24
    const val MAX_ALIASES = 6

    private val TRAILING_COUNT_SUFFIX = Regex("""(?:\s*[(（\[]\s*\d+\+?\s*[)）\]])+$""")
    private val LEADING_BULLET = Regex("""^[-•·*\d.)、\s]+""")
    private val SENSITIVE_KEYWORDS = listOf(
        "密码",
        "口令",
        "验证码",
        "校验码",
        "动态码",
        "银行卡",
        "卡号",
        "身份证",
        "支付密码",
        "登录密码",
        "交易密码",
        "私钥",
        "密钥",
        "转账",
        "付款",
        "收款",
        "打款",
        "支付了",
        "发红包",
        "余额",
        ScreenSensitivity.MASK,
    )
    private val SENSITIVE_ASCII_KEYWORDS = Regex(
        """\b(?:password|passwd|pwd|otp|cvv|cvc|pin|token|secret|apikey|api_key|bearer)\b|sk-[A-Za-z0-9]{10,}""",
        RegexOption.IGNORE_CASE,
    )
    private val CURRENCY_AMOUNT = Regex(
        """(?:[¥￥$€£]\s*\d+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?\s*(?:元|块钱|块|rmb|cny|usd))""",
        RegexOption.IGNORE_CASE,
    )
    private val BANK_OR_ID_NUMBER = Regex("""(?<!\d)(?:\d{15,19}|\d{17}[\dXx])(?!\d)""")
    private val PHONE_NUMBER = Regex("""(?<!\d)1[3-9]\d{9}(?!\d)""")
    private val CODE_WITH_DIGITS = Regex("""(?:code|码|pin)\s*[:：是为]?\s*\d{4,8}""", RegexOption.IGNORE_CASE)

    fun normalizeName(raw: String): String {
        val collapsed = raw.trim().replace(Regex("""\s+"""), " ")
        return TRAILING_COUNT_SUFFIX.replace(collapsed, "").trim()
    }

    fun matchKey(raw: String): String = normalizeName(raw).lowercase()

    fun containsSensitiveFact(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty()) return false
        if (SENSITIVE_KEYWORDS.any { clean.contains(it, ignoreCase = true) }) return true
        if (SENSITIVE_ASCII_KEYWORDS.containsMatchIn(clean)) return true
        if (CURRENCY_AMOUNT.containsMatchIn(clean)) return true
        if (BANK_OR_ID_NUMBER.containsMatchIn(clean)) return true
        if (PHONE_NUMBER.containsMatchIn(clean)) return true
        if (CODE_WITH_DIGITS.containsMatchIn(clean)) return true
        return false
    }

    fun sanitizeFact(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val cleaned = LEADING_BULLET.replace(
            raw.replace('\r', ' ').replace('\n', ' ').replace(Regex("""\s+"""), " ").trim(),
            "",
        ).trim()
        if (cleaned.length < 3) return null
        if (containsSensitiveFact(cleaned)) return null
        return cleaned.take(MAX_FACT_LEN)
    }

    fun sanitizeAliases(aliases: List<String>, displayName: String): List<String> {
        val mainKey = matchKey(displayName)
        val seen = LinkedHashSet<String>()
        val result = mutableListOf<String>()
        for (raw in aliases) {
            val clean = normalizeName(raw).take(MAX_NAME_LEN)
            val key = clean.lowercase()
            if (clean.isNotEmpty() && key != mainKey && seen.add(key)) {
                result += clean
                if (result.size >= MAX_ALIASES) break
            }
        }
        return result
    }

    fun mergeRecentFacts(existing: List<String>, incoming: String?): List<String> {
        val cleanExisting = existing.mapNotNull(::sanitizeFact)
        val safeIncoming = sanitizeFact(incoming) ?: return cleanExisting.takeLast(MAX_RECENT_FACTS)
        val incomingKey = factDedupKey(safeIncoming)
        val retained = cleanExisting.filterNot { factDedupKey(it) == incomingKey }
        return (retained + safeIncoming).takeLast(MAX_RECENT_FACTS)
    }

    private fun factDedupKey(fact: String): String =
        fact.lowercase().replace(Regex("""[\s，。！？、,.!?;；:："'“”‘’]+"""), "")

    /**
     * Formats an isolated context card containing ONLY [person]'s own relationship,
     * tone note, and recent facts. Returns empty string when [person] is null.
     */
    fun buildIsolatedPromptCard(person: PersonContextRecord?): String {
        if (person == null) return ""
        val lines = mutableListOf<String>()
        lines += "当前聊天对象：${person.displayName}"
        if (person.relationship.isNotBlank()) {
            lines += "关系：${person.relationship}"
        }
        if (person.toneNote.isNotBlank()) {
            lines += "口吻偏好与注意：${person.toneNote}"
        }
        val safeFacts = person.recentFacts.mapNotNull(::sanitizeFact).takeLast(MAX_RECENT_FACTS)
        if (safeFacts.isNotEmpty()) {
            lines += "近期聊过的前情要点（仅限此人）："
            for (fact in safeFacts) {
                lines += "- $fact"
            }
        }
        return lines.joinToString("\n")
    }
}

/**
 * Pure JVM local store for per-person relationship memory.
 * Crash-safe atomic writes + corrupt-file quarantine via [StorageMigrator].
 */
class PeopleContextStore(private val file: Path) {
    companion object {
        const val SCHEMA_VERSION = 1
        private val json = Json { ignoreUnknownKeys = true }

        fun encodeSnapshot(snapshot: PeopleContextSnapshot): String = buildJsonObject {
            put("version", SCHEMA_VERSION)
            put("autoRecordFacts", snapshot.autoRecordFacts)
            put(
                "people",
                buildJsonArray {
                    for (person in snapshot.people) {
                        add(
                            buildJsonObject {
                                put("id", person.id)
                                put("displayName", person.displayName)
                                put("aliases", buildJsonArray { person.aliases.forEach { add(JsonPrimitive(it)) } })
                                put("relationship", person.relationship)
                                put("toneNote", person.toneNote)
                                put("recentFacts", buildJsonArray { person.recentFacts.forEach { add(JsonPrimitive(it)) } })
                                put("updatedAt", person.updatedAt)
                            },
                        )
                    }
                },
            )
        }.toString()

        fun decodeSnapshot(raw: String, strict: Boolean = false): PeopleContextSnapshot {
            val root = json.parseToJsonElement(raw).jsonObject
            val version = root["version"]?.jsonPrimitive?.intOrNull ?: SCHEMA_VERSION
            if (strict) require(version == SCHEMA_VERSION) { "暂不支持此常聊对象备份版本" }
            val autoRecord = root["autoRecordFacts"]?.jsonPrimitive?.booleanOrNull ?: true
            val peopleArray = root["people"]?.jsonArray ?: JsonArray(emptyList())
            if (strict) require(peopleArray.size <= PeopleContextPolicy.MAX_PEOPLE) { "常聊对象数量超出上限" }
            val seenIds = LinkedHashSet<String>()
            val seenNames = LinkedHashSet<String>()
            val people = mutableListOf<PersonContextRecord>()
            for (element in peopleArray) {
                val obj = element as? JsonObject ?: continue
                val id = obj["id"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                val rawName = obj["displayName"]?.jsonPrimitive?.contentOrNull.orEmpty()
                val displayName = PeopleContextPolicy.normalizeName(rawName)
                if (strict) {
                    require(id.isNotBlank() && seenIds.add(id)) { "常聊对象 ID 无效或重复" }
                    require(displayName.length in 1..PeopleContextPolicy.MAX_NAME_LEN) { "常聊对象名称长度无效" }
                } else {
                    if (id.isBlank() || displayName.isBlank() || !seenIds.add(id)) continue
                }
                val cleanName = displayName.take(PeopleContextPolicy.MAX_NAME_LEN)
                val nameKey = PeopleContextPolicy.matchKey(cleanName)
                if (!seenNames.add(nameKey)) {
                    if (strict) throw IllegalArgumentException("常聊对象名称重复：$cleanName")
                    continue
                }
                val relationship = obj["relationship"]?.jsonPrimitive?.contentOrNull
                    ?.trim()?.take(PeopleContextPolicy.MAX_RELATIONSHIP_LEN).orEmpty()
                val toneNote = obj["toneNote"]?.jsonPrimitive?.contentOrNull
                    ?.trim()?.take(PeopleContextPolicy.MAX_TONE_LEN).orEmpty()
                val aliases = (obj["aliases"] as? JsonArray)
                    ?.mapNotNull { it.jsonPrimitive.contentOrNull }
                    .orEmpty()
                    .let { PeopleContextPolicy.sanitizeAliases(it, cleanName) }
                val facts = (obj["recentFacts"] as? JsonArray)
                    ?.mapNotNull { it.jsonPrimitive.contentOrNull }
                    .orEmpty()
                    .fold(emptyList<String>()) { acc, fact -> PeopleContextPolicy.mergeRecentFacts(acc, fact) }
                val updatedAt = obj["updatedAt"]?.jsonPrimitive?.longOrNull ?: 0L
                people += PersonContextRecord(
                    id = id,
                    displayName = cleanName,
                    aliases = aliases,
                    relationship = relationship,
                    toneNote = toneNote,
                    recentFacts = facts,
                    updatedAt = updatedAt,
                )
                if (people.size >= PeopleContextPolicy.MAX_PEOPLE) break
            }
            return PeopleContextSnapshot(
                version = SCHEMA_VERSION,
                autoRecordFacts = autoRecord,
                people = people.sortedWith(compareByDescending<PersonContextRecord> { it.updatedAt }.thenBy { it.displayName }),
            )
        }
    }

    @Synchronized
    fun snapshot(): PeopleContextSnapshot = readLocked()

    @Synchronized
    fun autoRecordFacts(): Boolean = readLocked().autoRecordFacts

    @Synchronized
    fun setAutoRecordFacts(enabled: Boolean): PeopleContextSnapshot {
        val current = readLocked()
        val updated = current.copy(autoRecordFacts = enabled)
        writeLocked(updated)
        return updated
    }

    @Synchronized
    fun list(): List<PersonContextRecord> = readLocked().people

    @Synchronized
    fun findById(id: String?): PersonContextRecord? {
        val clean = id?.trim().orEmpty()
        if (clean.isEmpty()) return null
        return readLocked().people.firstOrNull { it.id == clean }
    }

    @Synchronized
    fun findByName(name: String?): PersonContextRecord? {
        val key = name?.let(PeopleContextPolicy::matchKey).orEmpty()
        if (key.isEmpty()) return null
        val people = readLocked().people
        people.firstOrNull { PeopleContextPolicy.matchKey(it.displayName) == key }?.let { return it }
        return people.firstOrNull { person ->
            person.aliases.any { PeopleContextPolicy.matchKey(it) == key }
        }
    }

    @Synchronized
    fun isolatedPromptCardFor(personId: String? = null, contactName: String? = null): String {
        val target = findById(personId) ?: findByName(contactName)
        return PeopleContextPolicy.buildIsolatedPromptCard(target)
    }

    @Synchronized
    fun upsert(
        id: String? = null,
        displayName: String,
        relationship: String = "",
        toneNote: String = "",
        aliases: List<String> = emptyList(),
        recentFacts: List<String>? = null,
        now: Long = System.currentTimeMillis(),
    ): PersonContextRecord {
        val cleanName = PeopleContextPolicy.normalizeName(displayName)
        require(cleanName.length in 1..PeopleContextPolicy.MAX_NAME_LEN) {
            "对象名称需为 1-${PeopleContextPolicy.MAX_NAME_LEN} 字"
        }
        val cleanRelationship = relationship.trim().take(PeopleContextPolicy.MAX_RELATIONSHIP_LEN)
        val cleanTone = toneNote.trim().take(PeopleContextPolicy.MAX_TONE_LEN)
        val cleanAliases = PeopleContextPolicy.sanitizeAliases(aliases, cleanName)
        val current = readLocked()
        val editId = id?.trim()?.takeIf { it.isNotEmpty() }
        val existingById = if (editId != null) current.people.firstOrNull { it.id == editId } else null
        if (editId != null && existingById == null) {
            throw IllegalArgumentException("未找到该对象")
        }
        val nameKey = PeopleContextPolicy.matchKey(cleanName)
        val duplicate = current.people.firstOrNull {
            it.id != editId && PeopleContextPolicy.matchKey(it.displayName) == nameKey
        }
        if (duplicate != null) {
            throw IllegalArgumentException("已存在同名对象：$cleanName")
        }
        if (existingById == null && current.people.size >= PeopleContextPolicy.MAX_PEOPLE) {
            throw IllegalArgumentException("常聊对象数量已达上限（${PeopleContextPolicy.MAX_PEOPLE}）")
        }
        val mergedFacts = (recentFacts ?: existingById?.recentFacts.orEmpty())
            .fold(emptyList<String>()) { acc, item -> PeopleContextPolicy.mergeRecentFacts(acc, item) }
        val saved = PersonContextRecord(
            id = existingById?.id ?: "person-${UUID.randomUUID().toString().take(12)}",
            displayName = cleanName,
            aliases = cleanAliases,
            relationship = cleanRelationship,
            toneNote = cleanTone,
            recentFacts = mergedFacts,
            updatedAt = now,
        )
        val nextList = current.people.filterNot { it.id == saved.id } + saved
        writeLocked(current.copy(people = nextList))
        return saved
    }

    /**
     * Quick upsert from the floating reply overlay when tagging a detected contact's
     * relationship without leaving the chat app.
     */
    @Synchronized
    fun quickTagRelationship(
        displayName: String,
        relationship: String,
        now: Long = System.currentTimeMillis(),
    ): PersonContextRecord {
        val cleanName = PeopleContextPolicy.normalizeName(displayName)
        require(cleanName.length in 1..PeopleContextPolicy.MAX_NAME_LEN) { "请先选择有效联系人" }
        val existing = findByName(cleanName)
        return upsert(
            id = existing?.id,
            displayName = existing?.displayName ?: cleanName,
            relationship = relationship,
            toneNote = existing?.toneNote.orEmpty(),
            aliases = existing?.aliases.orEmpty(),
            recentFacts = existing?.recentFacts,
            now = now,
        )
    }

    /**
     * Appends one sanitized non-sensitive fact to ONLY the target person's record.
     * Returns true iff a fact was persisted.
     */
    @Synchronized
    fun recordFact(
        personId: String? = null,
        contactName: String? = null,
        rawFact: String?,
        now: Long = System.currentTimeMillis(),
    ): Boolean {
        val current = readLocked()
        if (!current.autoRecordFacts) return false
        val safeFact = PeopleContextPolicy.sanitizeFact(rawFact) ?: return false
        val existing = (personId?.trim()?.takeIf { it.isNotEmpty() }?.let { id ->
            current.people.firstOrNull { it.id == id }
        }) ?: contactName?.let { name ->
            val key = PeopleContextPolicy.matchKey(name)
            if (key.isEmpty()) null else current.people.firstOrNull { person ->
                PeopleContextPolicy.matchKey(person.displayName) == key ||
                    person.aliases.any { PeopleContextPolicy.matchKey(it) == key }
            }
        }
        val target = if (existing != null) {
            val nextFacts = PeopleContextPolicy.mergeRecentFacts(existing.recentFacts, safeFact)
            existing.copy(recentFacts = nextFacts, updatedAt = now)
        } else {
            val cleanName = contactName?.let(PeopleContextPolicy::normalizeName).orEmpty()
            if (cleanName.isEmpty() || cleanName.length > PeopleContextPolicy.MAX_NAME_LEN) return false
            if (current.people.size >= PeopleContextPolicy.MAX_PEOPLE) return false
            PersonContextRecord(
                id = "person-${UUID.randomUUID().toString().take(12)}",
                displayName = cleanName,
                recentFacts = listOf(safeFact),
                updatedAt = now,
            )
        }
        val nextList = current.people.filterNot { it.id == target.id } + target
        writeLocked(current.copy(people = nextList))
        return true
    }

    @Synchronized
    fun deleteFact(personId: String, factIndex: Int): PersonContextRecord? {
        val current = readLocked()
        val target = current.people.firstOrNull { it.id == personId } ?: return null
        if (factIndex !in target.recentFacts.indices) return target
        val nextFacts = target.recentFacts.filterIndexed { index, _ -> index != factIndex }
        val updated = target.copy(recentFacts = nextFacts, updatedAt = System.currentTimeMillis())
        writeLocked(current.copy(people = current.people.filterNot { it.id == personId } + updated))
        return updated
    }

    @Synchronized
    fun clearFacts(personId: String): PersonContextRecord? {
        val current = readLocked()
        val target = current.people.firstOrNull { it.id == personId } ?: return null
        val updated = target.copy(recentFacts = emptyList(), updatedAt = System.currentTimeMillis())
        writeLocked(current.copy(people = current.people.filterNot { it.id == personId } + updated))
        return updated
    }

    @Synchronized
    fun deletePerson(personId: String): Boolean {
        val current = readLocked()
        val next = current.people.filterNot { it.id == personId }
        if (next.size == current.people.size) return false
        writeLocked(current.copy(people = next))
        return true
    }

    @Synchronized
    fun exportJson(): String = encodeSnapshot(readLocked())

    @Synchronized
    fun restoreJson(raw: String): PeopleContextSnapshot {
        val parsed = decodeSnapshot(raw, strict = true)
        writeLocked(parsed)
        return parsed
    }

    private fun readLocked(): PeopleContextSnapshot {
        if (!Files.isRegularFile(file)) return PeopleContextSnapshot()
        return try {
            val text = String(Files.readAllBytes(file), StandardCharsets.UTF_8)
            decodeSnapshot(text, strict = false)
        } catch (_: Exception) {
            StorageMigrator.quarantineCorruptFile(file)
            PeopleContextSnapshot()
        }
    }

    private fun writeLocked(snapshot: PeopleContextSnapshot) {
        val sorted = snapshot.copy(
            people = snapshot.people.sortedWith(
                compareByDescending<PersonContextRecord> { it.updatedAt }.thenBy { it.displayName },
            ),
        )
        StorageMigrator.atomicWriteBytes(
            target = file,
            bytes = encodeSnapshot(sorted).toByteArray(StandardCharsets.UTF_8),
            tempPrefix = ".people-context-",
        )
    }
}
