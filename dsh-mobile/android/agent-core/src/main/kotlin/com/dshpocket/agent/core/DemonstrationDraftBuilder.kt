package com.dshpocket.agent.core

data class DemonstrationDraftStep(val packageName: String, val text: String, val tool: String? = null,
    val target: String = "", val resourceId: String = "", val startCondition: String = "", val postCheck: String = "",
    val postPackage: String = "", val stopCondition: String = "")

data class DemonstrationDraft(val goal: String, val steps: List<DemonstrationDraftStep>, val reviewId: String? = null) {
    val source = "demonstrated"
}

object DemonstrationDraftBuilder {
    private val code = Regex("(?<![0-9])[0-9]{4,8}(?![0-9])")
    private val format = Regex("""[\p{Cf}\p{Cc}&&[^\s]]""")
    private val secrets = listOf(
        "otp", "cvv", "security code", "credential", "secret", "token", "api key", "private key",
        "凭据", "密钥", "令牌", "动态码", "短信码", "口令", "安全码",
    )

    fun safe(value: String): Boolean {
        val normalized = java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFKC).replace(format, "")
        return !code.containsMatchIn(normalized) &&
            !SensitiveWordMatch.anySensitive(normalized, ScreenSensitivity.SENSITIVE_KEYWORDS + secrets) &&
            runCatching { AppPlaybookInput.summary(normalized) }.isSuccess
    }

    fun goal(value: String): String = value.trim().also {
        require(it.isNotEmpty() && it.length <= 120 && safe(it)) { "请填写 120 字以内且不含敏感信息的示范目标" }
    }

    fun build(goal: String, steps: List<DemonstrationStep>): DemonstrationDraft = DemonstrationDraft(
        goal(goal), steps.mapIndexed { index, step ->
            val target = step.target.ifBlank { "未命名控件（需要复盘补充）" }
            val text = when (step.action) {
                DemonstrationAction.OPEN -> "切换到 $target"
                DemonstrationAction.CLICK -> "点按 $target"
                DemonstrationAction.LONG_CLICK -> "长按 $target"
                DemonstrationAction.INPUT -> "在 $target 输入本次任务所需内容"
                DemonstrationAction.SCROLL -> "滚动 $target"
            }
            val tool = when (step.action) {
                DemonstrationAction.CLICK -> "phone_tap"
                DemonstrationAction.INPUT -> "phone_type"
                else -> null
            }
            val next = steps.getOrNull(index + 1)
            DemonstrationDraftStep(step.packageName, text, tool, step.target, step.resourceId, step.target,
                next?.target?.takeUnless { next.action == DemonstrationAction.OPEN }.orEmpty(), next?.packageName.orEmpty())
        },
    )

    fun edit(draft: DemonstrationDraft, edits: List<String?>): DemonstrationDraft {
        require(edits.size == draft.steps.size) { "示范步骤已变更，请重新打开复盘" }
        val steps = draft.steps.zip(edits).mapNotNull { (step, edit) ->
            edit?.trim()?.takeIf { it.isNotEmpty() }?.let {
                require(it.length <= 160 && safe(it)) { "步骤需在 160 字以内且不含敏感信息" }
                step.copy(text = it)
            }
        }
        require(steps.isNotEmpty()) { "请保留至少一个步骤" }
        return draft.copy(steps = steps)
    }
}
