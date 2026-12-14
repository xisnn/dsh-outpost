package com.dshpocket.agent

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.dshpocket.agent.core.BuddyMemory
import com.dshpocket.agent.core.ChatSearchText
import com.dshpocket.agent.core.SemanticDream
import com.dshpocket.agent.core.SoulPersonaPolicy
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Each owner has a separate SQLite file. The Markdown and its search index commit together. */
internal class BuddyTopics(app: Context, directory: File, private val policy: () -> Pair<String, (String) -> Boolean>) :
    SQLiteOpenHelper(app, File(directory, "topics.db").absolutePath, null, 2) {
    override fun onConfigure(db: SQLiteDatabase) { db.rawQuery("PRAGMA secure_delete=ON", null).use { it.moveToFirst() } }
    override fun onCreate(db: SQLiteDatabase) {
        createPrivacyTables(db)
        db.execSQL("CREATE TABLE card(title TEXT NOT NULL UNIQUE,body TEXT NOT NULL,pin TEXT NOT NULL)")
        db.execSQL("CREATE VIRTUAL TABLE card_search USING fts4(words,tokenize=simple)")
        db.execSQL("CREATE TABLE journal(id INTEGER PRIMARY KEY CHECK(id=1),cursor INTEGER,anchors TEXT,snapshot TEXT,summary TEXT)")
        db.execSQL("INSERT INTO journal VALUES(1,0,'[]',NULL,'')")
    }
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) {
        require(from == 1 && to == 2)
        createPrivacyTables(db)
    }
    private fun createPrivacyTables(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE privacy(revision TEXT NOT NULL)")
        db.execSQL("CREATE TABLE private_card(id INTEGER PRIMARY KEY)")
    }
    private fun withheldTitles(db: SQLiteDatabase): Set<String> = db.rawQuery(
        "SELECT title FROM card WHERE rowid IN (SELECT id FROM private_card)", null).use { c ->
        buildSet { while (c.moveToNext()) add(c.getString(0)) }
    }
    private fun eligible(card: JSONObject, safe: (String) -> Boolean) = listOf("title", "body", "pin").all {
        val value = card.getString(it); value.isBlank() || safe(value)
    }
    fun refreshPrivacy() = transaction { db -> refreshPrivacy(db, policy()) }

    private fun refreshPrivacy(db: SQLiteDatabase, privacy: Pair<String, (String) -> Boolean>) {
        val (revision, safe) = privacy
        val current = db.rawQuery("SELECT revision FROM privacy", null).use { it.moveToFirst() && it.getString(0) == revision }
        if (current) return
        db.execSQL("DELETE FROM card_search")
        val withheld = withheldTitles(db)
        for (row in cards(db)) {
            val title = row.getString("title")
            if (!eligible(row, safe)) {
                db.execSQL("INSERT OR IGNORE INTO private_card SELECT rowid FROM card WHERE title=?", arrayOf(title))
                continue
            }
            if (title in withheld) continue
            db.execSQL("INSERT INTO card_search(docid,words) SELECT rowid,? FROM card WHERE title=?",
                arrayOf(ChatSearchText.tokens(title + "\n" + row.getString("body")), title))
        }
        val invalidUndo = db.rawQuery("SELECT snapshot,summary FROM journal", null).use { c ->
            c.moveToFirst()
            val rows = c.getString(0)?.let { JSONObject(it).getJSONArray("cards") }
            (rows != null && (0 until rows.length()).any { !eligible(rows.getJSONObject(it), safe) }) ||
                c.getString(1).let { it.isNotBlank() && !safe(it) }
        }
        if (invalidUndo) db.execSQL("UPDATE journal SET snapshot=NULL,summary=''")
        db.execSQL("DELETE FROM privacy")
        db.execSQL("INSERT INTO privacy VALUES (?)", arrayOf(revision))
    }
    private inline fun <T> transaction(block: (SQLiteDatabase) -> T): T {
        val db = writableDatabase
        db.beginTransaction()
        return try { block(db).also { db.setTransactionSuccessful() } } finally { db.endTransaction() }
    }
    private fun cards(db: SQLiteDatabase): List<JSONObject> = db.rawQuery("SELECT title,body,pin FROM card ORDER BY title", null).use { c ->
        buildList { while (c.moveToNext()) add(JSONObject().put("title", c.getString(0)).put("body", c.getString(1)).put("pin", c.getString(2))) }
    }
    fun state(): JSONObject {
        refreshPrivacy()
        return state(readableDatabase)
    }
    private fun state(db: SQLiteDatabase): JSONObject = db.rawQuery("SELECT summary,snapshot IS NOT NULL FROM journal", null).use { c ->
        check(c.moveToFirst())
        JSONObject().put("cards", JSONArray(cards(db))).put("summary", c.getString(0)).put("canUndo", c.getInt(1) == 1)
    }
    fun index(extraPins: List<String>, safe: (String) -> Boolean): String {
        refreshPrivacy()
        val pins = extraPins.filter(safe).toMutableList()
        val titles = mutableListOf<String>()
        readableDatabase.rawQuery("SELECT title,pin FROM card WHERE rowid NOT IN (SELECT id FROM private_card) ORDER BY title", null).use { c -> while (c.moveToNext()) {
            c.getString(0).takeIf(safe)?.let(titles::add); c.getString(1).takeIf(safe)?.let(pins::add)
        } }
        return BuddyMemory.index(pins, titles)
    }
    fun recall(query: String, safe: (String) -> Boolean): String {
        val db = readableDatabase
        refreshPrivacy()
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
    private fun write(db: SQLiteDatabase, title: String, body: String, pin: String, safe: (String) -> Boolean) {
        require(listOf(title, body, pin).all { it.isBlank() || safe(it) }) { "主题卡包含敏感内容" }
        require(title.isNotBlank() && title.length <= 48 && title.none(Char::isISOControl) && body.length <= 12000 && pin.length <= 80)
        require(!SoulPersonaPolicy.reserved(title) && !SoulPersonaPolicy.reserved(body))
        db.execSQL("INSERT OR IGNORE INTO card VALUES(?,?,?)", arrayOf(title, body, pin))
        db.execSQL("UPDATE card SET body=?,pin=? WHERE title=?", arrayOf(body, pin, title))
        val id = db.rawQuery("SELECT rowid FROM card WHERE title=?", arrayOf(title)).use { it.moveToFirst(); it.getLong(0) }
        db.execSQL("DELETE FROM card_search WHERE docid=?", arrayOf(id))
        db.execSQL("INSERT INTO card_search(docid,words) VALUES(?,?)", arrayOf(id, ChatSearchText.tokens("$title\n$body")))
    }
    fun edit(title: String, body: String, pin: String) = transaction { db ->
        val privacy = policy()
        refreshPrivacy(db, privacy)
        write(db, title.trim(), body, pin, privacy.second)
        db.execSQL("DELETE FROM private_card WHERE id IN (SELECT rowid FROM card WHERE title=?)", arrayOf(title.trim()))
        db.execSQL("UPDATE journal SET snapshot=NULL,summary='已手动保存主题卡'")
    }
    private fun currentIsoDate(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())

    private fun deleteCard(db: SQLiteDatabase, title: String) {
        val id = db.rawQuery("SELECT rowid FROM card WHERE title=?", arrayOf(title)).use { c ->
            if (c.moveToFirst()) c.getLong(0) else null
        }
        if (id != null) db.execSQL("DELETE FROM card_search WHERE docid=?", arrayOf(id))
        db.delete("card", "title=?", arrayOf(title))
    }

    fun dream(
        turns: (Long, Set<String>) -> List<AgentThreadMessage>,
        todayIsoDate: String = currentIsoDate(),
        semanticExtractor: ((String, List<SemanticDream.Card>, List<SemanticDream.Turn>) -> SemanticDream.Plan?)? = null,
    ): JSONObject {
        val readSnapshot = transaction { db ->
            val privacy = policy()
            refreshPrivacy(db, privacy)
            val safe = privacy.second
            val protectedTitles = withheldTitles(db)
            val before = cards(db).filter { it.getString("title") !in protectedTitles && eligible(it, safe) }
            val previous = db.rawQuery("SELECT cursor,anchors FROM journal", null).use { c ->
                c.moveToFirst()
                c.getLong(0) to JSONArray(c.getString(1))
            }
            val seen = (0 until previous.second.length()).map(previous.second::getString).toSet()
            val recent = turns(previous.first, seen)
            if (recent.isEmpty()) {
                return@transaction Triple(state(db).put("notice", "没有新的可整理对话"), null, emptyList<AgentThreadMessage>())
            }
            val cardsForModel = before.map {
                SemanticDream.Card(it.getString("title"), it.getString("body"), it.getString("pin"))
            }
            Triple(null, Triple(previous, cardsForModel, safe), recent)
        }
        readSnapshot.first?.let { return it }
        val (previous, cardsForModel, _) = requireNotNull(readSnapshot.second)
        val recent = readSnapshot.third

        val recentTurns = recent.map {
            SemanticDream.Turn(role = it.role, text = it.text, at = it.at, excludeFromMemory = it.excludeFromMemory)
        }
        // Run optional semantic extraction outside the SQLite transaction so background LLM I/O never blocks DB access.
        val semanticPlan = if (semanticExtractor != null) {
            runCatching { semanticExtractor(todayIsoDate, cardsForModel, recentTurns) }.getOrNull()
        } else null

        return transaction { db ->
            val privacy = policy()
            refreshPrivacy(db, privacy)
            val safe = privacy.second
            val protectedTitles = withheldTitles(db)
            val before = cards(db).filter { it.getString("title") !in protectedTitles && eligible(it, safe) }
            val lastAt = recent.maxOf { it.at }
            val seen = (0 until previous.second.length()).map(previous.second::getString).toSet()
            val anchors = (if (lastAt == previous.first) seen else emptySet()) + recent.filter { it.at == lastAt }.map { it.anchor }

            if (semanticPlan != null) {
                val currentCards = before.map {
                    SemanticDream.Card(it.getString("title"), it.getString("body"), it.getString("pin"))
                }
                val applied = SemanticDream.applyPlan(currentCards, semanticPlan, protectedTitles, safe)
                if (applied.appliedCount > 0) {
                    val snapshot = JSONObject().put("cards", JSONArray(before)).put("cursor", previous.first).put("anchors", previous.second)
                    for (removed in applied.removedTitles) {
                        if (removed !in protectedTitles) deleteCard(db, removed)
                    }
                    for (card in applied.cards) {
                        if (card.title !in protectedTitles) write(db, card.title, card.body, card.pin, safe)
                    }
                    db.execSQL("UPDATE journal SET snapshot=?", arrayOf(snapshot.toString()))
                }
                val summary = if (applied.changes.isEmpty()) {
                    "语义整理完成 · 无需变更"
                } else {
                    (applied.changes.distinct() + "跳过 ${applied.skippedCount} 条").joinToString(" · ")
                }
                db.execSQL("UPDATE journal SET cursor=?,anchors=?,summary=?", arrayOf(lastAt, JSONArray(anchors).toString(), summary))
                return@transaction state(db)
            }

            // Offline / no-model / invalid-output fallback: deterministic local rule extraction.
            val changes = mutableListOf<String>()
            val draft = before.associateBy { it.getString("title") }.mapValues { JSONObject(it.value.toString()) }.toMutableMap()
            var duplicates = 0
            for (turn in recent.filter { it.role == "user" && !it.excludeFromMemory && safe(it.text) }) for (fact in BuddyMemory.facts(turn.text)) {
                if (fact.topic in protectedTitles) continue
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
            if (changes.isNotEmpty()) {
                val snapshot = JSONObject().put("cards", JSONArray(before)).put("cursor", previous.first).put("anchors", previous.second)
                for (card in draft.values) write(db, card.getString("title"), card.getString("body"), card.getString("pin"), safe)
                db.execSQL("UPDATE journal SET snapshot=?", arrayOf(snapshot.toString()))
            }
            val summary = (changes.distinct() + "合并重复 $duplicates 条").joinToString(" · ")
            db.execSQL("UPDATE journal SET cursor=?,anchors=?,summary=?", arrayOf(lastAt, JSONArray(anchors).toString(), summary))
            state(db)
        }
    }
    fun undo(): JSONObject = transaction { db ->
        val privacy = policy()
        refreshPrivacy(db, privacy)
        val safe = privacy.second
        val snapshot = db.rawQuery("SELECT snapshot FROM journal", null).use { c -> c.moveToFirst(); requireNotNull(c.getString(0)) { "没有可恢复的快照" } }.let(::JSONObject)
        db.execSQL("DELETE FROM card_search")
        val withheld = withheldTitles(db)
        for (row in cards(db).filter { it.getString("title") !in withheld && eligible(it, safe) }) db.delete("card", "title=?", arrayOf(row.getString("title")))
        val rows = snapshot.getJSONArray("cards")
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val title = row.getString("title")
            if (title !in withheld) write(db, title, row.getString("body"), row.getString("pin"), safe)
        }
        db.execSQL("UPDATE journal SET snapshot=NULL,summary='已恢复整理前的主题卡',cursor=?,anchors=?", arrayOf(snapshot.getLong("cursor"), snapshot.getJSONArray("anchors").toString()))
        state(db)
    }
}
