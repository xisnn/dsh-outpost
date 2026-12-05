package com.dshpocket.agent

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.dshpocket.agent.core.ChatSearchText

internal data class SearchExclusion(val ciphertext: String, val values: () -> List<String>)

internal data class SearchMessage(val session: String, val anchor: String, val body: String?)

internal class ChatIndex(context: Context) : SQLiteOpenHelper(context, "chat-index.db", null, 2) {
    override fun onConfigure(db: SQLiteDatabase) { db.rawQuery("PRAGMA secure_delete=ON", null).use { it.moveToFirst() } }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE revision(value TEXT NOT NULL)")
        db.execSQL("CREATE TABLE message(session TEXT NOT NULL, anchor TEXT NOT NULL, digest TEXT, UNIQUE(session,anchor))")
        db.execSQL("CREATE VIRTUAL TABLE words USING fts4(tokens, tokenize=simple)")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {
        if (old < 2) {
            db.execSQL("ALTER TABLE message ADD COLUMN digest TEXT DEFAULT ''")
            db.execSQL("DELETE FROM revision")
        }
    }

    private data class Entry(val id: Long, val digest: String?)

    fun reconcile(revision: String, messages: () -> Sequence<SearchMessage>) {
        val db = writableDatabase
        if (db.rawQuery("SELECT value FROM revision", null).use { it.moveToFirst() && it.getString(0) == revision }) return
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
                        if (old != null && old.digest == digest) continue
                        val id = if (old == null) {
                            row.bindString(1, item.session)
                            row.bindString(2, item.anchor)
                            if (digest == null) row.bindNull(3) else row.bindString(3, digest)
                            row.executeInsert()
                        } else {
                            db.execSQL("DELETE FROM words WHERE docid=?", arrayOf(old.id))
                            db.execSQL("UPDATE message SET digest=? WHERE rowid=?", arrayOf(digest, old.id))
                            old.id
                        }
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
                db.execSQL("DELETE FROM message WHERE rowid=?", arrayOf(id))
            }
            db.execSQL("DELETE FROM revision")
            db.execSQL("INSERT INTO revision VALUES (?)", arrayOf(revision))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun search(query: String): List<Pair<String, String>> {
        if (query.isBlank() || query.length > 160) return emptyList()
        val phrase = "\"" + ChatSearchText.tokens(query.trim()) + "\""
        return readableDatabase.rawQuery("SELECT session,anchor FROM words JOIN message ON message.rowid=words.docid " +
            "WHERE words MATCH ? ORDER BY message.rowid DESC LIMIT 80", arrayOf(phrase)).use { cursor ->
            buildList { while (cursor.moveToNext()) add(cursor.getString(0) to cursor.getString(1)) }
        }
    }
}
