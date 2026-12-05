package com.dshpocket.agent

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.dshpocket.agent.core.BuddyMemory
import com.dshpocket.agent.core.ChatSearchText
import com.dshpocket.agent.core.SoulPersonaPolicy
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Each owner has a separate SQLite file. The Markdown and its search index commit together. */
internal class BuddyTopics(app: Context, directory: File) : SQLiteOpenHelper(app, File(directory, "topics.db").absolutePath, null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE card(title TEXT NOT NULL UNIQUE,body TEXT NOT NULL,pin TEXT NOT NULL)")
        db.execSQL("CREATE VIRTUAL TABLE card_search USING fts4(words,tokenize=simple)")
        db.execSQL("CREATE TABLE journal(id INTEGER PRIMARY KEY CHECK(id=1),cursor INTEGER,anchors TEXT,snapshot TEXT,summary TEXT)")
        db.execSQL("INSERT INTO journal VALUES(1,0,'[]',NULL,'')")
    }
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) = error("未知的主题卡版本")
    private inline fun <T> transaction(block: (SQLiteDatabase) -> T): T {
        val db = writableDatabase
        db.beginTransaction()
        return try { block(db).also { db.setTransactionSuccessful() } } finally { db.endTransaction() }
    }
    private fun cards(db: SQLiteDatabase): List<JSONObject> = db.rawQuery("SELECT title,body,pin FROM card ORDER BY title", null).use { c ->
        buildList { while (c.moveToNext()) add(JSONObject().put("title", c.getString(0)).put("body", c.getString(1)).put("pin", c.getString(2))) }
    }
    fun state(): JSONObject = readableDatabase.rawQuery("SELECT summary,snapshot IS NOT NULL FROM journal", null).use { c ->
        check(c.moveToFirst()); JSONObject().put("cards", JSONArray(cards(readableDatabase))).put("summary", c.getString(0)).put("canUndo", c.getInt(1) == 1)
    }
    fun index(extraPins: List<String>, safe: (String) -> Boolean): String {
        val pins = extraPins.filter(safe).toMutableList()
        val titles = mutableListOf<String>()
        readableDatabase.rawQuery("SELECT title,pin FROM card ORDER BY title", null).use { c -> while (c.moveToNext()) {
            c.getString(0).takeIf(safe)?.let(titles::add); c.getString(1).takeIf(safe)?.let(pins::add)
        } }
        return BuddyMemory.index(pins, titles)
    }
    fun recall(query: String, safe: (String) -> Boolean): String {
        val db = readableDatabase
        val scores = mutableMapOf<Long, Int>()
        if (!safe(query)) return ""
        for (term in BuddyMemory.terms(query)) {
            db.rawQuery("SELECT docid FROM card_search WHERE words MATCH ? LIMIT 64", arrayOf("\"" + ChatSearchText.tokens(term) + "\"")).use { c ->
                while (c.moveToNext()) { val id = c.getLong(0); scores[id] = 1 + (scores[id] ?: 0) }
            }
        }
        val texts = scores.entries.sortedWith(compareByDescending<Map.Entry<Long, Int>> { it.value }.thenBy { it.key }).take(3).mapNotNull { hit ->
            db.rawQuery("SELECT title,body FROM card WHERE rowid=?", arrayOf(hit.key.toString())).use { c ->
                if (c.moveToFirst() && safe(c.getString(0)) && safe(c.getString(1))) "## " + c.getString(0) + "\n" + c.getString(1).take(800) else null
            }
        }
        return texts.joinToString("\n").take(BuddyMemory.RECALL_LIMIT)
    }
    private fun write(db: SQLiteDatabase, title: String, body: String, pin: String) {
        require(title.isNotBlank() && title.length <= 48 && title.none(Char::isISOControl) && body.length <= 12000 && pin.length <= 80)
        require(!SoulPersonaPolicy.reserved(title) && !SoulPersonaPolicy.reserved(body))
        db.execSQL("INSERT OR IGNORE INTO card VALUES(?,?,?)", arrayOf(title, body, pin))
        db.execSQL("UPDATE card SET body=?,pin=? WHERE title=?", arrayOf(body, pin, title))
        val id = db.rawQuery("SELECT rowid FROM card WHERE title=?", arrayOf(title)).use { it.moveToFirst(); it.getLong(0) }
        db.execSQL("DELETE FROM card_search WHERE docid=?", arrayOf(id))
        db.execSQL("INSERT INTO card_search(docid,words) VALUES(?,?)", arrayOf(id, ChatSearchText.tokens("$title\n$body")))
    }
    fun edit(title: String, body: String, pin: String) = transaction { db ->
        write(db, title.trim(), body, pin)
        db.execSQL("UPDATE journal SET snapshot=NULL,summary='已手动保存主题卡'")
    }
    fun dream(turns: (Long, Set<String>) -> List<AgentThreadMessage>): JSONObject = transaction { db ->
        val before = cards(db)
        val previous = db.rawQuery("SELECT cursor,anchors FROM journal", null).use { c -> c.moveToFirst(); c.getLong(0) to JSONArray(c.getString(1)) }
        val seen = (0 until previous.second.length()).map(previous.second::getString).toSet()
        val recent = turns(previous.first, seen)
        if (recent.isEmpty()) return@transaction state().put("notice", "没有新的可整理对话")
        val changes = mutableListOf<String>()
        val draft = before.associateBy { it.getString("title") }.mapValues { JSONObject(it.value.toString()) }.toMutableMap()
        var duplicates = 0
        for (turn in recent.filter { it.role == "user" }) for (fact in BuddyMemory.facts(turn.text)) {
            val card = draft.getOrPut(fact.topic) { JSONObject().put("title", fact.topic).put("body", "").put("pin", "") }
            val original = card.getString("body")
            val lines = if (original.isEmpty()) mutableListOf() else original.lines().toMutableList()
            val prefix = "- " + fact.key + "："
            val matches = lines.filter { it.startsWith(prefix) }
            val line = prefix + fact.value
            if (line in matches && matches.size == 1) { duplicates++; continue }
            val first = lines.indexOfFirst { it.startsWith(prefix) }
            if (first < 0) lines.add(line) else {
                lines[first] = line
                for (i in lines.lastIndex downTo first + 1) if (lines[i].startsWith(prefix)) lines.removeAt(i)
            }
            val body = lines.joinToString("\n")
            if (body.length > 12000) continue
            card.put("body", body)
            changes += if (matches.isEmpty()) "新增「" + fact.key + "」" else "更新「" + fact.key + "」"
        }
        val lastAt = recent.maxOf { it.at }
        val anchors = (if (lastAt == previous.first) seen else emptySet()) + recent.filter { it.at == lastAt }.map { it.anchor }
        if (changes.isNotEmpty()) {
            val snapshot = JSONObject().put("cards", JSONArray(before)).put("cursor", previous.first).put("anchors", previous.second)
            for (card in draft.values) write(db, card.getString("title"), card.getString("body"), card.getString("pin"))
            db.execSQL("UPDATE journal SET snapshot=?", arrayOf(snapshot.toString()))
        }
        val summary = (changes.distinct() + "合并重复 $duplicates 条").joinToString(" · ")
        db.execSQL("UPDATE journal SET cursor=?,anchors=?,summary=?", arrayOf(lastAt, JSONArray(anchors).toString(), summary))
        state()
    }
    fun undo(): JSONObject = transaction { db ->
        val snapshot = db.rawQuery("SELECT snapshot FROM journal", null).use { c -> c.moveToFirst(); requireNotNull(c.getString(0)) { "没有可恢复的快照" } }.let(::JSONObject)
        db.execSQL("DELETE FROM card_search"); db.execSQL("DELETE FROM card")
        val rows = snapshot.getJSONArray("cards")
        for (i in 0 until rows.length()) rows.getJSONObject(i).let { write(db, it.getString("title"), it.getString("body"), it.getString("pin")) }
        db.execSQL("UPDATE journal SET snapshot=NULL,summary='已恢复整理前的主题卡',cursor=?,anchors=?", arrayOf(snapshot.getLong("cursor"), snapshot.getJSONArray("anchors").toString()))
        state()
    }
}
