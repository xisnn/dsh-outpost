package com.dshpocket.agent.core

data class QuickPassConfig(
    val enabled: Boolean = false,
    val scope: QuickPassScope = QuickPassScope.TASK_ONLY,
    val disabledTemplates: Set<String> = emptySet(),
    val customRules: List<QuickPassRule> = emptyList(),
    val excludedPackages: Set<String> = QuickPassSafety.systemPackages + "com.dshpocket",
) {
    fun allows(packageName: String, taskDisplayId: Int?, displayId: Int? = null): Boolean =
        enabled && (scope == QuickPassScope.ALWAYS ||
            (taskDisplayId != null && taskDisplayId >= 0 && (displayId == null || taskDisplayId == displayId))) &&
            packageName !in excludedPackages && !QuickPassSafety.blockedPackage(packageName)
}

data class QuickPassNode(
    val parent: Int? = null,
    val text: String = "",
    val description: String = "",
    val hint: String = "",
    val resourceId: String = "",
    val clickable: Boolean = false,
    val enabled: Boolean = true,
    val password: Boolean = false,
    val editable: Boolean = false,
    val checkable: Boolean = false,
) {
    internal fun labels(): List<String> = listOf(text, description, hint).filter(String::isNotBlank)
    internal fun targetLabel(): String? = text.takeIf(String::isNotBlank) ?: description.takeIf(String::isNotBlank)
}

data class QuickPassScreen(
    val packageName: String,
    val displayId: Int,
    val nodes: List<QuickPassNode>,
    val sensitive: Boolean = false,
)

class QuickPassEngine {
    data class Match(val rule: QuickPassRule, val targetIndex: Int, val clickIndex: Int, val text: String)

    private val ruleCooldowns = LinkedHashMap<String, Long>()
    private val screenCooldowns = LinkedHashMap<Pair<String, Int>, Long>()
    private val skip = Regex("^(?:跳过|跳過|skip)(?: ?(?:[0-9]{1,2}[s秒]?|\\([0-9]{1,2}\\)))?$|^[0-9]{1,2}[s秒]? ?(?:跳过|跳過|skip)$", RegexOption.IGNORE_CASE)
    private val updateLabels = setOf("以后再说", "以後再說", "暂不更新", "暫不更新", "下次再说", "下次再說", "忽略此版本", "not now", "later")
    private val updateContext = Regex("更新|升级|升級|新版本|\\b(?:update|upgrade|new version)\\b", RegexOption.IGNORE_CASE)
    private val youthLabels = setOf("我知道了", "知道了")
    private val youthContext = Regex("青少年模式|未成年人保[护護]|[护護]眼模式")

    @Synchronized
    fun match(config: QuickPassConfig, screen: QuickPassScreen, taskDisplayId: Int?, nowMs: Long): Match? {
        if (screen.sensitive || screen.displayId < 0 || !config.allows(screen.packageName, taskDisplayId, screen.displayId)) return null
        val screenKey = screen.packageName to screen.displayId
        if (nowMs < (screenCooldowns[screenKey] ?: Long.MIN_VALUE)) return null
        if (screen.nodes.any { node -> node.password || node.labels().any(QuickPassSafety::sensitiveText) ||
                (node.editable && node.labels().any(QuickPassSafety::riskyText)) }) return null

        // A clickable container inherits dangerous labels from its descendants.
        val unsafe = BooleanArray(screen.nodes.size)
        for (index in screen.nodes.indices.reversed()) {
            val node = screen.nodes[index]
            val parent = node.parent
            if (parent != null && parent !in 0 until index) return null
            unsafe[index] = unsafe[index] || node.editable || node.checkable ||
                node.labels().any(QuickPassSafety::riskyText) ||
                QuickPassSafety.riskyText(node.resourceId.substringAfter(":id/"))
            if (unsafe[index] && parent != null) unsafe[parent] = true
        }

        val labels = screen.nodes.map(QuickPassNode::targetLabel)
        val candidates = screen.nodes.mapIndexedNotNull { index, node ->
            val clickIndex = if (node.clickable) index else node.parent ?: return@mapIndexedNotNull null
            val click = screen.nodes[clickIndex]
            if (!node.enabled || !click.enabled || !click.clickable || unsafe[clickIndex]) return@mapIndexedNotNull null
            index to clickIndex
        }
        val rules = QuickPassRule.templates.filter { it.id !in config.disabledTemplates } + config.customRules
        for (rule in rules) {
            if (!rule.enabled || nowMs < (ruleCooldowns[rule.id] ?: Long.MIN_VALUE) ||
                (rule.packageName != null && rule.packageName != screen.packageName)) continue
            val context: ((String) -> Boolean)? = when (rule.id) {
                "generic_update_later" -> updateContext::containsMatchIn
                "generic_youth_notice" -> youthContext::containsMatchIn
                else -> rule.context?.let { required -> { text -> text.contains(required, ignoreCase = true) } }
            }
            // Two distinct context nodes are sufficient to rule out a label matching itself.
            val contextNodes = context?.let { predicate ->
                labels.indices.asSequence().filter { labels[it]?.let(predicate) == true }.take(2).toList()
            }
            if (contextNodes?.isEmpty() == true) continue
            val hits = candidates.mapNotNull { (index, clickIndex) ->
                if (contextNodes != null && contextNodes.none { it != index }) return@mapNotNull null
                val clickLabel = labels[clickIndex]
                if (index != clickIndex && clickLabel != null && clickLabel != labels[index]) return@mapNotNull null
                val text = matchLabel(rule, screen, labels, index) ?: return@mapNotNull null
                Match(rule, index, clickIndex, text)
            }.distinctBy(Match::clickIndex)
            if (hits.size == 1) return hits.single()
        }
        return null
    }

    private fun matchLabel(rule: QuickPassRule, screen: QuickPassScreen, labels: List<String?>, index: Int): String? {
        val label = labels[index]
        return when (rule.id) {
            "generic_skip" -> label?.takeIf { it.length <= 8 && skip.matches(it.trim()) }
            "generic_update_later" -> label?.takeIf { it.length <= 8 && it.trim().lowercase() in updateLabels }
            "generic_youth_notice" -> label?.takeIf { it.length <= 8 && it.trim() in youthLabels }
            else -> {
                if (rule.text != null) return label?.takeIf { it.equals(rule.text, ignoreCase = true) }
                if (rule.resourceId != screen.nodes[index].resourceId || rule.resourceId == null ||
                    rule.resourceId.substringBefore(":id/") != screen.packageName) return null
                label ?: labels[screen.nodes[index].parent ?: index] ?: rule.resourceId
            }
        }
    }

    @Synchronized
    fun recordClick(screen: QuickPassScreen, match: Match, nowMs: Long) {
        ruleCooldowns.entries.removeAll { it.value <= nowMs }
        screenCooldowns.entries.removeAll { it.value <= nowMs }
        ruleCooldowns[match.rule.id] = nowMs + match.rule.cooldownMs
        screenCooldowns[screen.packageName to screen.displayId] = nowMs + QuickPassRule.DEFAULT_COOLDOWN_MS
    }
}
