package com.dshpocket.agent

import android.app.KeyguardManager
import android.app.assist.AssistStructure
import android.content.Context
import android.os.Build
import android.view.View
import com.dshpocket.agent.core.AssistantPage
import com.dshpocket.agent.core.QuickPassStore
import com.dshpocket.agent.core.ScreenSensitivity
import java.util.ArrayDeque

internal object AssistantContext {
    data class Summary(val source: String, val text: String)

    fun allowed(context: Context, pkg: String): Boolean {
        val label = runCatching {
            val manager = context.packageManager
            manager.getApplicationLabel(manager.getApplicationInfo(pkg, 0)).toString()
        }.getOrNull() ?: return false
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        return AssistantPage.allowsPackage(pkg, context.packageName, AgentSettingsStore(context).blockedPackages(),
            PhoneBridge.isSensitivePackage(pkg), QuickPassStore.isFinancialAppLabel(label), keyguard?.isKeyguardLocked != false)
    }

    fun read(context: Context, structure: AssistStructure?): Summary? {
        val pkg = structure?.activityComponent?.packageName ?: return null
        if (!allowed(context, pkg) || structure.windowNodeCount !in 1..AssistantPage.MAX_WINDOWS) return null
        val pending = ArrayDeque<AssistStructure.ViewNode>()
        for (i in 0 until structure.windowNodeCount) pending.add(structure.getWindowNodeAt(i).rootViewNode)
        val visible = ArrayList<AssistStructure.ViewNode>()
        var visited = 0
        while (!pending.isEmpty()) {
            val node = pending.removeFirst()
            if (++visited + node.childCount + pending.size > AssistantPage.MAX_NODES) return null
            val tag = if (Build.VERSION.SDK_INT >= 26) node.htmlInfo?.tag else null
            val hints = if (Build.VERSION.SDK_INT >= 26) node.autofillHints.orEmpty().toList() else emptyList()
            if (AssistantPage.privateField(node.isAssistBlocked, node.className, node.inputType, tag, hints)) return null
            if (node.visibility == View.VISIBLE) visible += node
            repeat(node.childCount) { pending.addLast(node.getChildAt(it)) }
        }
        // Check all windows before reading the first label.
        var total = 0
        val nodes = visible.map { view ->
            val values = listOf(view.text, view.contentDescription, view.hint)
            if (values.any { (it?.length ?: 0) > 8192 }) return null
            total += values.sumOf { it?.length ?: 0 }
            if (total > 65536) return null
            ScreenSensitivity.Node(text = view.text?.toString().orEmpty(), description = view.contentDescription?.toString().orEmpty(),
                hintText = view.hint.orEmpty(), resourceId = view.idEntry.orEmpty(), clickable = view.isClickable)
        }
        return AssistantPage.summary(pkg, nodes)?.let { Summary(pkg, it) }
    }
}
