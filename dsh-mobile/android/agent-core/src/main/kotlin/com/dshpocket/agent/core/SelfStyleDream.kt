package com.dshpocket.agent.core

import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

object SelfStyleDream {
    const val MAX_MODEL_OBSERVATIONS = 40
    const val MAX_DEDUPLICATED_HINTS = 8
    data class ContactStyle(val contactName: String, val styleSummary: String)
    data class Refinement(val selfStyleProfile: String, val contactStyles: List<ContactStyle>)
    private val json = Json { ignoreUnknownKeys = true }
    private val codeFence = Regex("""```(?:json)?\s*([\s\S]*?)```""", RegexOption.IGNORE_CASE)
    private val separator = Regex("""[。；;\r\n]+""")
    private fun quote(value: String): String = Json.encodeToString(String.serializer(), value)
    private fun contactFor(snapshot: PeopleContextSnapshot, name: String): PersonContextRecord? {
        val key = PeopleContextPolicy.matchKey(name)
        return snapshot.people.firstOrNull { person ->
            PeopleContextPolicy.matchKey(person.displayName) == key ||
                person.aliases.any { PeopleContextPolicy.matchKey(it) == key }
        }
    }
    fun buildRequest(snapshot: PeopleContextSnapshot): ModelRequest? {
        val observations = snapshot.pendingStyleObservations.mapNotNull(PeopleContextPolicy::sanitizeStyleObservation).takeLast(MAX_MODEL_OBSERVATIONS)
        if (observations.isEmpty()) return null
        val existingContacts = observations.mapNotNull { it.contactName }.distinctBy(PeopleContextPolicy::matchKey)
            .mapNotNull { contact -> contactFor(snapshot, contact)?.let { "${it.displayName}：${it.styleSummary}" } }.joinToString("\n")
        val observationsJson = observations.joinToString(",\n") { observation ->
            val contact = observation.contactName?.let(::quote) ?: "null"
            val quotes = observation.samplePhrases.joinToString(",", "[", "]", transform = ::quote)
            "{\"contactName\":$contact,\"relationship\":${quote(observation.relationship)},\"styleHint\":${quote(observation.styleHint)},\"samplePhrases\":$quotes}"
        }
        val userPrompt = "现有我的通用回话画像：\n${PeopleContextPolicy.sanitizeSelfStyle(snapshot.selfStyleProfile).orEmpty()}\n\n" +
            "已建档联系人的风格（未列出的联系人不得创建）：\n${existingContacts.ifBlank { "无" }}\n\n" +
            "新增观察：\n$observationsJson\n\n请融合去重并浓缩，保留句长、标点、口头禅和分关系语气切换，不保存具体聊天内容。只输出 JSON：" +
            "{\"selfStyleProfile\":\"不超过400字\",\"contactStyles\":[{\"contactName\":\"仅限已建档联系人\",\"styleSummary\":\"不超过240字\"}]}"
        return ModelRequest(
            messages = listOf(
                AgentMessage.System("你在后台静默整理用户的回话风格。只依据提供的观察，不能编造事实或保存敏感信息。密码、验证码、银行卡、金额、手机号、身份证、密钥等一律拒绝。不得把临时关系建成联系人，不得返回工程摘要。"),
                AgentMessage.User(userPrompt),
            ),
            tools = emptyList(),
            sessionId = null,
        )
    }
    fun parseRefinement(raw: String?, snapshot: PeopleContextSnapshot): Refinement? {
        if (raw.isNullOrBlank()) return null
        val unwrapped = codeFence.find(raw)?.groupValues?.getOrNull(1)?.trim() ?: raw.trim()
        val start = unwrapped.indexOf('{')
        val end = unwrapped.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        val root = runCatching { json.parseToJsonElement(unwrapped.substring(start, end + 1)).jsonObject }.getOrNull() ?: return null
        val selfStyle = PeopleContextPolicy.sanitizeSelfStyle(root["selfStyleProfile"]?.jsonPrimitive?.contentOrNull) ?: return null
        if (selfStyle.isBlank()) return null
        val contacts = mutableMapOf<String, ContactStyle>()
        val styles = root["contactStyles"] as? JsonArray
        for (item in styles.orEmpty()) {
            val obj = item as? JsonObject ?: continue
            val name = obj["contactName"]?.jsonPrimitive?.contentOrNull ?: continue
            val summary = PeopleContextPolicy.sanitizePersonStyle(obj["styleSummary"]?.jsonPrimitive?.contentOrNull) ?: continue
            if (summary.isBlank()) continue
            val person = contactFor(snapshot, name) ?: continue
            contacts[person.id] = ContactStyle(person.displayName, summary)
        }
        return Refinement(selfStyle, contacts.values.toList())
    }
    fun consolidate(snapshot: PeopleContextSnapshot, refine: ((ModelRequest) -> String?)? = null): PeopleContextSnapshot {
        if (snapshot.pendingStyleObservations.isEmpty()) return snapshot
        val safeObservations = snapshot.pendingStyleObservations.mapNotNull(PeopleContextPolicy::sanitizeStyleObservation)
        if (safeObservations.isEmpty()) return snapshot.copy(pendingStyleObservations = emptyList())
        val safeSnapshot = snapshot.copy(pendingStyleObservations = safeObservations)
        val refined = refine?.let { provider ->
            buildRequest(safeSnapshot)?.let { request -> runCatching { parseRefinement(provider(request), safeSnapshot) }.getOrNull() }
        }
        return if (refined != null) applyRefinement(safeSnapshot, refined) else offlineMerge(safeSnapshot)
    }
    fun offlineMerge(snapshot: PeopleContextSnapshot): PeopleContextSnapshot {
        val selfObservations = mutableListOf<StyleObservation>()
        val byContact = linkedMapOf<String, MutableList<StyleObservation>>()
        for (observation in snapshot.pendingStyleObservations.mapNotNull(PeopleContextPolicy::sanitizeStyleObservation)) {
            selfObservations += observation
            val contact = observation.contactName ?: continue
            val person = contactFor(snapshot, contact) ?: continue
            byContact.getOrPut(person.id) { mutableListOf() } += observation.copy(contactName = person.displayName)
        }
        val selfStyle = mergeProfile(snapshot.selfStyleProfile, selfObservations, PeopleContextPolicy.MAX_SELF_STYLE_LEN)
        val people = snapshot.people.map { person ->
            val observations = byContact[person.id] ?: return@map person
            person.copy(styleSummary = mergeProfile(person.styleSummary, observations, PeopleContextPolicy.MAX_PERSON_STYLE_LEN))
        }
        return snapshot.copy(selfStyleProfile = selfStyle, people = people, pendingStyleObservations = emptyList())
    }
    private fun mergeProfile(existing: String, observations: List<StyleObservation>, maxLength: Int): String {
        val hints = linkedSetOf<String>()
        PeopleContextPolicy.sanitizeSelfStyle(existing)?.let { profile -> separator.split(profile).map(String::trim).filter(String::isNotBlank).forEach(hints::add) }
        observations.forEach { hints += it.styleHint }
        val selected = mutableListOf<String>()
        var used = 0
        for (hint in hints.toList().asReversed()) {
            val extra = hint.length + if (selected.isEmpty()) 0 else 1
            if (selected.isNotEmpty() && used + extra > maxLength) continue
            selected += hint.take(maxLength - used)
            used += extra
            if (selected.size >= MAX_DEDUPLICATED_HINTS || used >= maxLength) break
        }
        return selected.asReversed().joinToString("；").take(maxLength).trimEnd('；')
    }
    private fun applyRefinement(snapshot: PeopleContextSnapshot, refinement: Refinement): PeopleContextSnapshot {
        val byContact = refinement.contactStyles.associateBy { PeopleContextPolicy.matchKey(it.contactName) }
        val people = snapshot.people.map { person ->
            val style = byContact[PeopleContextPolicy.matchKey(person.displayName)] ?: return@map person
            person.copy(styleSummary = style.styleSummary)
        }
        return snapshot.copy(selfStyleProfile = refinement.selfStyleProfile, people = people, pendingStyleObservations = emptyList())
    }
}
