package com.dshpocket.agent.core

/**
 * R27.13 task card.
 *
 * On the first tool call the card lists what the user asked to be able to
 * observe, as a checklist. The run then confirms each criterion one at a time.
 * The card carries a phase number, a timer and a stop control, and after a stop
 * it must account for what was already done.
 *
 * The card lives in a strip above the input box, never inside the conversation.
 * The only thing drawn in the conversation is a question card, and only while
 * the run needs the user.
 */
object TaskCard {

    /** What the user sees. Six states, no more. */
    enum class Foreground { RUNNING, QUEUED, NEEDS_YOU, DONE, FAILED, CANCELLED }

    /** What the run actually is. Adds the three waiting states. */
    enum class Underlying {
        RUNNING,
        QUEUED,
        WAITING_TAKEOVER,
        WAITING_INPUT,
        WAITING_CONFIRM,
        DONE,
        FAILED,
        CANCELLED,
    }

    fun foregroundOf(state: Underlying): Foreground = when (state) {
        Underlying.RUNNING -> Foreground.RUNNING
        Underlying.QUEUED -> Foreground.QUEUED
        Underlying.WAITING_TAKEOVER, Underlying.WAITING_INPUT, Underlying.WAITING_CONFIRM -> Foreground.NEEDS_YOU
        Underlying.DONE -> Foreground.DONE
        Underlying.FAILED -> Foreground.FAILED
        Underlying.CANCELLED -> Foreground.CANCELLED
    }

    val FOREGROUND_LABELS: Map<Foreground, String> = mapOf(
        Foreground.RUNNING to "在办",
        Foreground.QUEUED to "排队中",
        Foreground.NEEDS_YOU to "要你处理",
        Foreground.DONE to "办好了",
        Foreground.FAILED to "没办成",
        Foreground.CANCELLED to "已取消",
    )

    /** A task card is never drawn in the conversation; only a question card is. */
    fun drawsInConversation(state: Underlying): Boolean = state == Underlying.WAITING_INPUT ||
        state == Underlying.WAITING_CONFIRM || state == Underlying.WAITING_TAKEOVER

    /** The stop control shows only while busy and the input box is empty. */
    fun stopVisible(busy: Boolean, composerEmpty: Boolean): Boolean = busy && composerEmpty

    data class Criterion(
        val id: Int,
        val text: String,
        val confirmed: Boolean = false,
        val evidence: String? = null,
    )

    /** One line of the expanded strip: each item on its own row with a step rail. */
    data class Row(val id: Int, val text: String, val state: String)

    class Board(
        val taskName: String,
        criteria: List<String>,
        private val startedAt: Long,
    ) {
        private val criteriaList = criteria.mapIndexed { index, text -> Criterion(index + 1, text) }.toMutableList()
        private var phase = 0
        private var step = 0

        fun criteria(): List<Criterion> = criteriaList.toList()

        fun confirm(id: Int, evidence: String? = null) {
            val index = criteriaList.indexOfFirst { it.id == id }
            if (index < 0) return
            criteriaList[index] = criteriaList[index].copy(confirmed = true, evidence = evidence)
        }

        fun confirmedCount(): Int = criteriaList.count { it.confirmed }

        fun allConfirmed(): Boolean = criteriaList.isNotEmpty() && criteriaList.all { it.confirmed }

        fun unconfirmed(): List<Criterion> = criteriaList.filterNot { it.confirmed }

        fun enterPhase(number: Int) {
            phase = number
        }

        fun phase(): Int = phase

        fun advanceStep() {
            step += 1
        }

        fun step(): Int = step

        /** Seconds on the clock, refreshed once a second by the strip. */
        fun elapsedSeconds(nowMs: Long): Long = ((nowMs - startedAt).coerceAtLeast(0L)) / 1000L

        fun rows(): List<Row> = criteriaList.map { criterion ->
            Row(criterion.id, criterion.text, if (criterion.confirmed) "done" else "open")
        }

        /** The strip line: task name, current step, timer. */
        fun header(nowMs: Long): String = taskName + " · 第 " + step + " 步 · " + elapsedSeconds(nowMs) + "s"

        /** After a stop the run must say what it already did. */
        fun stopSummary(): String {
            val done = criteriaList.filter { it.confirmed }
            val open = criteriaList.filterNot { it.confirmed }
            return buildString {
                append("已停止。已完成 ")
                append(done.size)
                append("/")
                append(criteriaList.size)
                append(" 项。")
                if (done.isNotEmpty()) {
                    append("已做到：")
                    append(done.joinToString("；") { it.text })
                    append("。")
                }
                if (open.isNotEmpty()) {
                    append("未完成：")
                    append(open.joinToString("；") { it.text })
                    append("。")
                }
                append("停在第 ")
                append(step)
                append(" 步。")
            }
        }
    }

    const val DETAIL_ENTRY = "查看详细过程"

    /**
     * The observable outcomes the user asked for, taken from the request.
     * A request with no explicit outcome still gets one criterion: the request
     * itself, so the run has something to confirm.
     */
    fun criteriaFrom(goal: String): List<String> {
        val parts = goal
            .split(Regex("[\n\r；;。.!?！？]+"))
            .map { it.trim() }
            .filter { it.length >= 4 }
        return if (parts.isEmpty()) listOf(goal.trim()) else parts
    }
}