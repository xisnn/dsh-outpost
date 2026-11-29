package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import com.dshpocket.agent.core.QuickPassStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CopyOnWriteArraySet

internal object AndroidQuickPass {
    data class Task(val displayId: Int, val packageName: String?)

    @Volatile var task: Task? = null
        private set
    @Volatile private var store: QuickPassStore? = null
    private val listeners = CopyOnWriteArraySet<() -> Unit>()

    @Synchronized
    fun bindTask(displayId: Int?, packageName: String? = null) {
        if (task?.displayId == displayId && task?.packageName == packageName) return
        task = displayId?.let { Task(it, packageName) }
    }

    @Synchronized
    fun clickIfCurrent(expected: Task?, taskOnly: Boolean, click: () -> Boolean): Boolean =
        (!taskOnly || (expected != null && task === expected)) && click()

    fun store(context: Context): QuickPassStore = store ?: synchronized(this) {
        store ?: run {
            val app = context.applicationContext
            val preferences = app.getSharedPreferences("rurea_quick_pass", Context.MODE_PRIVATE)
            QuickPassStore(
                read = { preferences.getString(it, null) },
                write = { key, value -> preferences.edit().putString(key, value).apply() },
                protectedPackages = PhoneBridge.collectionInfrastructurePackages(app) + homePackages(app) + financialPackages(app),
            ).also { store = it }
        }
    }

    @Suppress("DEPRECATION")
    private fun homePackages(context: Context): Set<String> = context.packageManager.queryIntentActivities(
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY,
    ).mapTo(HashSet()) { it.activityInfo.packageName }

    private fun financialPackages(context: Context) = PhoneBridge.launchableApps(context, limit = Int.MAX_VALUE)
        .filter { QuickPassStore.isFinancialAppLabel(it.label) }.map { it.packageName }

    fun day(timeMs: Long = System.currentTimeMillis()): String =
        SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(Date(timeMs))

    fun addListener(listener: () -> Unit) { listeners.add(listener) }
    fun removeListener(listener: () -> Unit) { listeners.remove(listener) }
    fun changed() { listeners.forEach { it() } }
}
