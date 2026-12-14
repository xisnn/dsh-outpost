package com.dshpocket.agent.core

object AppAccessPolicy {
    private val PACKAGE = Regex("[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)+")
    private val RECOMMENDED = setOf("com.eg.android.AlipayGphone", "com.tencent.mm", "com.unionpay", "com.icbc", "com.ccb.longzhifu", "com.chinamworld.main", "com.android.bankabc", "cmb.pb", "com.bankcomm.Bankcomm", "com.psbc.mobilebank", "com.paypal.android.p2pmobile")
    fun normalize(packageName: String?): String? = packageName?.trim()?.takeIf { PACKAGE.matches(it) }
    fun normalizeBlocked(packages: Iterable<String?>): Set<String> = packages.mapNotNull(::normalize).toCollection(linkedSetOf())
    fun isRecommendedBlocked(packageName: String): Boolean = packageName in RECOMMENDED
    fun denial(targetPackage: String?, foregroundPackage: String?, toolName: String, blockedPackages: Set<String>, key: String? = null): String? {
        if (toolName == "phone_key" && key in setOf("back", "home")) return null
        if (normalize(targetPackage) in blockedPackages) return "APP_BLOCKED"
        if (toolName == "phone_open" && normalize(targetPackage) != null) return null
        return if (normalize(foregroundPackage) in blockedPackages) "APP_BLOCKED" else null
    }
    fun awaitingDeparture(previousBlocked: String?, observed: String?, target: String): Boolean =
        previousBlocked != null && observed == previousBlocked && observed != target

    fun blockedMessage(packageName: String): String = "APP_BLOCKED: $packageName is disabled in Rurea App access. Do not read or operate it. Open another allowed app, or use phone_key back/home to leave it."
}
