package com.dshpocket.agent.core

/**
 * R27.13 answer grounding.
 *
 * One selection rule feeds both the verifier that checks a finished answer and
 * the predictive check that looks at a draft before it is sent. Both read the
 * same [EvidenceLedger], so a claim cannot pass one and fail the other for lack
 * of material.
 *
 * The selection is:
 *  1. every entry that contains a fact the answer states;
 *  2. for each app or website the answer mentions, the most recent entry from it;
 *  3. the most recently read entries.
 */
object AnswerGrounding {

    private val SPLIT = Regex("[\n\r\u3002\uFF01\uFF1F.!?;\uFF1B]+")
    private val HOST = Regex("(?:https?://)?([A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+)")
    private val QUOTED = Regex("[\u201C\u201D\"\u300C\u300D\u300E\u300F]([^\u201C\u201D\"\u300C\u300D\u300E\u300F]{2,})")

    /** Candidate facts an answer asserts. Long enough to mean something, short enough to match. */
    fun factsOf(answer: String): List<String> {
        val quoted = QUOTED.findAll(answer).map { it.groupValues[1] }.toList()
        val segments = answer.split(SPLIT)
            .map { it.trim() }
            .filter { it.length >= 2 }
        return (quoted + segments)
            .map { EvidenceLedger.normalize(it) }
            .filter { it.length >= 2 }
            .distinct()
    }

    /** Apps and websites the answer names, as origins the ledger already knows. */
    fun mentionedOrigins(answer: String, knownOrigins: Collection<String>): Set<String> {
        val normalizedAnswer = EvidenceLedger.normalize(answer)
        val hosts = HOST.findAll(answer).map { it.groupValues[1].lowercase() }.toSet()
        return knownOrigins.filter { origin ->
            val normalizedOrigin = EvidenceLedger.normalize(origin)
            normalizedOrigin.isNotEmpty() && (
                normalizedAnswer.contains(normalizedOrigin) ||
                    hosts.any { host -> origin.lowercase().contains(host) }
                )
        }.toSet()
    }

    /** The entries handed to a check, in ledger order. */
    fun select(ledger: EvidenceLedger, answer: String): List<EvidenceLedger.Entry> {
        val all = ledger.entries()
        if (all.isEmpty()) return emptyList()
        val facts = factsOf(answer)
        val byFact = all.filter { entry ->
            val normalized = EvidenceLedger.normalize(entry.text)
            facts.any { fact -> normalized.contains(fact) }
        }
        val byOrigin = mentionedOrigins(answer, all.map { it.origin }.distinct())
            .mapNotNull { origin -> all.lastOrNull { it.origin == origin } }
        val recent = all.takeLast(ledger.recentForAnswer)
        return (byFact + byOrigin + recent).distinctBy { it.id }.sortedBy { it.id }
    }

    data class Check(
        val supported: List<String>,
        val unsupported: List<String>,
        val entriesUsed: List<EvidenceLedger.Entry>,
    ) {
        val grounded: Boolean get() = unsupported.isEmpty()

        fun summary(): String = if (grounded) {
            "grounded on " + entriesUsed.size + " ledger entries"
        } else {
            "ungrounded facts: " + unsupported.joinToString(" | ")
        }
    }

    /** The one check both the verifier and the predictive check run. */
    fun check(ledger: EvidenceLedger, text: String): Check {
        val entries = select(ledger, text)
        val facts = factsOf(text)
        val corpus = entries.map { EvidenceLedger.normalize(it.text) }
        val supported = mutableListOf<String>()
        val unsupported = mutableListOf<String>()
        for (fact in facts) {
            if (corpus.any { it.contains(fact) }) supported += fact else unsupported += fact
        }
        return Check(supported, unsupported, entries)
    }

    /** After the answer exists. */
    fun verify(ledger: EvidenceLedger, answer: String): Check = check(ledger, answer)

    /** Before the answer is sent, on the draft. Same ledger, same selection. */
    fun predictiveCheck(ledger: EvidenceLedger, draft: String): Check = check(ledger, draft)
}