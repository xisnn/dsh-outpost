package com.dshpocket.agent.core

/**
 * R27.14 明确不做的边界。
 *
 * 这些不是「以后再做」，是**永远不做**：代点一旦越过这条线，用户就不再是唯一决定者。
 * 写在代码里，是为了让后来的人改不动它 —— 也有测试锁这份清单。
 */
object VendorSetupBoundaries {

    val NOT_DONE: List<String> = listOf(
        "不代点系统安全确认弹窗（「允许 USB 调试吗」「允许在此网络上使用无线调试吗」）—— 检测到就只提示用户",
        "不碰密码输入框（模态 / 密码资源名整页排除）",
        "不替用户启动任何第三方提权框架、不代点 su 授权框",
        "不代开通知监听、不申请悬浮窗权限（提示浮层跟着无障碍服务走）",
    )

    /** 确认弹窗与密码框的资源名：命中即整页不可操作。 */
    val MODAL_IDS: Set<String> get() = AssistedVendorSetup.MODAL_IDS
}
