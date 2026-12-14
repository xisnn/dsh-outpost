package com.dshpocket.agent.core

/**
 * R27.14 第三层：直接写系统设置。
 *
 * - 检测：`development_settings_enabled`；无线调试按名字读**未公开 key** `adb_wifi_enabled`；
 *   USB 调试 `adb_enabled`。
 * - 写无线调试需要 `WRITE_SECURE_SETTINGS`，App 自己申请不到，只能靠电脑侧 `pm grant` ——
 *   UI 上必须给出明确的「用电脑执行这一条命令」引导（[grantCommand]）。
 * - **写完要 settle 观察 3 秒**：系统可能立刻拨回 0 并弹框问用户。被拨回就停下并记原因，
 *   **不再反复写**（每写一次系统就弹一次框）。退避 10s · 2^(n-1) 封顶 5 分钟，最多写 3 次。
 * - 拿到该权限后还能写无障碍列表、电池白名单；**解除配对时必须全部收回**（[revokeAll]），
 *   收不回要如实报出来（[WriteResult.permissionRevoked]），不能当成已经收回。
 * - 「去掉再加回」让系统重新绑定：先 without 去掉，等 gap，重读列表再 with 加回；
 *   加回失败把原列表写回（宁可回到「有却没绑定」，也不让 Rurea 从列表里消失）。
 * - exec 服务拿不到退出码，命令要带退出码标记：`$command 2>&1; echo $EXIT_MARK$?`。
 */
object SystemSettingsAutoWrite {

    const val KEY_DEVELOPER = "development_settings_enabled"
    const val KEY_USB = "adb_enabled"
    const val KEY_WIRELESS = "adb_wifi_enabled"

    const val PERMISSION = "android.permission.WRITE_SECURE_SETTINGS"

    /** 写完之后的 settle 观察窗口 */
    const val SETTLE_OBSERVE_MS = 3_000L

    /** 观察期内的读间隔 */
    const val OBSERVE_POLL_MS = 200L

    /** 退避基数 */
    const val BACKOFF_BASE_MS = 10_000L

    /** 退避封顶 5 分钟 */
    const val BACKOFF_CAP_MS = 300_000L

    /** 最多写几次 */
    const val MAX_WRITES = 3

    /** exec 退出码标记 */
    const val EXIT_MARK = "__RUREA_EXIT__"

    /** 「去掉再加回」中间等多久 */
    const val REBIND_GAP_MS = 1_500L

    enum class WriteStatus {
        /** 已经开着，什么都没写 */
        ALREADY_ON,

        /** 写成功 */
        WRITTEN,

        /** 没有写系统设置的授权 —— UI 给「用电脑执行这一条命令」 */
        NO_PERMISSION,

        /** 被系统拨回 0：停下并记原因，不再反复写 */
        REVERTED,

        /** 写了但系统没接受 */
        REFUSED,
    }

    data class WriteResult(
        val status: WriteStatus,
        val writes: Int = 0,
        val reason: String? = null,
        val permissionBorrowed: Boolean = false,
        val permissionRevoked: Boolean = false,
    )

    /** 借权限的结果：三种情况必须分得清。 */
    enum class GrantOutcome { GRANTED, NOT_GRANTED, SYSTEM_REFUSED }

    fun grantOutcome(exitCode: Int?, canWriteAfter: Boolean): GrantOutcome = when {
        exitCode == null || exitCode != 0 -> GrantOutcome.NOT_GRANTED
        !canWriteAfter -> GrantOutcome.SYSTEM_REFUSED
        else -> GrantOutcome.GRANTED
    }

    /** UI 引导里展示的那一条命令。 */
    fun grantCommand(packageName: String): String = "adb shell pm grant $packageName $PERMISSION"

    /** 借来的权限：授权 + 电池白名单。 */
    fun grantCommands(packageName: String): List<String> = listOf(
        "pm grant $packageName $PERMISSION",
        "cmd deviceidle whitelist +$packageName",
    )

    /** 解除配对时必须全部收回。 */
    fun revokeCommands(packageName: String): List<String> = listOf(
        "pm revoke $packageName $PERMISSION",
        "cmd deviceidle whitelist -$packageName",
    )

    /** 退避：10s · 2^(n-1)，封顶 5 分钟。 */
    fun backoffMs(attempt: Int): Long {
        val n = attempt.coerceAtLeast(1)
        val raw = BACKOFF_BASE_MS * (1L shl (n - 1).coerceAtMost(16))
        return minOf(raw, BACKOFF_CAP_MS)
    }

    /** exec 服务拿不到退出码：命令自己把退出码打出来。 */
    fun execCommand(command: String): String = "$command 2>&1; echo $EXIT_MARK\$?"

    /** 从 exec 输出里把退出码抠出来；抠不到返回 null（不当成成功）。 */
    fun parseExitCode(output: String?): Int? {
        if (output == null) return null
        val index = output.lastIndexOf(EXIT_MARK)
        if (index < 0) return null
        return output.substring(index + EXIT_MARK.length).trim().toIntOrNull()
    }

    /** 写系统设置需要的宿主能力（真机由 app 侧实现）。 */
    interface SystemSettingsHost {
        fun packageName(): String
        fun canWriteSecureSettings(): Boolean
        fun writeGlobal(name: String, value: Int): Boolean
        fun readGlobal(name: String): Int?
        /** 执行一条命令并返回原始输出（含退出码标记）。 */
        fun exec(command: String): String
        fun nowMs(): Long
        fun sleepMs(ms: Long)
    }

    fun isWirelessOn(host: SystemSettingsHost): Boolean = host.readGlobal(KEY_WIRELESS) == 1

    fun isDeveloperOptionsOn(host: SystemSettingsHost): Boolean = host.readGlobal(KEY_DEVELOPER) == 1

    fun isUsbDebuggingOn(host: SystemSettingsHost): Boolean = host.readGlobal(KEY_USB) == 1

    /**
     * 打开无线调试。
     *
     * - 已经开着 → [WriteStatus.ALREADY_ON]，一个字节都不写；
     * - 没有授权 → 先借；借不到就 [WriteStatus.NO_PERMISSION]；
     * - 借到了 → 写 + settle 观察；被拨回立刻停手；**无论结果如何都收回权限**。
     */
    fun enableWireless(host: SystemSettingsHost): WriteResult {
        if (isWirelessOn(host)) return WriteResult(WriteStatus.ALREADY_ON)

        var borrowed = false
        if (!host.canWriteSecureSettings()) {
            val exit = parseExitCode(host.exec(execCommand("pm grant ${host.packageName()} $PERMISSION")))
            when (grantOutcome(exit, host.canWriteSecureSettings())) {
                GrantOutcome.GRANTED -> borrowed = true
                GrantOutcome.NOT_GRANTED, GrantOutcome.SYSTEM_REFUSED ->
                    return WriteResult(WriteStatus.NO_PERMISSION, reason = "没有写系统设置的授权")
            }
        }

        var writes = 0
        var status = WriteStatus.REFUSED
        var reason: String? = null
        var revoked = false
        try {
            while (writes < MAX_WRITES) {
                writes += 1
                host.writeGlobal(KEY_DEVELOPER, 1)
                host.writeGlobal(KEY_WIRELESS, 1)
                when (observe(host)) {
                    Observe.ON -> {
                        status = WriteStatus.WRITTEN
                        break
                    }
                    Observe.REVERTED -> {
                        status = WriteStatus.REVERTED
                        reason = "系统把开关拨回了 0（可能弹出了确认框）"
                        break
                    }
                    Observe.UNCHANGED -> if (writes < MAX_WRITES) host.sleepMs(backoffMs(writes))
                }
            }
        } finally {
            // 收回的结果不能想当然：pm revoke 失败（退出码非 0 / 读不到退出码）时权限还在，必须让调用方知道。
            if (borrowed) revoked = revokeAll(host)
        }
        if (borrowed && !revoked) {
            reason = listOfNotNull(reason, "借来的权限没能收回（pm revoke 失败），请在电脑上手动收回").joinToString("；")
        }
        return WriteResult(status, writes, reason, borrowed, borrowed && revoked)
    }

    private enum class Observe { ON, REVERTED, UNCHANGED }

    /** settle 观察 3 秒：看到 1 之后又变回 0 就是被系统拨回。 */
    private fun observe(host: SystemSettingsHost): Observe {
        val deadline = host.nowMs() + SETTLE_OBSERVE_MS
        var sawOn = false
        var last = 0
        while (host.nowMs() < deadline) {
            last = host.readGlobal(KEY_WIRELESS) ?: 0
            if (last == 1) {
                sawOn = true
            } else if (sawOn) {
                return Observe.REVERTED
            }
            host.sleepMs(OBSERVE_POLL_MS)
        }
        return if (sawOn && last == 1) Observe.ON else Observe.UNCHANGED
    }

    /** 解除配对时把借来的权限全部收回；返回是否每一条都成功。 */
    fun revokeAll(host: SystemSettingsHost): Boolean {
        var allOk = true
        for (command in revokeCommands(host.packageName())) {
            val exit = parseExitCode(host.exec(execCommand(command)))
            if (exit == null || exit != 0) allOk = false
        }
        return allOk
    }

    // ── 「去掉再加回」 ─────────────────────────────────────────

    /** 写无障碍列表需要的宿主能力（必须已经持有 WRITE_SECURE_SETTINGS）。 */
    interface AccessibilityListHost {
        /** Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES 的当前值 */
        fun readEnabledServices(): String
        fun writeEnabledServices(value: String): Boolean
        /** Rurea 自己的无障碍服务组件名 */
        fun serviceComponent(): String
        fun sleepMs(ms: Long)
    }

    enum class RebindResult {
        /** 去掉再加回成功 */
        REBOUND,

        /** 加回失败，已把原列表写回 */
        RESTORED_ORIGINAL,
    }

    /**
     * 服务在列表里却没绑定时：without 去掉 → 等 gap → 重读列表 → with 加回。
     * 加回失败把原列表写回（宁可回到「有却没绑定」，也不让 Rurea 从列表里消失）。
     */
    fun rebind(host: AccessibilityListHost): RebindResult {
        val original = host.readEnabledServices()
        val ours = host.serviceComponent()
        fun entries(value: String) = value.split(':').map { it.trim() }.filter { it.isNotEmpty() }

        val without = entries(original).filter { it != ours }.joinToString(":")
        if (!host.writeEnabledServices(without)) {
            host.writeEnabledServices(original)
            return RebindResult.RESTORED_ORIGINAL
        }
        host.sleepMs(REBIND_GAP_MS)
        val reread = entries(host.readEnabledServices()).filter { it != ours }
        val with = (reread + ours).joinToString(":")
        if (host.writeEnabledServices(with) && entries(host.readEnabledServices()).contains(ours)) {
            return RebindResult.REBOUND
        }
        host.writeEnabledServices(original)
        return RebindResult.RESTORED_ORIGINAL
    }
}
