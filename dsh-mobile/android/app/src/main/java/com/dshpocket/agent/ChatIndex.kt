package com.dshpocket.agent

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.dshpocket.agent.core.ChatSearchText
import com.dshpocket.agent.core.ModelUsageTotals
import com.dshpocket.agent.core.ModelAttempt
import org.json.JSONObject

internal data class SearchExclusion(val ciphertext: String, val values: () -> List<String>)

internal data class SearchMessage(val session: String, val anchor: String, val body: String?, val owner: String,
                                 val role: String, val at: Long, val text: String)

internal class ChatIndex(context: Context) : SQLiteOpenHelper(context, "chat-index.db", null, 5) {
    override fun onConfigure(db: SQLiteDatabase) { db.rawQuery("PRAGMA secure_delete=ON", null).use { it.moveToFirst() } }

    override fun onCreate(db: SQLiteDatabase) {
        createTimeline(db)
        createUsage(db)
        addAttemptColumns(db)
        db.execSQL("CREATE TABLE revision(value TEXT NOT NULL)")
        db.execSQL("CREATE TABLE message(session TEXT NOT NULL, anchor TEXT NOT NULL, digest TEXT, UNIQUE(session,anchor))")
        db.execSQL("CREATE VIRTUAL TABLE words USING fts4(tokens, tokenize=simple)")
    }
    private fun createTimeline(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE safe_turn(docid INTEGER PRIMARY KEY, owner TEXT NOT NULL, session TEXT NOT NULL, role TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)")
        db.execSQL("CREATE INDEX safe_owner_time ON safe_turn(owner,at)")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {
        if (old < 3) { createTimeline(db); db.execSQL("DELETE FROM revision") }
        if (old < 4) createUsage(db)
        if (old < 5) addAttemptColumns(db)
        if (old < 2) {
            db.execSQL("ALTER TABLE message ADD COLUMN digest TEXT DEFAULT ''")
            db.execSQL("DELETE FROM revision")
        }
    }

    private data class Entry(val id: Long, val digest: String?)

    private fun createUsage(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE cache_usage(session TEXT PRIMARY KEY, measured INTEGER NOT NULL DEFAULT 0, reads INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0, read_reports INTEGER NOT NULL DEFAULT 0, write_reports INTEGER NOT NULL DEFAULT 0)")
        db.execSQL("CREATE INDEX safe_session_time ON safe_turn(owner,session,at)")
    }

    private fun addAttemptColumns(db: SQLiteDatabase) {
        val columns = listOf("attempts", "usage_reports", "invalid_reports", "valid_measured", "valid_reads", "valid_reports", "new_created", "new_writes")
        for (column in columns) db.execSQL("ALTER TABLE cache_usage ADD COLUMN $column INTEGER NOT NULL DEFAULT 0")
    }

    fun addAttempt(session: String, attempt: ModelAttempt) {
        val delta = ModelUsageTotals() + attempt
        val tokens = delta.tokens
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.execSQL("INSERT OR IGNORE INTO cache_usage(session) VALUES (?)", arrayOf(session))
            db.execSQL("UPDATE cache_usage SET attempts=attempts+1, usage_reports=usage_reports+?, invalid_reports=invalid_reports+?, valid_measured=valid_measured+?, valid_reads=valid_reads+?, valid_reports=valid_reports+?, new_created=new_created+?, new_writes=new_writes+? WHERE session=?",
                arrayOf(delta.usageReports, delta.invalidReports, tokens.measuredInputTokens, tokens.cachedInputTokens ?: 0,
                    delta.cacheReadReports, tokens.cacheCreationInputTokens ?: 0, if (tokens.cacheCreationInputTokens != null) 1 else 0, session))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun usage(session: String): JSONObject? = readableDatabase.rawQuery(
        "SELECT measured,reads,created,read_reports,write_reports,attempts,usage_reports,invalid_reports,valid_measured,valid_reads,valid_reports,new_created,new_writes FROM cache_usage WHERE session=?", arrayOf(session)
    ).use { row ->
        if (!row.moveToFirst()) return@use null
        val attempts = row.getLong(5)
        val legacy = attempts == 0L
        val reports = row.getLong(if (legacy) 3 else 10)
        val invalid = row.getLong(7)
        JSONObject().apply {
            put("legacy", legacy)
            put("measuredInputTokens", row.getLong(if (legacy) 0 else 8))
            if (reports > 0) put("cachedInputTokens", row.getLong(if (legacy) 1 else 9))
            if (row.getLong(if (legacy) 4 else 12) > 0) put("cacheCreationInputTokens", row.getLong(if (legacy) 2 else 11))
            if (!legacy) {
                put("attempts", attempts)
                put("usageReports", row.getLong(6))
                put("missingReports", attempts - row.getLong(6))
                put("cacheReadReports", reports)
                put("cacheMissingReports", attempts - reports - invalid)
                put("invalidReports", invalid)
            }
        }
    }

    fun clearUsage(session: String) { writableDatabase.delete("cache_usage", "session=?", arrayOf(session)) }

    fun withheldAnchors(): Set<Pair<String, String>> = readableDatabase.rawQuery(
        "SELECT session,anchor FROM message WHERE digest IS NULL", null).use { cursor ->
        buildSet { while (cursor.moveToNext()) add(cursor.getString(0) to cursor.getString(1)) }
    }

    fun current(revision: String) = readableDatabase.rawQuery("SELECT value FROM revision", null).use { it.moveToFirst() && it.getString(0) == revision }

    fun reconcile(revision: String, messages: () -> Sequence<SearchMessage>) {
        val db = writableDatabase
        if (current(revision)) return
        db.beginTransaction()
        try {
            val previous = mutableMapOf<Pair<String, String>, Entry>()
            db.rawQuery("SELECT session,anchor,rowid,digest FROM message", null).use { c ->
                while (c.moveToNext()) previous[c.getString(0) to c.getString(1)] = Entry(c.getLong(2), c.getString(3))
            }
            val sha = java.security.MessageDigest.getInstance("SHA-256")
            db.compileStatement("INSERT INTO message(session,anchor,digest) VALUES (?,?,?)").use { row ->
                db.compileStatement("INSERT INTO words(docid,tokens) VALUES (?,?)").use { words ->
                    for (item in messages()) {
                        val old = previous.remove(item.session to item.anchor)
                        // A withheld reply stays private even when its credential prompt is later deleted.
                        if (old != null && old.digest == null) continue
                        val body = item.body
                        val digest = body?.let { android.util.Base64.encodeToString(sha.digest(it.toByteArray()), android.util.Base64.NO_WRAP) }
                        if (old != null && old.digest == digest) {
                            if (body != null) safeRow(db, old.id, item)
                            continue
                        }
                        val id = if (old == null) {
                            row.bindString(1, item.session)
                            row.bindString(2, item.anchor)
                            if (digest == null) row.bindNull(3) else row.bindString(3, digest)
                            row.executeInsert()
                        } else {
                            db.execSQL("DELETE FROM words WHERE docid=?", arrayOf(old.id))
                            db.delete("safe_turn", "docid=?", arrayOf(old.id.toString()))
                            db.execSQL("UPDATE message SET digest=? WHERE rowid=?", arrayOf(digest, old.id))
                            old.id
                        }
                        if (body != null) safeRow(db, id, item) else db.delete("safe_turn", "docid=?", arrayOf(id.toString()))
                        if (body != null) {
                            words.bindLong(1, id)
                            words.bindString(2, ChatSearchText.tokens(body))
                            words.executeInsert()
                        }
                    }
                }
            }
            for ((id, _) in previous.values) {
                db.execSQL("DELETE FROM words WHERE docid=?", arrayOf(id))
                db.delete("safe_turn", "docid=?", arrayOf(id.toString()))
                db.execSQL("DELETE FROM message WHERE rowid=?", arrayOf(id))
            }
            db.execSQL("DELETE FROM revision")
            db.execSQL("INSERT INTO revision VALUES (?)", arrayOf(revision))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    private fun safeRow(db: SQLiteDatabase, id: Long, item: SearchMessage) {
        db.execSQL("INSERT OR IGNORE INTO safe_turn VALUES(?,?,?,?,?,?)", arrayOf(id, item.owner, item.session, item.role, item.at, item.text))
    }

    fun recent(owner: String, since: Long, limit: Int, expectedRevision: String, session: String? = null, alreadySeen: Set<String>? = null): List<AgentThreadMessage> {
        val db = readableDatabase
        if (!current(expectedRevision)) return emptyList()
        val where = if (session == null) "" else " AND s.session=?"
        val ascending = alreadySeen != null
        val order = if (ascending) "s.at,s.docid" else "s.at DESC,s.docid DESC"
        val args = listOfNotNull(owner, since.toString(), session, (limit + (alreadySeen?.size ?: 0)).toString()).toTypedArray()
        return db.rawQuery("SELECT s.role,s.body,s.at,m.anchor FROM safe_turn s JOIN message m ON m.rowid=s.docid " +
            "WHERE s.owner=? AND s.at>=? AND m.digest IS NOT NULL$where ORDER BY $order LIMIT ?", args).use { c ->
            val turns = buildList { while (size < limit && c.moveToNext()) {
                if (c.getLong(2) != since || alreadySeen?.contains(c.getString(3)) != true) add(AgentThreadMessage(c.getString(0), c.getString(1), c.getLong(2), anchor = c.getString(3)))
            } }
            if (ascending) turns else turns.asReversed()
        }
    }

    fun search(query: String, owner: String): List<Pair<String, String>> {
        if (query.isBlank() || query.length > 160) return emptyList()
        val phrase = "\"" + ChatSearchText.tokens(query.trim()) + "\""
        return readableDatabase.rawQuery("SELECT message.session,anchor FROM words JOIN message ON message.rowid=words.docid " +
            "JOIN safe_turn s ON s.docid=words.docid WHERE words MATCH ? AND s.owner=? ORDER BY message.rowid DESC LIMIT 80", arrayOf(phrase, owner)).use { cursor ->
            buildList { while (cursor.moveToNext()) add(cursor.getString(0) to cursor.getString(1)) }
        }
    }
}
