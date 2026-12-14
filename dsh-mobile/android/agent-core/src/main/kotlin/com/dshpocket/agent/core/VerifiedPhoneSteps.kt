package com.dshpocket.agent.core

data class RouteControl(val id: String, val resourceId: String, val labels: List<String>, val editable: Boolean, val clickable: Boolean)

data class RoutePage(val screen: StepScreen, val controls: List<RouteControl>, val progressKey: String?, val obscured: Boolean) {
    fun has(label: String) = label.isNotEmpty() && label in screen.labels
    fun resourceMatches(control: RouteControl, requested: String) = control.resourceId.isNotEmpty() &&
        (requested == control.resourceId || requested == screen.pkg + ":id/" + control.resourceId)
    fun describe() = screen.denial ?: if (obscured) "窗口被遮挡" else listOfNotNull(screen.pkg, "窗口 " + screen.window,
        screen.labels.filter(String::isNotBlank).distinct().take(4).joinToString("、").take(140)).joinToString(" · ")
    fun unsafe(display: Int) = screen.denial ?: when {
        screen.display != display -> "BACKGROUND_DISPLAY_LOST"
        obscured -> "WINDOW_OBSCURED"
        else -> null
    }
    fun target(rule: PlaybookRule, type: Boolean): List<RouteControl> {
        if (!screen.complete) return emptyList()
        val eligible = controls.filter { (if (type) it.editable else it.clickable) &&
            (rule.context.isEmpty() || rule.context in it.labels) }
        if (rule.resourceId.isEmpty()) return eligible.filter { rule.target in it.labels }
        val byResource = eligible.filter { resourceMatches(it, rule.resourceId) }
        return if (byResource.size <= 1 || rule.target.isEmpty()) byResource else byResource.filter { rule.target in it.labels }
    }
}

class VerifiedPhoneSteps(
    private val ledger: CheckpointLedger,
    private val observe: (ocr: Boolean) -> RoutePage,
    private val interrupted: () -> String?,
    private val beforeAction: () -> RoutePage = { observe(false) },
    private val dispatch: (Int, String, Map<String, Any?>, RoutePage, () -> String?) -> ToolResult,
) {
    data class Action(val tool: String, val args: Map<String, Any?>, val rule: PlaybookRule)
    data class Plan(val pkg: String, val source: String, val item: String, val actions: List<Action>)
    data class Result(val receipts: List<BatchStepRunner.Receipt>, val seen: String, val observations: Int, val secondObservations: Int) {
        val failure get() = receipts.firstOrNull { it.status == "aborted" }
    }

    fun run(plan: Plan): Result {
        val receipts = mutableListOf<BatchStepRunner.Receipt>()
        var page = beforeAction()
        val display = page.screen.display
        var failure: String? = null
        var observations = 0
        var secondObservations = 0
        val itemLabel = Regex("(?<![A-Za-z0-9_])" + Regex.escape(plan.item) + "(?![A-Za-z0-9_])")
        for ((index, action) in plan.actions.withIndex()) {
            val step = index + 1
            if (failure != null) {
                receipts += BatchStepRunner.Receipt(step, action.tool, "skipped", failure)
                continue
            }
            if (index > 0) page = beforeAction()
            val rule = action.rule
            val item = CheckpointLedger.Item(plan.source, plan.item, plan.pkg + "/" + rule.name)
            val signature = digestArguments(mapOf("rule" to rule.fields(), "tool" to action.tool, "arguments" to action.args))
            val prior = ledger.get(item)
            var dispatched = false
            var status = "completed"
            val postPkg = rule.postPackage.ifEmpty { plan.pkg }
            fun blocked() = interrupted() ?: page.unsafe(display)
            fun scoped(label: String) = itemLabel.containsMatchIn(label) ||
                itemLabel.containsMatchIn(rule.startCondition) && page.has(rule.startCondition)
            fun alreadyApplied() = page.screen.pkg == postPkg && page.has(rule.idempotencyCheck) && scoped(rule.idempotencyCheck) &&
                !page.has(rule.retryCondition) && (rule.evidenceId.isEmpty() || page.has(rule.postCheck))
            fun evidence(): String? = if (rule.evidenceId.isEmpty()) {
                if (alreadyApplied()) rule.idempotencyCheck else rule.postCheck.ifEmpty { "已消失 " + rule.postGone }
            } else page.controls.singleOrNull { page.resourceMatches(it, rule.evidenceId) && !it.editable }?.labels?.firstOrNull(String::isNotBlank)
            fun check(): String? {
                blocked()?.let { return it }
                if (!ledger.bindDisplay(display)) return "BACKGROUND_DISPLAY_LOST"
                if (prior != null && prior.signature != signature) return "CHECKPOINT_RULE_CHANGED"
                if (prior?.completed == true) { status = "already_completed"; return null }
                if (prior == null && plan.source != plan.pkg && !page.has(plan.source)) return "SOURCE_MISMATCH"
                if (ledger.entries().any { !it.completed && '/' in it.item.operation && it.item != item }) return "RESULT_UNCERTAIN"
                if (page.has(rule.stopCondition)) return "STOP_CONDITION"
                if (page.has(rule.idempotencyCheck) && page.has(rule.retryCondition)) return "CONFLICTING_RESULT"
                if (alreadyApplied()) {
                    ledger.confirm(item, signature, evidence() ?: return "EVIDENCE_MISSING")
                    status = "already_applied"
                    return null
                }
                if (page.has(rule.idempotencyCheck)) return "RESULT_UNCERTAIN"
                if (prior != null) {
                    val postVisible = page.screen.pkg == postPkg && page.has(rule.postCheck) && scoped(rule.postCheck) &&
                        prior.evidence.startsWith("0:") && (rule.postGone.isEmpty() || prior.evidence.endsWith(":1") &&
                        page.screen.complete && !page.has(rule.postGone))
                    if (postVisible) {
                        ledger.confirm(item, signature, evidence() ?: return "EVIDENCE_MISSING")
                        status = "already_applied"
                        return null
                    }
                    if (!page.has(rule.retryCondition) || !scoped(rule.retryCondition)) return "RESULT_UNCERTAIN"
                }
                if (page.screen.pkg != plan.pkg || !page.has(rule.startCondition)) return "START_CONDITION_MISMATCH"
                val before = page
                val args = action.args.toMutableMap()
                if (action.tool in setOf("phone_tap", "phone_type")) {
                    val matches = page.target(rule, action.tool == "phone_type")
                    if (matches.size != 1) return if (matches.isEmpty()) "TARGET_NOT_FOUND" else "AMBIGUOUS_TARGET"
                    args["element"] = matches.single().id
                }
                fun markDispatch(): String? {
                    interrupted()?.let { return it }
                    ledger.begin(item, signature, (if (before.has(rule.postCheck)) "1" else "0") + ":" + if (before.has(rule.postGone)) "1" else "0")
                    dispatched = true
                    return null
                }
                val result = dispatch(index, action.tool, args, before, ::markDispatch)
                if (!dispatched && result.status != ToolStatus.OK) return result.content.substringBefore(':').take(100)
                fun proof(): Boolean {
                    if (page.screen.pkg != postPkg || page.has(rule.stopCondition)) return false
                    if (alreadyApplied()) return true
                    val present = rule.postCheck.isEmpty() || page.has(rule.postCheck)
                    val gone = rule.postGone.isEmpty() || before.has(rule.postGone) && page.screen.complete &&
                        !page.has(rule.postGone) && (rule.postCheck.isNotEmpty() || before.screen.window == page.screen.window &&
                        before.screen.pkg == page.screen.pkg && page.has(rule.startCondition))
                    val changedWindow = before.screen.window != page.screen.window && page.progressKey != null &&
                        page.progressKey != before.progressKey
                    val changed = before.screen.pkg != page.screen.pkg || changedWindow ||
                        !before.has(rule.postCheck) || rule.postGone.isNotEmpty()
                    return present && gone && changed
                }
                // A low-level error can follow a successful click. Both observations are read-only.
                for (second in listOf(false, true)) {
                    interrupted()?.let { return it }
                    page = observe(second)
                    observations++
                    if (second) secondObservations++
                    val unsafe = blocked()
                    if (unsafe == null && page.has(rule.idempotencyCheck) && page.has(rule.retryCondition)) {
                        if (second) return "CONFLICTING_RESULT"
                        continue
                    }
                    if (unsafe != null && (second || unsafe !in setOf("SCREEN_UNAVAILABLE", "WINDOW_OBSCURED"))) return unsafe
                    val observed = if (unsafe == null && proof()) evidence() else null
                    if (observed != null) {
                        ledger.confirm(item, signature, observed)
                        return null
                    }
                }
                return if (page.has(rule.stopCondition)) "STOP_CONDITION" else "POSTCHECK_UNCONFIRMED"
            }
            failure = check()
            if (failure != null) ledger.stop("第 $step 步 · "+rule.name+" · "+plan.item, failure,
                page.describe() + if (dispatched) " · 动作后观察 $observations 次" else "")
            receipts += BatchStepRunner.Receipt(step, action.tool, if (failure == null) status else "aborted", failure, dispatched)
        }
        if (failure == null && receipts.any { it.status != "already_completed" }) ledger.clearStop()
        return Result(receipts, page.describe(), observations, secondObservations)
    }

    companion object {
        fun parse(args: Map<String, Any?>, lookup: (String, String) -> PlaybookRule?): Plan {
            val route = args["route"] as? Map<*, *> ?: error("请指定任务条目")
            fun field(key: String, required: Boolean = true): String {
                val value = route[key] ?: if (!required) return "" else error("缺少 $key")
                require(value is String && value.isNotBlank() && value.length <= 130)
                return AppPlaybookInput.notes(listOf(value)).single()
            }
            val pkg = field("package").also(AppPlaybookInput::requireAllowedPackage)
            val source = field("source", false).ifBlank { pkg }
            val item = field("item"); val value = field("value", false)
            val raw = args["steps"] as? List<*> ?: error("缺少关键步骤")
            require(raw.size in 1..8)
            val actions = raw.map { row ->
                require(row is Map<*, *> && row.keys.all { it in setOf("tool", "arguments", "rule") })
                val rule = when (val ref = row["rule"]) {
                    is String -> requireNotNull(lookup(pkg, ref)) { "手册中找不到步骤 $ref" }
                    is Map<*, *> -> PlaybookRule.parse(ref)
                    else -> error("请指定步骤核验规则")
                }.bind(item, value)
                val tool = row["tool"]
                require(tool is String && tool in setOf("phone_tap", "phone_type", "phone_scroll", "phone_key"))
                val supplied = row["arguments"] ?: emptyMap<String, Any?>()
                require(supplied is Map<*, *> && supplied.keys.all { it is String && it != "element" })
                val input = supplied.entries.associate { (k, v) -> k as String to if (v == "{{value}}") value else if (v == "{{item}}") item else v }
                val validation = if (tool in setOf("phone_tap", "phone_type")) {
                    require(rule.resourceId.isNotEmpty() || rule.target.isNotEmpty()) { "需要实时控件特征" }
                    input + ("element" to "live")
                } else input
                BatchStepRunner.parse(listOf(mapOf("tool" to tool, "arguments" to validation)))
                Action(tool, input, rule)
            }
            require(actions.distinctBy { it.rule.name }.size == actions.size) { "同一条目的步骤名需要唯一" }
            return Plan(pkg, source, item, actions)
        }
    }
}
