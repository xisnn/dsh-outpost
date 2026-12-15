package com.dshpocket.agent.core

import kotlinx.serialization.json.*

/** A package owns its resource names. Only a verified disappearance may promote one. */
class SplashSkipMemory(private val read: () -> String?, private val write: (String) -> Unit) {
    private var entries = runCatching {
        val json = read()?.takeIf { it.length <= 160_000 } ?: "{}"
        Json.parseToJsonElement(json).jsonObject.entries.take(128).associate { (pkg, ids) ->
            pkg to ids.jsonArray.map { it.jsonPrimitive.content }.filter { validId(pkg, it) }.distinct().take(3)
        }.filterValues { it.isNotEmpty() }
    }.getOrDefault(emptyMap())

    @Volatile var generation = 0L
        private set

    @Synchronized fun snapshot() = entries.toMap()
    @Synchronized fun ids(pkg: String) = entries[pkg].orEmpty()

    @Synchronized fun confirm(pkg: String, id: String, foreground: String, disappeared: Boolean, expectedGeneration: Long): Boolean {
        if (expectedGeneration != generation || foreground != pkg || !disappeared || !validId(pkg, id)) return false
        val next = (listOf(id) + ids(pkg)).distinct().take(3)
        if (next == entries[pkg]) return false
        save((listOf(pkg to next) + (entries - pkg).toList()).take(128).toMap())
        return true
    }

    @Synchronized fun clear() {
        save(emptyMap())
        generation++
    }

    private fun save(next: Map<String, List<String>>) {
        write(JsonObject(next.mapValues { (_, ids) -> JsonArray(ids.map(::JsonPrimitive)) }).toString())
        entries = next
    }

    companion object {
        private val name = Regex("[A-Za-z_][A-Za-z0-9_]*")
        fun validId(pkg: String, id: String): Boolean = QuickPassRule.validPackage(pkg) && !QuickPassSafety.blockedPackage(pkg) &&
            id.length <= 240 && id.startsWith("$pkg:id/") && name.matches(id.substringAfter(":id/")) &&
            !QuickPassSafety.riskyText(id.substringAfter(":id/"))
    }
}
