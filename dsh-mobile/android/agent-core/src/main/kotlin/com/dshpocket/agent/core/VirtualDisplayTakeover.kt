package com.dshpocket.agent.core

/**
 * R17.1: pure-JVM state machine for a real secondary-display human takeover.
 *
 * NONE -> WAITING (a handoff was requested) -> HANDED_OVER (the top task of the
 * virtual display was moved to the main display so the user can operate it in
 * person). Terminal outcomes return control to the agent loop:
 *  - HANDED_BACK: the task was moved back to the virtual display;
 *  - USER_FINISHED: the user finished the job themselves (or closed the task);
 *  - SKIPPED: the user skipped this handoff;
 *  - DISPLAY_RESET: the virtual display was released/recreated;
 *  - CANCELLED: the run was cancelled; a handed-over task stays on the main
 *    display and is never yanked away.
 *
 * ROMs that cannot move tasks across displays report MOVE_TO_MAIN_UNSUPPORTED
 * and keep WAITING so the UI can offer an explicit degrade path instead of
 * crashing or deadlocking. All device I/O goes through [Port]; the machine
 * itself is deterministic and covered by JVM tests.
 */
class VirtualDisplayTakeover(
    private val port: Port,
    private val backgroundDisplayId: Int,
) {
    interface Port {
        /** Top (most recent) task on the display, or -1 when unknown/empty. */
        fun topTaskId(displayId: Int): Int
        fun packageOfTask(taskId: Int): String?
        /** Display the task currently lives on, or -1 when the task is gone. */
        fun displayOfTask(taskId: Int): Int
        fun moveTaskToDisplay(taskId: Int, targetDisplayId: Int): Move
    }

    enum class Move { OK, UNSUPPORTED, FAILED }
    enum class Stage { NONE, WAITING, HANDED_OVER }
    enum class Outcome { HANDED_BACK, USER_FINISHED, SKIPPED, DISPLAY_RESET, CANCELLED }
    enum class Problem { MOVE_TO_MAIN_UNSUPPORTED, MOVE_TO_MAIN_FAILED, MOVE_BACK_FAILED, TASK_GONE }

    data class State(
        val stage: Stage = Stage.NONE,
        val taskId: Int = -1,
        val packageName: String? = null,
        val inBackgroundDisplay: Boolean = false,
        val moveSupported: Boolean = true,
        val problem: Problem? = null,
        val outcome: Outcome? = null,
    )

    @Volatile var state: State = State()
        private set

    /** The app is intentionally on the main display in the user's hands. */
    val handedOver: Boolean get() = state.stage == Stage.HANDED_OVER

    fun begin(): State {
        if (state.stage != Stage.NONE) return state
        val task = port.topTaskId(backgroundDisplayId)
        state = State(
            stage = Stage.WAITING,
            taskId = task,
            packageName = if (task > 0) port.packageOfTask(task) else null,
            inBackgroundDisplay = task > 0,
        )
        return state
    }

    /** "我来处理": move the top background task to the main display. */
    fun handOver(): State {
        if (state.stage != Stage.WAITING) return state
        var task = state.taskId
        if (task <= 0 || port.displayOfTask(task) != backgroundDisplayId) {
            task = port.topTaskId(backgroundDisplayId)
        }
        if (task <= 0) {
            state = state.copy(taskId = -1, packageName = null, inBackgroundDisplay = false, problem = Problem.TASK_GONE)
            return state
        }
        val pkg = port.packageOfTask(task) ?: state.packageName
        state = when (port.moveTaskToDisplay(task, MAIN_DISPLAY)) {
            Move.OK -> State(
                stage = Stage.HANDED_OVER, taskId = task, packageName = pkg, inBackgroundDisplay = false,
            )
            Move.UNSUPPORTED -> state.copy(
                taskId = task, packageName = pkg, inBackgroundDisplay = true,
                moveSupported = false, problem = Problem.MOVE_TO_MAIN_UNSUPPORTED,
            )
            Move.FAILED -> state.copy(
                taskId = task, packageName = pkg, inBackgroundDisplay = true, problem = Problem.MOVE_TO_MAIN_FAILED,
            )
        }
        return state
    }

    /** "处理好了，交回副屏": move the task back and resume the agent loop. */
    fun handBack(): State {
        if (state.stage != Stage.HANDED_OVER) return state
        val task = state.taskId
        val display = port.displayOfTask(task)
        if (display < 0) {
            // The user closed the task while it was in their hands. Report the
            // truth and resume instead of deadlocking on a missing task.
            state = State(
                stage = Stage.NONE, taskId = task, packageName = state.packageName,
                inBackgroundDisplay = false, moveSupported = state.moveSupported,
                problem = Problem.TASK_GONE, outcome = Outcome.USER_FINISHED,
            )
            return state
        }
        if (display == backgroundDisplayId) {
            state = State(
                stage = Stage.NONE, taskId = task, packageName = state.packageName,
                inBackgroundDisplay = true, moveSupported = state.moveSupported, outcome = Outcome.HANDED_BACK,
            )
            return state
        }
        state = when (port.moveTaskToDisplay(task, backgroundDisplayId)) {
            Move.OK -> State(
                stage = Stage.NONE, taskId = task, packageName = state.packageName,
                inBackgroundDisplay = true, moveSupported = state.moveSupported, outcome = Outcome.HANDED_BACK,
            )
            Move.UNSUPPORTED -> state.copy(moveSupported = false, problem = Problem.MOVE_BACK_FAILED)
            Move.FAILED -> state.copy(problem = Problem.MOVE_BACK_FAILED)
        }
        return state
    }

    /** "我自己做完了": resume; a handed-over task is moved back best-effort. */
    fun finishedMyself(): State = settleBestEffort(Outcome.USER_FINISHED)

    /** "跳过": resume without handling; a handed-over task is moved back first. */
    fun skip(): State = settleBestEffort(Outcome.SKIPPED)

    /** "重置副屏": the runtime releases/recreates the display; the old task dies with it. */
    fun resetDisplay(): State {
        if (state.stage == Stage.NONE) return state
        state = State(
            stage = Stage.NONE, taskId = -1, packageName = null, inBackgroundDisplay = false,
            moveSupported = state.moveSupported, outcome = Outcome.DISPLAY_RESET,
        )
        return state
    }

    /** "取消": a handed-over task stays on the main display; never pull it back. */
    fun cancel(): State {
        if (state.stage == Stage.NONE) return state
        state = State(
            stage = Stage.NONE, taskId = state.taskId, packageName = state.packageName,
            inBackgroundDisplay = false, moveSupported = state.moveSupported, outcome = Outcome.CANCELLED,
        )
        return state
    }

    /** Model-facing note describing what actually happened, for the tool result. */
    fun outcomeNote(): String? {
        val current = state
        val outcome = current.outcome ?: return null
        val base = when (outcome) {
            Outcome.HANDED_BACK -> "用户已处理完毕，任务已搬回副屏，请重新读屏续跑"
            Outcome.USER_FINISHED ->
                if (current.problem == Problem.TASK_GONE) "用户已亲自完成并关闭了该任务，请重新读屏确认现状"
                else "用户已亲自处理完毕，请重新读屏续跑"
            Outcome.SKIPPED -> "用户选择跳过本次接管，请重新读屏续跑"
            Outcome.DISPLAY_RESET -> "副屏已重置，请重新打开目标应用并读屏"
            Outcome.CANCELLED -> "用户取消了任务"
        }
        return if (current.problem == Problem.MOVE_BACK_FAILED) base + "（任务搬回副屏失败，仍留在主屏）" else base
    }

    private fun settleBestEffort(outcome: Outcome): State {
        if (state.stage == Stage.NONE) return state
        val task = state.taskId
        var back = state.stage == Stage.WAITING && state.inBackgroundDisplay
        var problem: Problem? = null
        if (state.stage == Stage.HANDED_OVER && task > 0) {
            val display = port.displayOfTask(task)
            when {
                display < 0 -> problem = Problem.TASK_GONE
                display == backgroundDisplayId -> back = true
                port.moveTaskToDisplay(task, backgroundDisplayId) == Move.OK -> back = true
                else -> problem = Problem.MOVE_BACK_FAILED
            }
        }
        state = State(
            stage = Stage.NONE, taskId = task, packageName = state.packageName,
            inBackgroundDisplay = back, moveSupported = state.moveSupported,
            problem = problem, outcome = outcome,
        )
        return state
    }

    companion object {
        const val MAIN_DISPLAY = 0
    }
}
