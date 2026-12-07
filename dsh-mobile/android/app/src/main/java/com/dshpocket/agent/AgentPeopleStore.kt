package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.PeopleContextPolicy
import com.dshpocket.agent.core.PeopleContextSnapshot
import com.dshpocket.agent.core.PeopleContextStore
import com.dshpocket.agent.core.PersonContextRecord
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Android persistence wrapper for [PeopleContextStore].
 * Shared across the floating reply overlay, Settings/Memory UI bridge, and R25.1 encrypted backups.
 */
class AgentPeopleStore private constructor(context: Context) {
    companion object {
        @Volatile private var shared: AgentPeopleStore? = null

        operator fun invoke(context: Context): AgentPeopleStore = shared ?: synchronized(this) {
            shared ?: AgentPeopleStore(context.applicationContext).also { shared = it }
        }

        const val FILE_NAME = "people-context.json"
    }

    private val store = PeopleContextStore(File(context.applicationContext.filesDir, FILE_NAME).toPath())

    @Synchronized fun snapshot(): PeopleContextSnapshot = store.snapshot()
    @Synchronized fun list(): List<PersonContextRecord> = store.list()
    @Synchronized fun findById(id: String?): PersonContextRecord? = store.findById(id)
    @Synchronized fun findByName(name: String?): PersonContextRecord? = store.findByName(name)
    @Synchronized fun autoRecordFacts(): Boolean = store.autoRecordFacts()

    @Synchronized fun setAutoRecordFacts(enabled: Boolean): JSONObject =
        snapshotToJson(store.setAutoRecordFacts(enabled))

    @Synchronized fun upsert(
        id: String?,
        displayName: String,
        relationship: String,
        toneNote: String,
        aliases: List<String> = emptyList(),
    ): JSONObject {
        store.upsert(
            id = id,
            displayName = displayName,
            relationship = relationship,
            toneNote = toneNote,
            aliases = aliases,
        )
        return snapshotToJson(store.snapshot())
    }

    @Synchronized fun quickTagRelationship(displayName: String, relationship: String): PersonContextRecord =
        store.quickTagRelationship(displayName, relationship)

    @Synchronized fun recordFact(personId: String?, contactName: String?, fact: String?): Boolean =
        store.recordFact(personId = personId, contactName = contactName, rawFact = fact)

    @Synchronized fun deleteFact(personId: String, index: Int): JSONObject {
        store.deleteFact(personId, index)
        return snapshotToJson(store.snapshot())
    }

    @Synchronized fun clearFacts(personId: String): JSONObject {
        store.clearFacts(personId)
        return snapshotToJson(store.snapshot())
    }

    @Synchronized fun deletePerson(personId: String): JSONObject {
        store.deletePerson(personId)
        return snapshotToJson(store.snapshot())
    }

    @Synchronized fun snapshotJson(): JSONObject = snapshotToJson(store.snapshot())

    @Synchronized fun exportJson(): String = store.exportJson()

    @Synchronized fun validateBackupJson(raw: String) {
        PeopleContextStore.decodeSnapshot(raw, strict = true)
    }

    @Synchronized fun restoreBackupJson(raw: String) {
        store.restoreJson(raw)
    }

    private fun snapshotToJson(snapshot: PeopleContextSnapshot): JSONObject {
        val people = JSONArray()
        for (person in snapshot.people) {
            people.put(
                JSONObject()
                    .put("id", person.id)
                    .put("displayName", person.displayName)
                    .put("aliases", JSONArray(person.aliases))
                    .put("relationship", person.relationship)
                    .put("toneNote", person.toneNote)
                    .put("recentFacts", JSONArray(person.recentFacts))
                    .put("updatedAt", person.updatedAt),
            )
        }
        return JSONObject()
            .put("autoRecordFacts", snapshot.autoRecordFacts)
            .put("presets", JSONArray(PeopleContextPolicy.PRESET_RELATIONSHIPS))
            .put("maxRecentFacts", PeopleContextPolicy.MAX_RECENT_FACTS)
            .put("people", people)
    }
}
