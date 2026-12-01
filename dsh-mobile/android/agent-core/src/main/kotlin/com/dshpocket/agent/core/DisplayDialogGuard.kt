package com.dshpocket.agent.core

/**
 * R17.2: keep system security dialogs reachable by the user.
 *
 * On ROMs such as Xiaomi HyperOS, an online BUILTIN virtual display can grab
 * system security windows (USB install confirmation, permission grants) and
 * route them to the invisible secondary display. Before the user jumps to a
 * sensitive system authorization entry, an idle virtual display must be
 * released; while a task is running the user must stop it first. If a system
 * security package still shows up on the virtual display at runtime, it is
 * surfaced as a yield-to-main handoff. Rurea NEVER auto-clicks or bypasses a
 * system confirmation dialog.
 *
 * Pure Kotlin so the contract is covered by JVM tests in CI.
 */
object DisplayDialogGuard {
    val SYSTEM_SECURITY_PACKAGES = setOf(
        "com.miui.securitycenter",
        "com.miui.packageinstaller",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.vivo.appfilter",
        "com.samsung.android.permissioncontroller",
        "com.coloros.safecenter",
        "com.oplus.securitypermission",
    )

    fun isSystemSecurityPackage(packageName: String?): Boolean {
        if (packageName.isNullOrBlank()) return false
        return SYSTEM_SECURITY_PACKAGES.any { packageName == it || packageName.startsWith("$it.") }
    }

    enum class AuthDecision { PROCEED, RELEASE_IDLE_DISPLAY, STOP_TASK_FIRST }

    /** Decision before opening a system authorization/install/settings entry. */
    fun beforeSystemAuthorization(agentTaskRunning: Boolean, backgroundDisplayActive: Boolean): AuthDecision = when {
        !backgroundDisplayActive -> AuthDecision.PROCEED
        agentTaskRunning -> AuthDecision.STOP_TASK_FIRST
        else -> AuthDecision.RELEASE_IDLE_DISPLAY
    }

    enum class WindowVerdict { NONE, YIELD_TO_MAIN }

    /** A system security window on an active virtual display must yield to main. */
    fun onVirtualDisplayWindow(packageName: String?, displayId: Int): WindowVerdict =
        if (displayId > 0 && isSystemSecurityPackage(packageName)) WindowVerdict.YIELD_TO_MAIN else WindowVerdict.NONE

    const val YIELD_HINT =
        "检测到系统安全/安装/权限弹窗出现在后台副屏。Rurea 绝不会自动点击或绕过系统确认弹窗；请点「我来处理」把弹窗搬到主屏亲自确认，或先停止任务再重试。"
    const val AUTH_RELEASE_HINT =
        "已自动暂停空闲的后台副屏，系统授权/安装弹窗将落在主屏。完成后可重新唤醒副屏。"
    const val AUTH_BLOCK_HINT =
        "当前有 Agent 任务正在使用副屏。请先停止任务，再进行系统授权/更新，避免系统安全弹窗被路由到看不见的副屏。"
}
