package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.BuddyRhythm
import org.json.JSONObject

/** Only enabled local clocks contribute a deadline to the existing alarm. */
internal class BuddyTimers private constructor(context: Context) {
    private val prefs = context.getSharedPreferences("buddy-clocks", Context.MODE_PRIVATE)
    private fun row(owner: String) = JSONObject(prefs.getString("owner/$owner", "{}")!!)
    private fun save(owner: String, value: JSONObject) = check(prefs.edit().putString("owner/$owner", value.toString()).commit())
    private fun global() = prefs.getBoolean("global", false)
    private fun rhythm(r: JSONObject) = BuddyRhythm(r.optInt("interval", 120), r.optInt("cooldown", 720), r.optInt("near", 5),
        r.optInt("far", 25), r.optInt("bonus", 2), r.optInt("cap", 20))
    private class Attempt(val id: Long, var cancel: (() -> Unit)? = null)
    private val attempts = mutableMapOf<String, Attempt>()
    private var sequence = 0L

    private fun cancel(owner: String) { attempts.remove(owner)?.cancel?.invoke() }
    @Synchronized fun cancelAll() { attempts.keys.toList().forEach(::cancel) }
    @Synchronized fun state(owner: String): JSONObject = row(owner).put("global", global())
    @Synchronized fun configure(owner: String, input: JSONObject, now: Long) {
        val r = row(owner)
        for (key in listOf("interval", "cooldown", "near", "far", "bonus", "cap")) if (input.has(key)) r.put(key, input.getInt(key))
        for (key in listOf("enabled", "dream")) if (input.has(key)) r.put(key, input.getBoolean(key))
        require(owner.isNotBlank() || !r.optBoolean("enabled"))
        val rhythm = rhythm(r)
        if (input.has("enabled") || input.has("interval")) r.put("nextBeat", now + rhythm.intervalMinutes * 60000L)
        if (input.has("dream")) r.put("nextDream", now + 60000L)
        val editor = prefs.edit().putString("owner/$owner", r.toString())
        if (input.has("global")) editor.putBoolean("global", input.getBoolean("global"))
        check(editor.commit())
        if (!global()) cancelAll() else if (!r.optBoolean("enabled")) cancel(owner)
    }
    @Synchronized fun enableDefaultDream(owner: String, now: Long) {
        val r = row(owner)
        if (!r.has("dream")) {
            r.put("dream", true)
            r.put("nextDream", now + 3600000L)
            save(owner, r)
        }
    }
    @Synchronized fun forget(owner: String) { cancel(owner); check(prefs.edit().remove("owner/$owner").commit()) }
    @Synchronized fun current(owner: String, version: Long) = attempts[owner]?.id == version
    @Synchronized fun attach(owner: String, version: Long, cancel: () -> Unit): Boolean {
        val attempt = attempts[owner]?.takeIf { it.id == version } ?: return false
        attempt.cancel = cancel
        return true
    }
    @Synchronized fun finish(owner: String, version: Long, sent: Boolean = false) {
        if (!current(owner, version)) return
        attempts.remove(owner)
        if (sent) save(owner, row(owner).put("lastHit", System.currentTimeMillis()).put("misses", 0))
    }
    data class Deadline(val owner: String, val dream: Boolean, val at: Long)
    @Synchronized fun deadlines(): List<Deadline> = buildList {
        for (key in prefs.all.keys.filter { it.startsWith("owner/") }) {
            val owner = key.removePrefix("owner/"); val r = row(owner)
            if (r.optBoolean("dream")) add(Deadline(owner, true, r.optLong("nextDream")))
            if (global() && r.optBoolean("enabled")) add(Deadline(owner, false, r.optLong("nextBeat")))
        }
    }
    @Synchronized fun claim(clock: Deadline, now: Long): Boolean {
        val r = row(clock.owner)
        val key = if (clock.dream) "nextDream" else "nextBeat"
        if (clock.at > now || clock.at != r.optLong(key)) return false
        if (clock.dream && !r.optBoolean("dream") || !clock.dream && !(global() && r.optBoolean("enabled"))) return false
        r.put(key, now + if (clock.dream) 3600000L else rhythm(r).intervalMinutes * 60000L)
        save(clock.owner, r); return true
    }
    @Synchronized fun roll(owner: String, quiet: Boolean, now: Long, lastChat: Long, roll: () -> Int): Pair<String, Long> {
        val r = row(owner)
        if (attempts.containsKey(owner)) return "pending" to 0L
        val decision = rhythm(r).decide(global(), r.optBoolean("enabled"), quiet, now, lastChat, r.optLong("lastHit"), r.optInt("misses"), roll)
        if (decision == "hit") {
            val attempt = Attempt(++sequence)
            attempts[owner] = attempt
            return decision to attempt.id
        }
        if (decision == "miss") save(owner, r.put("misses", r.optInt("misses").coerceIn(0, 9999) + 1))
        return decision to 0L
    }
    companion object {
        @Volatile private var instance: BuddyTimers? = null
        fun get(context: Context): BuddyTimers = instance ?: synchronized(this) {
            instance ?: BuddyTimers(context.applicationContext).also { instance = it }
        }
    }
}
