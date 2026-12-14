package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** R27.14 第二层：无障碍代点编排的 11 条铁律与失败处理。 */
class R2714AssistedVendorSetupTest {

    private val settingsPackage = "com.android.settings"
    private val ownPackage = "com.dshpocket"

    private fun node(
        id: Long,
        parentId: Long = -1L,
        text: String? = null,
        className: String = "android.widget.TextView",
        viewId: String? = null,
        clickable: Boolean = false,
        checkable: Boolean = false,
        checked: Boolean = false,
        password: Boolean = false,
        visible: Boolean = true,
        enabled: Boolean = true,
        windowId: Int = 1,
        left: Int = 0,
        top: Int = 0,
        right: Int = 100,
        bottom: Int = 50,
        children: List<UiNode> = emptyList(),
    ) = UiNode(
        id = id,
        parentId = parentId,
        packageName = settingsPackage,
        className = className,
        text = text,
        viewIdResourceName = viewId,
        isClickable = clickable,
        isCheckable = checkable,
        isChecked = checked,
        isVisibleToUser = visible,
        isEnabled = enabled,
        isPassword = password,
        windowId = windowId,
        left = left,
        top = top,
        right = right,
        bottom = bottom,
        children = children,
    )

    private fun settingsWindow(root: UiNode?, id: Int = 1, layer: Int = 10) = UiWindow(
        id = id,
        type = AssistedVendorSetup.WINDOW_TYPE_APPLICATION,
        layer = layer,
        isActive = true,
        isFocused = true,
        packageName = settingsPackage,
        root = root,
    )

    private class FakeHost : AssistedSetupHost {
        var windows: List<UiWindow> = emptyList()
        var now = 0L
        var actionClickWorks = true
        var refreshReturnsNull = false
        var launchOk = true
        var developerOn = false
        var usbOn = false
        var wirelessOn = false
        var scrolls = 0
        var gestureClicks = 0
        var actionClicks = 0
        var broughtToFront = 0
        val overlays = mutableListOf<OverlayHint>()
        val clickedIds = mutableListOf<Long>()
        val gestureTargets = mutableListOf<UiNode>()
        var afterClickWindows: List<UiWindow>? = null

        override fun snapshot() = UiSnapshot(windows)
        override fun settingsPackage() = "com.android.settings"
        override fun ownPackage() = "com.dshpocket"
        override fun launch(target: SettingsIntentPlan.SettingsTarget) = launchOk
        override fun beginPairing() = true
        override fun actionClick(target: UiNode): Boolean {
            if (!actionClickWorks) return false
            actionClicks += 1
            clickedIds.add(target.id)
            afterClickWindows?.let { windows = it }
            return true
        }

        override fun gestureClick(target: UiNode): Boolean {
            gestureClicks += 1
            gestureTargets.add(target)
            clickedIds.add(target.id)
            return true
        }

        override fun scrollForward(target: UiNode): Boolean {
            scrolls += 1
            return true
        }

        override fun refresh(target: UiNode): UiNode? = if (refreshReturnsNull) null else target
        override fun developerOptionsEnabled() = developerOn
        override fun usbDebuggingEnabled() = usbOn
        override fun wirelessDebuggingEnabled() = wirelessOn
        override fun overlay(hint: OverlayHint) {
            overlays.add(hint)
        }

        override fun bringOwnAppToFront() {
            broughtToFront += 1
        }

        override fun nowMs() = now
        override fun sleepMs(ms: Long) {
            now += ms
        }
    }

    // ── 铁律 1 / 2 ────────────────────────────────────────────

    @Test
    fun onlyTheResolvedSettingsPackageCounts() {
        val window = settingsWindow(node(1))
        assertTrue(AssistedVendorSetup.isSettingsWindow(window, settingsPackage))
        assertFalse(AssistedVendorSetup.isSettingsWindow(window, "com.miui.securitycenter"))
        assertFalse(AssistedVendorSetup.isSettingsWindow(window, null))
    }

    @Test
    fun topWindowMustBeActiveFocusedApplication() {
        val settings = settingsWindow(node(1), id = 1, layer = 10)
        val systemUi = UiWindow(2, 1, 99, isActive = true, isFocused = false, packageName = "com.android.systemui")
        assertEquals(1, AssistedVendorSetup.topWindow(listOf(settings, systemUi))?.id)

        val inactive = settings.copy(isActive = false)
        assertNull(AssistedVendorSetup.topWindow(listOf(inactive)))
        val notApplication = settings.copy(type = 2)
        assertNull(AssistedVendorSetup.topWindow(listOf(notApplication)))
    }

    // ── 铁律 3 ────────────────────────────────────────────────

    @Test
    fun modalAndPasswordNodesBlockTheWholePage() {
        val dialog = node(1, children = listOf(node(2, parentId = 1, viewId = "android:id/alertTitle", text = "允许 USB 调试吗")))
        assertTrue(AssistedVendorSetup.pageBlocked(dialog))

        val password = node(1, children = listOf(node(2, parentId = 1, password = true)))
        assertTrue(AssistedVendorSetup.pageBlocked(password))

        val lockPattern = node(1, children = listOf(node(2, parentId = 1, viewId = "com.android.settings:id/lockPatternView")))
        assertTrue(AssistedVendorSetup.pageBlocked(lockPattern))

        val clean = node(1, children = listOf(node(2, parentId = 1, text = "版本号")))
        assertFalse(AssistedVendorSetup.pageBlocked(clean))
        assertTrue(AssistedVendorSetup.pageBlocked(null))
    }

    // ── 铁律 4 ────────────────────────────────────────────────

    @Test
    fun foreignAppOnTopFails() {
        val other = UiWindow(3, 1, 20, isActive = true, isFocused = true, packageName = "com.tencent.mm")
        assertTrue(AssistedVendorSetup.foreignAppOnTop(listOf(other), settingsPackage, ownPackage, sawSettings = false))
        assertTrue(AssistedVendorSetup.foreignAppOnTop(listOf(other), settingsPackage, ownPackage, sawSettings = true))

        val own = other.copy(packageName = ownPackage)
        // 还没见过设置时，自己在前台不算别的 App
        assertFalse(AssistedVendorSetup.foreignAppOnTop(listOf(own), settingsPackage, ownPackage, sawSettings = false))
        // 见过设置之后再切回自己也不行
        assertTrue(AssistedVendorSetup.foreignAppOnTop(listOf(own), settingsPackage, ownPackage, sawSettings = true))

        val systemUi = other.copy(packageName = "com.android.systemui")
        assertFalse(AssistedVendorSetup.foreignAppOnTop(listOf(systemUi), settingsPackage, ownPackage, sawSettings = true))
    }

    // ── 铁律 5 / 6 / 7 ────────────────────────────────────────

    @Test
    fun clickableAncestorIsFoundWithinThreeLevels() {
        // 标签 → 中间层 → 可点行：两层之内找得到
        val row = node(
            1,
            clickable = true,
            children = listOf(node(2, parentId = 1, children = listOf(node(3, parentId = 2, text = "版本号")))),
        )
        val root = node(0, children = listOf(row))
        val parents = AssistedVendorSetup.parentMap(root)
        val label = AssistedVendorSetup.flatten(root).first { it.id == 3L }
        assertEquals(1L, AssistedVendorSetup.findClickableAncestor(label, parents)?.id)

        // 可点祖先不能是开关（isCheckable 的不算）
        val switchRow = node(10, clickable = true, checkable = true)
        val parents2 = AssistedVendorSetup.parentMap(node(0, children = listOf(switchRow)))
        assertNull(AssistedVendorSetup.findClickableAncestor(switchRow, parents2))

        // 第四层之外的可点祖先不认
        val deepRow = node(
            20,
            clickable = true,
            children = listOf(
                node(21, parentId = 20, children = listOf(
                    node(22, parentId = 21, children = listOf(
                        node(23, parentId = 22, children = listOf(node(24, parentId = 23, text = "版本号"))),
                    )),
                )),
            ),
        )
        val deepRoot = node(0, children = listOf(deepRow))
        val deepParents = AssistedVendorSetup.parentMap(deepRoot)
        val deepLabel = AssistedVendorSetup.flatten(deepRoot).first { it.id == 24L }
        assertNull(AssistedVendorSetup.findClickableAncestor(deepLabel, deepParents))
    }

    @Test
    fun offSwitchIsMatchedThroughItsParentSubtree() {
        val label = node(2, parentId = 1, text = "无线调试")
        val switch = node(
            1,
            className = "android.widget.Switch",
            checkable = true,
            checked = false,
            children = listOf(label),
        )
        val root = node(0, children = listOf(switch))
        val parents = AssistedVendorSetup.parentMap(root)
        val off = AssistedVendorSetup.offSwitches(root)
        assertEquals(1, off.size)
        assertTrue(AssistedVendorSetup.switchMatchesLabels(off.first(), parents, listOf("无线调试")))

        // 已经打开的开关不算
        val on = switch.copy(isChecked = true)
        assertTrue(AssistedVendorSetup.offSwitches(node(0, children = listOf(on))).isEmpty())
    }

    @Test
    fun ambiguousCandidatesAreNeverClicked() {
        val first = node(1, text = "版本号", clickable = true)
        val second = node(2, text = "版本号", clickable = true)
        assertNull(AssistedVendorSetup.unambiguous(listOf(first, second)))
        assertEquals(1L, AssistedVendorSetup.unambiguous(listOf(first))?.id)
        // 同一个节点出现两次不算歧义
        assertEquals(1L, AssistedVendorSetup.unambiguous(listOf(first, first))?.id)
    }

    // ── 铁律 8 ────────────────────────────────────────────────

    @Test
    fun revalidateRejectsStaleNodes() {
        val root = node(0, left = 0, top = 0, right = 400, bottom = 800)
        val target = node(1, parentId = 0, left = 10, top = 10, right = 110, bottom = 60)
        assertTrue(AssistedVendorSetup.revalidate(target, target, windowId = 1, root = root))
        assertFalse(AssistedVendorSetup.revalidate(null, target, 1, root))
        assertFalse(AssistedVendorSetup.revalidate(target.copy(isVisibleToUser = false), target, 1, root))
        assertFalse(AssistedVendorSetup.revalidate(target.copy(isEnabled = false), target, 1, root))
        assertFalse(AssistedVendorSetup.revalidate(target.copy(windowId = 2), target, 1, root))
        // 宽高不足 2
        assertFalse(
            AssistedVendorSetup.revalidate(target.copy(left = 10, right = 11, top = 10, bottom = 11), target, 1, root),
        )
        // 矩形完全在根窗口之外
        assertFalse(
            AssistedVendorSetup.revalidate(target.copy(left = 900, right = 1000), target, 1, root),
        )
        // 只露出 1px：相交但没法点，手势点下去会落在别处
        assertFalse(
            AssistedVendorSetup.revalidate(target.copy(top = 799, bottom = 850), target, 1, root),
        )
        // 刷新回来的是另一行（同路径、不同文案）或状态已变：不是找到它时的那个控件
        assertFalse(AssistedVendorSetup.revalidate(target.copy(text = "关于本机"), target, 1, root))
        assertFalse(AssistedVendorSetup.revalidate(target.copy(isChecked = true), target, 1, root))
        assertFalse(AssistedVendorSetup.revalidate(target.copy(isPassword = true), target, 1, root))
    }

    // ── 铁律 9 / 10 / 11 + 失败处理 ───────────────────────────

    @Test
    fun scrollingToTheBottomGivesUpInsteadOfWaitingForTimeout() {
        val host = FakeHost()
        val root = node(0, children = listOf(node(1, parentId = 0, text = "关于本机")))
        host.windows = listOf(settingsWindow(root))
        val runner = AssistedSetupRunner(host)
        val outcome = runner.run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Failed(AssistedVendorSetup.AssistedFailure.NOT_FOUND), outcome)
        assertEquals(AssistedVendorSetup.IDLE_SCROLLS_BEFORE_GIVE_UP, host.scrolls)
        // 失败且还停在系统设置里：把 Rurea 叫回前台
        assertEquals(1, host.broughtToFront)
        assertTrue(host.overlays.contains(OverlayHint.WORKING))
        assertEquals(OverlayHint.NONE, host.overlays.last())
    }

    @Test
    fun blockedPageStopsAndOnlyAsksTheUser() {
        val host = FakeHost()
        val dialog = node(0, children = listOf(node(1, parentId = 0, viewId = "android:id/button1", text = "允许")))
        host.windows = listOf(settingsWindow(dialog))
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Failed(AssistedVendorSetup.AssistedFailure.BLOCKED), outcome)
        assertTrue(host.overlays.contains(OverlayHint.CONFIRM))
        assertEquals(0, host.actionClicks)
        assertEquals(0, host.gestureClicks)
        assertEquals(1, host.broughtToFront)
    }

    @Test
    fun switchIsClickedAfterTheStabilityWindowAndVerified() {
        val host = FakeHost()
        val label = node(2, parentId = 1, text = "USB 调试")
        val switch = node(
            1,
            className = "android.widget.Switch",
            checkable = true,
            checked = false,
            children = listOf(label),
        )
        host.windows = listOf(settingsWindow(node(0, children = listOf(switch))))
        host.usbOn = true
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Done, outcome)
        assertEquals(1, host.actionClicks)
        // 稳定期必须真的等过
        assertTrue(host.now >= AssistedVendorSetup.STABLE_MS)
        assertEquals(0, host.broughtToFront)
    }

    @Test
    fun gestureIsTheFallbackWhenActionClickIsNotExposed() {
        val host = FakeHost()
        host.actionClickWorks = false
        val label = node(2, parentId = 1, text = "USB 调试")
        val switch = node(
            1,
            className = "android.widget.Switch",
            checkable = true,
            checked = false,
            children = listOf(label),
        )
        host.windows = listOf(settingsWindow(node(0, children = listOf(switch))))
        host.usbOn = true
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Done, outcome)
        assertEquals(0, host.actionClicks)
        assertEquals(1, host.gestureClicks)
    }

    @Test
    fun pairingEntryNeedsTwoConsecutiveSightings() {
        val host = FakeHost()
        val row = node(1, parentId = 0, text = "使用配对码配对设备", clickable = true)
        host.windows = listOf(settingsWindow(node(0, children = listOf(row))))
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needPairingCode = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Done, outcome)
        assertTrue(host.now >= AssistedVendorSetup.STABLE_MS)
        assertEquals(listOf(1L), host.clickedIds)
    }

    @Test
    fun unknownRouteGoesStraightToManual() {
        val host = FakeHost()
        host.windows = listOf(settingsWindow(node(0)))
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needDeveloperOptions = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.NeedsManual, outcome)
        assertEquals(0, host.actionClicks)
        assertEquals(0, host.broughtToFront)
    }

    @Test
    fun refreshFailureKeepsThePageUntouched() {
        val host = FakeHost()
        host.refreshReturnsNull = true
        val label = node(2, parentId = 1, text = "USB 调试")
        val switch = node(
            1,
            className = "android.widget.Switch",
            checkable = true,
            checked = false,
            children = listOf(label),
        )
        host.windows = listOf(settingsWindow(node(0, children = listOf(switch))))
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        // 一直重校验不过 → 翻到底 → 放弃
        assertEquals(AssistedVendorSetup.AssistedOutcome.Failed(AssistedVendorSetup.AssistedFailure.NOT_FOUND), outcome)
        assertEquals(0, host.actionClicks)
        assertEquals(0, host.gestureClicks)
    }

    @Test
    fun versionRowIsTappedUntilDeveloperOptionsTurnOn() {
        val host = FakeHost()
        val row = node(1, parentId = 0, text = "版本号", clickable = true)
        host.windows = listOf(settingsWindow(node(0, children = listOf(row))))
        val route = DeveloperOptionsRoute(
            start = RouteStart.ABOUT_PHONE,
            intermediateLabel = null,
            targetLabels = listOf("版本号"),
            action = RouteAction.TAP_VERSION,
            wirelessLayout = WirelessLayout.STANDARD,
            maxTaps = 3,
        )
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needDeveloperOptions = true),
            route = route,
        )
        // 三次都没打开 → 记 REFUSED
        assertEquals(AssistedVendorSetup.AssistedOutcome.Failed(AssistedVendorSetup.AssistedFailure.REFUSED), outcome)
        assertEquals(3, host.actionClicks)
    }

    @Test
    fun boundariesAreLocked() {
        assertEquals(4, VendorSetupBoundaries.NOT_DONE.size)
        assertTrue(VendorSetupBoundaries.NOT_DONE.any { it.contains("不代点系统安全确认弹窗") })
        assertTrue(VendorSetupBoundaries.NOT_DONE.any { it.contains("不碰密码输入框") })
        assertTrue(VendorSetupBoundaries.MODAL_IDS.contains("alertTitle"))
        assertTrue(VendorSetupBoundaries.MODAL_IDS.contains("button1"))
        assertTrue(VendorSetupBoundaries.MODAL_IDS.contains("password_entry"))
        assertNotNull(AssistedVendorSetup.MODAL_IDS)
    }

    // ── 复审补的用例：铁律 3 / 8 的漏洞 ──────────────────────

    @Test
    fun pageBlockedScansTheWholeTreeBeyondTheNodeCap() {
        // 第 401 个节点之后才出现密码框 / 确认框标题：MAX_NODES 只限制找目标，不限制安全检查。
        val filler = (1L..450L).map { id -> node(id, parentId = 0, text = "行 $id") }
        val password = node(451, parentId = 0, password = true)
        val dialogTitle = node(452, parentId = 0, viewId = "android:id/alertTitle", text = "允许 USB 调试吗")
        assertTrue(AssistedVendorSetup.pageBlocked(node(0, children = filler + password)))
        assertTrue(AssistedVendorSetup.pageBlocked(node(0, children = filler + dialogTitle)))
        assertFalse(AssistedVendorSetup.pageBlocked(node(0, children = filler)))
        // 找目标的范围仍然受上限约束
        assertEquals(AssistedVendorSetup.MAX_NODES, AssistedVendorSetup.flatten(node(0, children = filler)).size)
    }

    @Test
    fun systemConfirmationDialogIsBlockedInsteadOfPolledUntilTimeout() {
        val host = FakeHost()
        val settingsBehind = settingsWindow(node(0, children = listOf(node(1, parentId = 0, text = "USB 调试"))), layer = 10)
            .copy(isFocused = false)
        val systemDialog = UiWindow(
            id = 9,
            type = AssistedVendorSetup.WINDOW_TYPE_APPLICATION,
            layer = 30,
            isActive = true,
            isFocused = true,
            packageName = "android",
            root = node(2, text = "允许 USB 调试吗？"),
        )
        host.windows = listOf(settingsBehind, systemDialog)
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Failed(AssistedVendorSetup.AssistedFailure.BLOCKED), outcome)
        assertTrue(host.overlays.contains(OverlayHint.CONFIRM))
        assertEquals(0, host.actionClicks)
        assertEquals(0, host.gestureClicks)
        // 不是干等到 60 秒超时才放弃
        assertTrue(host.now < AssistedVendorSetup.TOTAL_TIMEOUT_MS)
    }

    @Test
    fun systemDialogAppearingAfterTheClickIsReportedAsBlocked() {
        val host = FakeHost()
        val label = node(2, parentId = 1, text = "USB 调试")
        val switch = node(1, className = "android.widget.Switch", checkable = true, checked = false, children = listOf(label))
        host.windows = listOf(settingsWindow(node(0, children = listOf(switch))))
        host.usbOn = false
        host.afterClickWindows = listOf(
            UiWindow(9, AssistedVendorSetup.WINDOW_TYPE_APPLICATION, 30, isActive = true, isFocused = true, packageName = "android"),
        )
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        // 点到了，但系统弹出确认框在等用户：必须说 BLOCKED，不能说「系统没接受」
        assertEquals(AssistedVendorSetup.AssistedOutcome.Failed(AssistedVendorSetup.AssistedFailure.BLOCKED), outcome)
        assertEquals(1, host.actionClicks)
        assertTrue(host.overlays.contains(OverlayHint.CONFIRM))
    }

    @Test
    fun onlyApplicationWindowsFromSystemPackagesCountAsSystemDialogs() {
        val settings = settingsWindow(node(0), layer = 10)
        val systemDialog = UiWindow(5, AssistedVendorSetup.WINDOW_TYPE_APPLICATION, 99, isActive = true, isFocused = true, packageName = "com.android.systemui")
        assertTrue(AssistedVendorSetup.systemWindowOnTop(systemDialog, settingsPackage))
        assertTrue(AssistedVendorSetup.systemWindowOnTop(systemDialog.copy(packageName = "android"), settingsPackage))
        assertFalse(AssistedVendorSetup.systemWindowOnTop(AssistedVendorSetup.topWindow(listOf(settings)), settingsPackage))
        assertFalse(AssistedVendorSetup.systemWindowOnTop(null, settingsPackage))
        // 设置包本身永远不会被当成「别的系统窗口」
        assertFalse(AssistedVendorSetup.systemWindowOnTop(systemDialog.copy(packageName = settingsPackage), settingsPackage))
        // 设置包解析不到时：系统窗口压在上面同样按 BLOCKED 处理（宁可不点）
        assertTrue(AssistedVendorSetup.systemWindowOnTop(systemDialog, null))
    }

    @Test
    fun gestureFallbackTapsInsideTheVisiblePartOfTheRow() {
        val host = FakeHost()
        host.actionClickWorks = false
        val label = node(2, parentId = 1, text = "USB 调试")
        val switch = node(
            1,
            className = "android.widget.Switch",
            checkable = true,
            checked = false,
            left = 300,
            top = 780,
            right = 380,
            bottom = 860,
            children = listOf(label),
        )
        val root = node(0, left = 0, top = 0, right = 400, bottom = 800, children = listOf(switch))
        host.windows = listOf(settingsWindow(root))
        host.usbOn = true
        val outcome = AssistedSetupRunner(host).run(
            AssistedVendorSetup.AssistedPlan(needUsbDebugging = true),
            route = null,
        )
        assertEquals(AssistedVendorSetup.AssistedOutcome.Done, outcome)
        assertEquals(1, host.gestureTargets.size)
        val tapped = host.gestureTargets.single()
        // 开关有一半在窗口外（bottom 860 > 窗口 800）：手势点落在可见交集 (780..800) 的中心，不是屏幕外的 820
        assertEquals(790, tapped.centerY)
        assertTrue(tapped.top >= 0 && tapped.bottom <= 800)
    }}
