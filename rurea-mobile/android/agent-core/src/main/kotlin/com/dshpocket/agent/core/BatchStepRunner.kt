package com.dshpocket.agent.core

object BatchStepRunner {
    val tools = setOf("phone_tap", "phone_type", "phone_scroll", "phone_key", "phone_wait_for")
    private val waitKeys = setOf("expect", "expect_gone", "expect_package", "wait_stable", "timeoutSeconds")
    data class Step(val tool: String, val args: Map<String, Any?>, val wait: StepWaitPolicy)
    data class Receipt(val index: Int, val tool: String, val status: String, val reason: String? = null, val executed: Boolean = false)

    fun verifiesScrolls(steps: List<Step>): Boolean = steps.size >= 2 && steps.all {
        it.tool == "phone_scroll" && it.wait.stable && it.wait.expect != null && it.wait.pkg == null
    } && steps.map { it.wait.expect }.distinct().size == steps.size

    fun parse(value: Any?): List<Step> {
        require(value is List<*> && value.size in 1..8)
        return value.map { item ->
            require(item is Map<*, *> && item.keys.all { it == "tool" || it == "arguments" || it in waitKeys })
            val name = item["tool"]
            require(name is String && name in tools)
            val raw = item["arguments"] ?: emptyMap<String, Any?>()
            require(raw is Map<*, *> && raw.keys.all { it is String })
            val args = raw.entries.associate { it.key as String to it.value }
            val allowed = when (name) {
                "phone_tap" -> setOf("element", "requireApproval")
                "phone_type" -> setOf("text", "element", "requireApproval")
                "phone_key" -> setOf("key")
                "phone_scroll" -> setOf("direction")
                else -> emptySet()
            }
            require(args.keys.all { it in allowed })
            if ("requireApproval" in args) require(args["requireApproval"] is Boolean)
            if (name == "phone_tap" || "element" in args) require((args["element"] as? String)?.isNotBlank() == true)
            when (name) {
                "phone_key" -> require(args["key"] in setOf("back", "home", "recents"))
                "phone_scroll" -> require(args["direction"] in setOf("up", "down", "left", "right"))
                "phone_type" -> require(((args["text"] as? String)?.length ?: -1) in 0..2000)
            }
            val wait = StepWaitPolicy.parse(item)
            if (name == "phone_wait_for") require(wait.required && args.isEmpty())
            Step(name, args, wait)
        }
    }

    fun run(steps: List<Step>, snapshot: () -> StepScreen, interrupt: () -> String?,
        execute: (Int, Step, StepScreen) -> String?, wait: (Step, StepScreen) -> String?,
        observed: StepScreen? = null): List<Receipt> {
        require(steps.size in 1..8)
        val results = mutableListOf<Receipt>()
        var previous = observed ?: snapshot()
        var allowedPackage: String? = null
        var abort: String? = null
        for ((i, step) in steps.withIndex()) {
            if (abort != null) { results += Receipt(i + 1, step.tool, "skipped", abort); continue }
            val before = snapshot()
            abort = interrupt() ?: before.changeFrom(previous, allowedPackage)
            var executed = false
            if (abort == null) {
                abort = execute(i, step, before)
                executed = abort == null
            }
            if (abort == null) abort = interrupt() ?: wait(step, before)
            results += Receipt(i + 1, step.tool, if (abort == null) "completed" else "aborted", abort, executed)
            previous = before
            allowedPackage = step.wait.pkg
        }
        return results
    }
}
