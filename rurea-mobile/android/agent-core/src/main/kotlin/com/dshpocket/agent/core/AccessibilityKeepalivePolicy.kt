package com.dshpocket.agent.core

/**
 * Pure policy for 5G loopback ADB keepalive (`127.0.0.1:5555`), package lifecycle
 * (`FLAG_STOPPED` / disabled / uninstalled), and foreground accessibility recovery.
 */
object AccessibilityKeepalivePolicy {

    const val KEEPALIVE_ADB_PORT = 5555

    enum class ShellChannelStatus {
        AVAILABLE,
        UNAVAILABLE,
        INDETERMINATE,
    }

    enum class HostPackageState {
        ACTIVE,
        STOPPED,
        DISABLED,
        UNINSTALLED,
        UNKNOWN,
    }

    enum class ForegroundRecoveryAction {
        NONE,
        REPAIR_VIA_EXISTING_DAEMON,
        RECONNECT_DAEMON_AND_REPAIR,
    }

    data class ForegroundRecoveryInputs(
        val repairEnabled: Boolean,
        val accessibilityConnected: Boolean,
        val priorGrantAuthorized: Boolean,
        val systemGrantPresent: Boolean,
        val builtinPaired: Boolean,
        val tcpKeepaliveEnabled: Boolean,
        val hasLiveDaemonBinder: Boolean,
        val hasReachableConnectEndpoint: Boolean,
        val screenInteractive: Boolean,
        val keyguardLocked: Boolean,
    )

    private val SETTINGS_REVOCATION_PACKAGES = setOf(
        "com.android.settings",
        "com.miui.securitycenter",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
    )

    fun parseAdbTcpPort(raw: String?): Int? =
        raw?.trim()?.toIntOrNull()?.takeIf { it in 1..65535 }

    /**
     * Evaluates whether an authorized local shell channel is alive.
     *
     * Wireless Debugging (`adb_wifi_enabled == 1`) is always sufficient.
     * On mobile data (`adb_wifi_enabled == 0`), the zero-PC loopback keepalive
     * (`service.adb.tcp.port == 5555` AND loopback `127.0.0.1:5555` reachable)
     * keeps the channel alive only while [tcpKeepaliveAllowed] is enabled.
     */
    fun evaluateShellChannel(
        adbWifiEnabled: Boolean?,
        tcpKeepaliveAllowed: Boolean,
        adbTcpPort: Int?,
        loopback5555Reachable: Boolean,
    ): ShellChannelStatus = when {
        adbWifiEnabled == true -> ShellChannelStatus.AVAILABLE
        tcpKeepaliveAllowed && adbTcpPort == KEEPALIVE_ADB_PORT && loopback5555Reachable ->
            ShellChannelStatus.AVAILABLE
        adbWifiEnabled == false -> ShellChannelStatus.UNAVAILABLE
        else -> ShellChannelStatus.INDETERMINATE
    }

    fun classifyHostPackage(
        installed: Boolean,
        enabled: Boolean,
        stopped: Boolean,
    ): HostPackageState = when {
        !installed -> HostPackageState.UNINSTALLED
        !enabled -> HostPackageState.DISABLED
        stopped -> HostPackageState.STOPPED
        else -> HostPackageState.ACTIVE
    }

    /**
     * Whether the shell daemon should stay alive after host detachment.
     *
     * - Exits immediately when repair consent is off or the shell channel is gone.
     * - Exits immediately when host is STOPPED (HyperOS SwipeUpClean / Force Stop),
     *   DISABLED, or UNINSTALLED so a stopped/disabled app is never woken in the background.
     * - Stays alive on 5G (`5555`) when host died without `FLAG_STOPPED` (LMK/OOM/crash).
     */
    fun shouldRetainDaemon(
        repairEnabled: Boolean,
        channel: ShellChannelStatus,
        packageState: HostPackageState,
    ): Boolean = repairEnabled &&
        channel != ShellChannelStatus.UNAVAILABLE &&
        (packageState == HostPackageState.ACTIVE || packageState == HostPackageState.UNKNOWN)

    fun classifyObservation(
        channel: ShellChannelStatus,
        packageState: HostPackageState,
        grantPresent: Boolean,
        canRestoreGrant: Boolean,
        serviceConnected: Boolean,
        clientBindingLost: Boolean,
        safeScreenContext: Boolean,
    ): AccessibilityRepairMonitor.Observation {
        if (channel != ShellChannelStatus.AVAILABLE) {
            return AccessibilityRepairMonitor.Observation.SHELL_DISCONNECTED
        }
        if (packageState != HostPackageState.ACTIVE) {
            return AccessibilityRepairMonitor.Observation.NEEDS_CONFIRMATION
        }
        if (!grantPresent) {
            if (!canRestoreGrant) return AccessibilityRepairMonitor.Observation.NEEDS_CONFIRMATION
            return if (safeScreenContext) AccessibilityRepairMonitor.Observation.AUTHORIZED
            else AccessibilityRepairMonitor.Observation.PROTECTED
        }
        if (!clientBindingLost && serviceConnected) {
            return AccessibilityRepairMonitor.Observation.CONNECTED
        }
        return if (safeScreenContext) AccessibilityRepairMonitor.Observation.AUTHORIZED
        else AccessibilityRepairMonitor.Observation.PROTECTED
    }

    /**
     * Safe foreground screen for automated accessibility recovery:
     * unlocked, interactive, non-sensitive/non-payment, and either the system Home
     * launcher or Rurea itself (so reopening Rurea after SwipeUpClean can recover
     * immediately without requiring an extra trip to Home).
     */
    fun isSafeRepairForeground(
        deviceLocked: Boolean,
        keyguardLocked: Boolean,
        screenInteractive: Boolean,
        topPackage: String?,
        topClassName: String?,
        homePackage: String?,
        homeClassName: String?,
        selfPackage: String,
        sensitiveOrPayment: Boolean,
    ): Boolean {
        if (deviceLocked || keyguardLocked || !screenInteractive) return false
        if (topPackage.isNullOrBlank() || sensitiveOrPayment) return false
        if (topPackage == selfPackage) return true
        return !homePackage.isNullOrBlank() &&
            !homeClassName.isNullOrBlank() &&
            topPackage == homePackage &&
            topClassName == homeClassName
    }

    fun decideForegroundRecovery(inputs: ForegroundRecoveryInputs): ForegroundRecoveryAction {
        if (!inputs.repairEnabled || inputs.accessibilityConnected) return ForegroundRecoveryAction.NONE
        if (!inputs.screenInteractive || inputs.keyguardLocked) return ForegroundRecoveryAction.NONE
        if (!inputs.systemGrantPresent && !inputs.priorGrantAuthorized) return ForegroundRecoveryAction.NONE
        if (inputs.hasLiveDaemonBinder) return ForegroundRecoveryAction.REPAIR_VIA_EXISTING_DAEMON
        if (!inputs.builtinPaired) return ForegroundRecoveryAction.NONE
        if (!inputs.hasReachableConnectEndpoint) return ForegroundRecoveryAction.NONE
        return ForegroundRecoveryAction.RECONNECT_DAEMON_AND_REPAIR
    }

    /**
     * Returns true when the live accessibility service lost its system grant while
     * the user was inside System Settings / Security Center (explicit user revocation),
     * distinguishing that from OEM background kills such as HyperOS SwipeUpClean.
     */
    fun isExplicitSettingsRevocation(
        systemGrantPresent: Boolean,
        foregroundPackage: String?,
    ): Boolean = !systemGrantPresent && foregroundPackage in SETTINGS_REVOCATION_PACKAGES

    private fun canonicalizeComponent(entry: String): Pair<String, String>? {
        val trimmed = entry.trim()
        val slash = trimmed.indexOf('/')
        if (slash <= 0 || slash == trimmed.lastIndex) return null
        val pkg = trimmed.substring(0, slash)
        val rawCls = trimmed.substring(slash + 1)
        val fullCls = if (rawCls.startsWith(".")) pkg + rawCls else rawCls
        return pkg to fullCls
    }

    fun containsService(rawList: String?, expectedComponent: String): Boolean {
        val expected = canonicalizeComponent(expectedComponent) ?: return false
        if (rawList.isNullOrBlank() || rawList.trim().equals("null", ignoreCase = true)) return false
        return rawList.split(':').any { canonicalizeComponent(it) == expected }
    }

    fun mergeServicePreservingOthers(rawList: String?, expectedComponent: String): String {
        val expected = canonicalizeComponent(expectedComponent)
            ?: throw IllegalArgumentException("Invalid component: $expectedComponent")
        val cleaned = if (rawList.isNullOrBlank() || rawList.trim().equals("null", ignoreCase = true)) {
            emptyList()
        } else {
            rawList.split(':')
                .map { it.trim() }
                .filter { it.isNotEmpty() && !it.equals("null", ignoreCase = true) }
        }
        if (cleaned.any { canonicalizeComponent(it) == expected }) {
            return cleaned.joinToString(":")
        }
        return (cleaned + expectedComponent).joinToString(":")
    }

    fun removeServicePreservingOthers(rawList: String?, expectedComponent: String): String {
        val expected = canonicalizeComponent(expectedComponent)
            ?: throw IllegalArgumentException("Invalid component: $expectedComponent")
        if (rawList.isNullOrBlank() || rawList.trim().equals("null", ignoreCase = true)) return ""
        return rawList.split(':')
            .map { it.trim() }
            .filter {
                it.isNotEmpty() &&
                    !it.equals("null", ignoreCase = true) &&
                    canonicalizeComponent(it) != expected
            }
            .joinToString(":")
    }
}
