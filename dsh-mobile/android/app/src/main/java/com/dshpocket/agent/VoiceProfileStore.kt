package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.VoiceProfile
import org.json.JSONArray
import org.json.JSONObject

internal class VoiceProfileStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("voice-profiles", Context.MODE_PRIVATE)
    private val cipher = AgentSettingsStore(context)
    val policy get() = prefs.getString("policy", "auto") ?: "auto"
    val selected get() = prefs.getString("selected", "system") ?: "system"
    fun realtimeSelected() = policy == "auto" && meta(selected)?.mode == "realtime"
    fun setPolicy(value: String) { require(value in setOf("auto", "system", "offline_pack")); check(prefs.edit().putString("policy", value).commit()) }
    private fun meta(id: String) = prefs.getString("meta.$id", null)?.let(VoiceProfile::parse)
    class Selection(val profile: VoiceProfile, val key: String, val headers: Map<String, String>, val ciphertext: String)
    fun permitsRealtime(s: Selection) = policy == "auto" && selected == s.profile.id && prefs.getBoolean("consent." + s.profile.id, false) &&
        prefs.getString("secret." + s.profile.id, null) == s.ciphertext
    internal fun searchExclusions(): List<SearchExclusion> = prefs.all.mapNotNull { (key, value) ->
        if (!key.startsWith("secret.") || value !is String) return@mapNotNull null
        SearchExclusion(value) {
            val obj = JSONObject(cipher.decrypt(value))
            listOf(obj.optString("key")) + VoiceProfile.headers(obj.optString("headers")).values
        }
    }
    fun active(): Selection? = synchronized(lock) {
        val id = selected
        val profile = meta(id) ?: return null
        if (!prefs.getBoolean("consent.$id", false)) return null
        val ciphertext = prefs.getString("secret.$id", null) ?: return null
        val secret = runCatching { JSONObject(cipher.decrypt(ciphertext)) }.getOrNull() ?: return null
        val key = secret.optString("key"); if (key.isEmpty()) return null
        return Selection(profile, key, VoiceProfile.headers(secret.optString("headers")), ciphertext)
    }
    fun snapshot() = synchronized(lock) {
        val rows = JSONArray()
        prefs.all.keys.filter { it.startsWith("meta.") }.sorted().forEach { k ->
            val id = k.removePrefix("meta."); val profile = meta(id) ?: return@forEach
            rows.put(JSONObject(profile.metadata().toString()).put("hasKey", prefs.getBoolean("keyPresent.$id", false)))
        }
        JSONObject().put("profiles", rows).put("selected", selected).put("policy", policy)
    }
    fun save(raw: String, key: String, headers: String) = synchronized(lock) {
        val p = VoiceProfile.parse(raw); require(key.length <= 4096 && key.all { it.code in 33..126 }); VoiceProfile.headers(headers)
        require(meta(p.id) != null || prefs.all.keys.count { it.startsWith("meta.") } < 16)
        // Retain credentials only when the receiving endpoints match the saved profile.
        val previous = meta(p.id)
        val sameTarget = previous != null && previous.speech == p.speech && previous.transcription == p.transcription && previous.realtime == p.realtime
        val stored = if (sameTarget) prefs.getString("secret." + p.id, null)?.let { JSONObject(cipher.decrypt(it)) } else null
        val secret = JSONObject().put("key", key.ifEmpty { stored?.optString("key").orEmpty() })
            .put("headers", headers.ifEmpty { stored?.optString("headers").orEmpty() })
        val e = prefs.edit().putString("meta." + p.id, p.metadata().toString())
            .putString("secret." + p.id, cipher.encrypt(secret.toString())).putBoolean("keyPresent." + p.id, secret.getString("key").isNotBlank())
            .remove("consent." + p.id)
        if (selected == p.id) e.putString("selected", "system")
        check(e.commit())
    }
    fun select(id: String, confirmed: Boolean) = synchronized(lock) {
        require(id == "system" || meta(id) != null && confirmed)
        check(prefs.edit().putString("selected", id).putBoolean("consent.$id", confirmed).commit())
    }
    fun delete(id: String) = synchronized(lock) {
        val e = prefs.edit(); if (id == selected) e.putString("selected", "system")
        listOf("meta.", "secret.", "consent.", "keyPresent.").forEach { e.remove(it + id) }; check(e.commit())
    }
    companion object { private val lock = Any() }
}
