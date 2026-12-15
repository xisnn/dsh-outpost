package com.dshpocket.agent.core

/**
 * R27.14 第二层：无障碍代点编排的**判定部分**。
 *
 * 这里没有一行 Android 框架调用：树、窗口、点击、滚动都通过 [AssistedSetupHost] 注入，
 * 所以每一条铁律都能在 JVM 单测里单独验。执行体在 [AssistedSetupRunner]。
 *
 * ## 鲁棒性铁律（缺一条就是点错风险）
 *  1. 只认系统设置包      —— 窗口 packageName 必须等于 resolveActivity(ACTION_SETTINGS) 的包
 *  2. 窗口选最上层        —— filter { isActive || isFocused }.maxByOrNull { layer }，
 *                            且必须 TYPE_APPLICATION && isActive && isFocused
 *  3. 排除模态 / 密码框   —— isPassword 或 viewIdResourceName 命中 [MODAL_IDS] → 整页不可操作；
 *                            这条安全检查扫整棵树，不受 [MAX_NODES] 限制；
 *                            设置包之外由系统进程（android / SystemUI）弹的确认框同样 BLOCKED
 *  4. 其他 App 出现即失败 —— 包名既不是设置、也不是 android / com.android.systemui，
 *                            且（见过设置后 或 不是 Rurea 自己）
 *  5. 找可点祖先          —— 标签节点向上找 3 层内第一个 isClickable && !isCheckable 的祖先
 *  6. 找关着的开关        —— isCheckable && !isChecked && className.endsWith("Switch")，
 *                            标签匹配自己或父节点子树（12 层 BFS）内
 *  7. 有歧义就不动        —— distinct().take(2).singleOrNull()，找到两个候选就放弃
 *  8. 点击前重新校验      —— refresh() && isVisibleToUser && isEnabled && 不是密码框 && windowId 匹配
 *                            && 还是找到它时的那个控件（同类 / 同文案 / 同勾选状态）
 *                            && 与根窗口的可见交集宽高 ≥ 2（手势只点这块可见区的中心）
 *  9. 开关稳定期          —— 同一开关同一 windowId 连续两次相同才点（1.2s）
 * 10. 配对入口稳定期      —— 配对行连续两次可见才点
 * 11. 翻到底就放弃        —— 最多滚 6 / 10 次；空转 4 次就返回失败交回手动，不干等超时
 *
 * ## 明确不做的（边界）
 * - **不代点系统安全确认弹窗**（「允许 USB 调试吗」「允许在此网络上使用无线调试吗」）——
 *   检测到模态框只提示用户，由 [AssistedSetupRunner] 返回 BLOCKED；
 *   AOSP 的确认框由系统进程弹出（包名 android，不是设置包），同样只提示、不干等超时；
 * - **不碰密码输入框** —— [MODAL_IDS] 整页排除；
 * - 不替用户启动 Shizuku、不代点 su 授权框；
 * - 不代开通知监听、不申请悬浮窗权限（提示浮层跟着无障碍服务走）。
 */
object AssistedVendorSetup {

    /** 窗口轮询间隔 */
    const val WINDOW_POLL_MS = 350L

    /** 点完之后的观察间隔 */
    const val AFTER_CLICK_MS = 200L

    /** 滚动之后的观察间隔 */
    const val AFTER_SCROLL_MS = 600L

    /** 单页最多处理的节点数 */
    const val MAX_NODES = 400

    /** 整个代点过程的总超时 */
    const val TOTAL_TIMEOUT_MS = 60_000L

    /** 开关 / 配对入口稳定期 */
    const val STABLE_MS = 1_200L

    /** 开发者选项页的滚动上限 */
    const val MAX_SCROLL_DEVELOPER = 6

    /** 其他页的滚动上限 */
    const val MAX_SCROLL_OTHER = 10

    /** 连续空转多少次就放弃 */
    const val IDLE_SCROLLS_BEFORE_GIVE_UP = 4

    /** 标签匹配的子树深度 */
    const val LABEL_SEARCH_DEPTH = 12

    /** 可点祖先最多向上找几层 */
    const val CLICKABLE_ANCESTOR_DEPTH = 3

    /** 手势兜底点击的按住时长 */
    const val GESTURE_HOLD_MS = 50L

    /** TYPE_APPLICATION */
    const val WINDOW_TYPE_APPLICATION = 1

    /** 模态 / 密码框的资源名：出现即整页不可操作。 */
    val MODAL_IDS: Set<String> = setOf(
        "alertTitle",
        "button1",
        "button2",
        "password_entry",
        "pinEntry",
        "lockPattern",
        "lockPatternView",
        "lock_password",
    )

    /** 不算「别的 App」的系统包。 */
    val SYSTEM_PACKAGES: Set<String> = setOf("android", "com.android.systemui")

    enum class AssistedFailure {
        /** 系统弹出了确认框 / 密码框，需要用户自己点 */
        BLOCKED,

        /** 翻到底也没找到 */
        NOT_FOUND,

        /** 匹配到多个，不敢点 */
        AMBIGUOUS,

        /** 切到了别的应用 */
        OTHER_APP,

        /** 系统没有接受这次修改 */
        REFUSED,

        /** 开关被系统拨回去了 */
        TURNED_BACK,
    }

    sealed interface AssistedOutcome {
        /** 这一步已经代点成功 */
        object Done : AssistedOutcome

        /** 这一步交给用户手动完成（代点失败后剩下的步骤全走手动） */
        object NeedsManual : AssistedOutcome

        data class Failed(val reason: AssistedFailure) : AssistedOutcome
    }

    /** 要代点哪几步。 */
    data class AssistedPlan(
        val needDeveloperOptions: Boolean = false,
        val needUsbDebugging: Boolean = false,
        val needWirelessDebugging: Boolean = false,
        val needPairingCode: Boolean = false,
    )

    // ── 铁律 1 / 2 ────────────────────────────────────────────

    /** 铁律 1：只认系统设置包名（由 resolveActivity(ACTION_SETTINGS) 得到，不硬编码）。 */
    fun isSettingsWindow(window: UiWindow, settingsPackage: String?): Boolean =
        settingsPackage != null && window.packageName == settingsPackage

    /**
     * 铁律 2：窗口选最上层。
     * 只在 TYPE_APPLICATION && isActive && isFocused 的窗口里取 layer 最大；
     * 系统界面浮层（通知栏等）盖在上面时不因此瞎掉 —— 「别的 App」由铁律 4 单独判。
     */
    fun topWindow(windows: List<UiWindow>): UiWindow? = windows
        .filter { it.type == WINDOW_TYPE_APPLICATION && it.isActive && it.isFocused }
        .maxByOrNull { it.layer }

    // ── 铁律 4 ────────────────────────────────────────────────

    /**
     * 铁律 4：其他 App 出现即失败。
     * 包名既不是设置、也不是 android / com.android.systemui，
     * 且（见过设置后 或 不是 Rurea 自己）。
     */
    fun foreignAppOnTop(
        windows: List<UiWindow>,
        settingsPackage: String?,
        ownPackage: String,
        sawSettings: Boolean,
    ): Boolean {
        val top = windows.filter { it.isActive || it.isFocused }.maxByOrNull { it.layer } ?: return false
        val packageName = top.packageName ?: return false
        if (packageName == settingsPackage || packageName in SYSTEM_PACKAGES) return false
        return sawSettings || packageName != ownPackage
    }

    // ── 铁律 3 ────────────────────────────────────────────────

    /** 铁律 3：模态框 / 密码框 → 整页不可操作。扫整棵树，不受 [MAX_NODES] 限制。 */
    fun pageBlocked(root: UiNode?): Boolean {
        if (root == null) return true
        return walkAll(root).any { node -> node.isPassword || isModalResource(node) }
    }

    /**
     * 铁律 3 的另一半：系统进程（android / SystemUI）自己的窗口压在设置上面。
     * 「允许 USB 调试吗」「允许在此网络上使用无线调试吗」就是系统进程弹的，包名不是设置；
     * 这时不代点、也不干等超时，直接按 BLOCKED 交回用户。
     */
    fun systemWindowOnTop(window: UiWindow?, settingsPackage: String?): Boolean {
        val packageName = window?.packageName ?: return false
        return packageName in SYSTEM_PACKAGES && packageName != settingsPackage
    }

    private fun isModalResource(node: UiNode): Boolean =
        node.viewIdResourceName?.substringAfterLast('/') in MODAL_IDS

    /** 不设节点上限的先序遍历：只给安全检查用，找目标仍走 [flatten]。 */
    private fun walkAll(root: UiNode): Sequence<UiNode> = sequence {
        yield(root)
        for (child in root.children) yieldAll(walkAll(child))
    }

    // ── 铁律 5 ────────────────────────────────────────────────

    /** 铁律 5：标签节点向上找 3 层内第一个 isClickable && !isCheckable 的祖先。 */
    fun findClickableAncestor(node: UiNode, parents: Map<Long, UiNode>): UiNode? {
        var current = node
        repeat(CLICKABLE_ANCESTOR_DEPTH) {
            if (current.isClickable && !current.isCheckable) return current
            // parents 是「子节点 id → 父节点」，所以查的是自己的 id。
            current = parents[current.id] ?: return null
        }
        return if (current.isClickable && !current.isCheckable) current else null
    }

    // ── 铁律 6 ────────────────────────────────────────────────

    /** 铁律 6：关着的开关（isCheckable && !isChecked && className 以 Switch 结尾）。 */
    fun offSwitches(root: UiNode?): List<UiNode> {
        if (root == null) return emptyList()
        return flatten(root).filter { node ->
            node.isCheckable && !node.isChecked && node.className.endsWith("Switch")
        }
    }

    /** 铁律 6：标签匹配自己或父节点子树（12 层 BFS）内。 */
    fun switchMatchesLabels(
        switch: UiNode,
        parents: Map<Long, UiNode>,
        labels: List<String>,
    ): Boolean {
        val scopes = listOfNotNull(switch, parents[switch.parentId])
        return scopes.any { scope ->
            subtreeTexts(scope).any { text -> labels.any { label -> text.contains(label, ignoreCase = true) } }
        }
    }

    // ── 铁律 7 ────────────────────────────────────────────────

    /** 铁律 7：distinct().take(2).singleOrNull() —— 找到两个候选就放弃。 */
    fun unambiguous(candidates: List<UiNode>): UiNode? = candidates.distinctBy { it.id }.take(2).singleOrNull()

    // ── 铁律 8 ────────────────────────────────────────────────

    /** 铁律 8：点击前重新校验（含「还是找到它时的那个控件」与「可见交集 ≥ 2px」）。 */
    fun revalidate(refreshed: UiNode?, node: UiNode, windowId: Int, root: UiNode?): Boolean {
        if (refreshed == null) return false
        if (!refreshed.isVisibleToUser || !refreshed.isEnabled || refreshed.isPassword) return false
        if (refreshed.windowId != windowId || node.windowId != windowId) return false
        if (root == null) return false
        if (!sameTarget(refreshed, node)) return false
        if (refreshed.right - refreshed.left < 2 || refreshed.bottom - refreshed.top < 2) return false
        val visible = clipToWindow(refreshed, root)
        return visible.right - visible.left >= 2 && visible.bottom - visible.top >= 2
    }

    /**
     * 点之前它还得是找到它时的那个控件。
     * 节点 id 是「从窗口根出发的路径」，不是控件身份：列表滚动后同一条路径上可能是别的行。
     */
    fun sameTarget(refreshed: UiNode, node: UiNode): Boolean =
        refreshed.className == node.className &&
            refreshed.text == node.text &&
            refreshed.contentDescription == node.contentDescription &&
            refreshed.isCheckable == node.isCheckable &&
            refreshed.isChecked == node.isChecked &&
            refreshed.isPassword == node.isPassword

    /** 节点与根窗口的可见交集：手势兜底只点这块区域的中心，不点屏幕外的那一半。 */
    fun clipToWindow(node: UiNode, root: UiNode): UiNode = node.copy(
        left = maxOf(node.left, root.left),
        top = maxOf(node.top, root.top),
        right = minOf(node.right, root.right),
        bottom = minOf(node.bottom, root.bottom),
    )

    // ── 树工具 ────────────────────────────────────────────────

    /** 广度优先展开，最多 [MAX_NODES] 个节点。 */
    fun flatten(root: UiNode?): List<UiNode> {
        if (root == null) return emptyList()
        val out = ArrayList<UiNode>()
        val queue = ArrayDeque<UiNode>()
        queue.add(root)
        while (queue.isNotEmpty() && out.size < MAX_NODES) {
            val node = queue.removeFirst()
            out.add(node)
            node.children.forEach { queue.add(it) }
        }
        return out
    }

    fun parentMap(root: UiNode?): Map<Long, UiNode> {
        if (root == null) return emptyMap()
        val out = HashMap<Long, UiNode>()
        flatten(root).forEach { node -> node.children.forEach { child -> out[child.id] = node } }
        return out
    }

    /** 子树里的所有文字（text 优先，其次 contentDescription）。 */
    fun subtreeTexts(root: UiNode?, maxDepth: Int = LABEL_SEARCH_DEPTH): List<String> {
        if (root == null) return emptyList()
        val out = ArrayList<String>()
        val queue = ArrayDeque<Pair<UiNode, Int>>()
        queue.add(root to 0)
        var seen = 0
        while (queue.isNotEmpty() && seen < MAX_NODES) {
            val (node, depth) = queue.removeFirst()
            seen += 1
            node.text?.takeIf { it.isNotBlank() }?.let { out.add(it) }
            node.contentDescription?.takeIf { it.isNotBlank() }?.let { out.add(it) }
            if (depth < maxDepth) node.children.forEach { queue.add(it to depth + 1) }
        }
        return out
    }

    /** 按文字找一行（不区分大小写的包含匹配）。 */
    fun findByLabels(root: UiNode?, labels: List<String>): List<UiNode> {
        if (root == null) return emptyList()
        return flatten(root).filter { node ->
            val text = node.text ?: node.contentDescription ?: return@filter false
            labels.any { label -> text.contains(label, ignoreCase = true) }
        }
    }
}
