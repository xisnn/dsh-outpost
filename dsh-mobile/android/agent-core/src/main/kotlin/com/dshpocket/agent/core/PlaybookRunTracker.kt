package com.dshpocket.agent.core

/** Local receipts produced by the executing tool, never inferred from model text or tool output prose. */
sealed interface PlaybookObservation {
    data class Opened(
        val app: AppCatalog.InstalledApp,
        val bookUpdatedAt: Long?,
        val shortcutHint: PlaybookRunTracker.Hint? = null,
    ) : PlaybookObservation

    data class Navigated(val packageName: String, val hint: PlaybookRunTracker.Hint) : PlaybookObservation
    data class NavigationFailed(val packageName: String) : PlaybookObservation
    data class ExplicitlySaved(val packageName: String) : PlaybookObservation
}

/** Per-run, deterministic learning. Only fixed semantic labels leave the tool layer. */
class PlaybookRunTracker {
    enum class Hint(val note: String) {
        SKIP("可用「跳过」进入应用"),
        HOME("「首页」可返回主入口"),
        DISCOVER("「发现」可进入浏览页"),
        CATEGORIES("「分类」可按类别浏览"),
        SEARCH("「搜索」可进入站内检索"),
        SEARCH_FIELD("使用界面中已确认的站内搜索框检索"),
        RANKINGS("「榜单」可查看排行"),
        FILTER("「筛选」可缩小浏览范围"),
        SHORTCUT_HOME("可用已验证的 home 快捷入口打开首页"),
        SHORTCUT_SEARCH("可用已验证的 search 快捷入口进入站内检索"),
        SHORTCUT_LINK("可用已验证的 HTTPS 快捷入口打开应用页面"),
    }

    data class Summary(val saved: Int, val markedStale: Int)

    private data class Trace(
        val app: AppCatalog.InstalledApp,
        val bookUpdatedAt: Long?,
        val hints: MutableSet<Hint> = linkedSetOf(),
        var consecutiveFailures: Int = 0,
        var needsRecovery: Boolean = false,
    )

    private val traces = linkedMapOf<String, Trace>()
    private val explicitlySaved = mutableSetOf<String>()

    fun record(result: ToolResult) {
        when (val observation = result.playbookObservation) {
            is PlaybookObservation.Opened -> if (result.status == ToolStatus.OK &&
                !AppCatalog.isPaymentRestricted(observation.app.packageName)
            ) {
                val app = observation.app
                val previous = traces[app.packageName]
                val trace = if (previous?.app == app && previous.bookUpdatedAt == observation.bookUpdatedAt) {
                    previous
                } else {
                    Trace(app, observation.bookUpdatedAt).also { traces[app.packageName] = it }
                }
                observation.shortcutHint?.let { recordHint(trace, it) }
            }
            is PlaybookObservation.Navigated -> if (result.status == ToolStatus.OK) {
                traces[observation.packageName]?.let { recordHint(it, observation.hint) }
            }
            is PlaybookObservation.NavigationFailed -> if (result.status == ToolStatus.ERROR) {
                val trace = traces[observation.packageName] ?: return
                if (++trace.consecutiveFailures >= FAILURE_THRESHOLD) {
                    trace.needsRecovery = trace.bookUpdatedAt != null
                    trace.hints.clear()
                }
            }
            is PlaybookObservation.ExplicitlySaved -> if (result.status == ToolStatus.OK) {
                explicitlySaved += observation.packageName
            }
            null -> Unit
        }
    }

    private fun recordHint(trace: Trace, hint: Hint) {
        trace.consecutiveFailures = 0
        trace.hints += hint
    }

    fun finish(phase: RunPhase, store: AppPlaybookStore, cancelled: Boolean = false): Summary {
        var saved = 0
        var markedStale = 0
        if (phase == RunPhase.COMPLETED && !cancelled) {
            for ((pkg, trace) in traces) {
                if (pkg in explicitlySaved) continue
                val result = runCatching {
                    store.applyRunEvidence(trace.app, trace.bookUpdatedAt, trace.hints.map(Hint::note), trace.needsRecovery)
                }.getOrNull()
                when (result) {
                    AppPlaybookStore.RunUpdate.SAVED -> saved++
                    AppPlaybookStore.RunUpdate.MARKED_STALE -> markedStale++
                    null -> Unit
                }
            }
        }
        traces.clear()
        explicitlySaved.clear()
        return Summary(saved, markedStale)
    }

    companion object {
        private const val FAILURE_THRESHOLD = 2
        private val navigationErrors = setOf(
            "ELEMENT_NOT_FOUND", "STALE_ELEMENT", "STALE_SCREEN", "STALE_NODE", "ELEMENT_DISABLED",
            "ELEMENT_NOT_EDITABLE", "SHORTCUT_UNRESOLVED", "OPEN_TIMEOUT",
        )
        private val tapLabels = mapOf(
            "跳过" to Hint.SKIP, "skip" to Hint.SKIP,
            "首页" to Hint.HOME, "home" to Hint.HOME,
            "发现" to Hint.DISCOVER, "discover" to Hint.DISCOVER, "explore" to Hint.DISCOVER,
            "分类" to Hint.CATEGORIES, "categories" to Hint.CATEGORIES,
            "搜索" to Hint.SEARCH, "search" to Hint.SEARCH,
            "榜单" to Hint.RANKINGS, "rankings" to Hint.RANKINGS,
            "筛选" to Hint.FILTER, "filter" to Hint.FILTER,
        )

        fun tapHint(vararg labels: String?): Hint? = labels.firstNotNullOfOrNull { value ->
            value?.trim(' ')?.lowercase()?.let(tapLabels::get)
        }

        fun navigationFailure(packageName: String?, code: String): PlaybookObservation.NavigationFailed? =
            packageName?.takeIf { code in navigationErrors }?.let { PlaybookObservation.NavigationFailed(it) }
    }
}
