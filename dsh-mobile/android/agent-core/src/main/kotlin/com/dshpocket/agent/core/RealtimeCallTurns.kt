package com.dshpocket.agent.core

/** Correlate server-assigned IDs with local turns, including cancel-before-created and late transcripts. */
class RealtimeCallTurns {
    private var sequence = 0L
    private val requests = ArrayDeque<Long>()
    private var current: Long? = null
    private var response: String? = null
    private val commits = ArrayDeque<Long>()
    private val items = mutableMapOf<String, Long>()
    private var input: Long? = null

    fun request(): Long {
        check(requests.size < 16 && current == null)
        return (++sequence).also { current = it; requests.addLast(it) }
    }
    fun created(id: String, token: Long?) {
        val owner = if (token == null) requests.removeFirstOrNull() else token.takeIf { requests.remove(it) }
        if (owner != null && current == owner && id.isNotEmpty()) response = id
    }
    fun owns(id: String) = response == id && current != null
    fun cancel(): String? { val id = response; current = null; response = null; return id }
    fun commit(turn: Long) { check(commits.size < 16); input = turn; commits.addLast(turn) }
    fun committed(item: String) { val turn = commits.removeFirstOrNull(); if (turn != null && input == turn) items[item] = turn }
    fun transcript(item: String, final: Boolean): Long? {
        val turn = items[item] ?: return null
        if (final) { items.remove(item); if (turn == input) input = null }
        return turn
    }
    fun discardInput() { input = null; items.clear() }
}
