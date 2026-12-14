package com.dshpocket.agent

import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.ScreenOcrFallbackPolicy
import com.dshpocket.agent.core.ScreenTreeDiff
import com.dshpocket.agent.core.TreeQuality

/**
 * R27.13 screen receipts for the phone tools.
 *
 * An action result already carries the screen after the action, so it reports
 * only what changed. A full window-grouped tree is produced for an explicit
 * observe call and resets the baseline the next action diffs against.
 */
internal object PhoneTreeReceipts {

    @Volatile
    private var baseline: List<ScreenTreeDiff.Node> = emptyList()

    /** Convert a snapshot into diffable nodes. */
    fun nodesOf(snapshot: PhoneSnapshot): List<ScreenTreeDiff.Node> = snapshot.elements.map { element ->
        ScreenTreeDiff.Node(
            path = element.path.ifEmpty { "w" + snapshot.windowId + "/" + element.id },
            windowId = snapshot.windowId,
            id = element.id,
            text = element.text,
            description = element.description,
            hintText = element.hintText,
            className = element.className,
            resourceId = element.resourceId,
            bounds = listOf(
                element.bounds.left,
                element.bounds.top,
                element.bounds.right,
                element.bounds.bottom,
            ).joinToString(","),
            clickable = element.clickable,
            editable = element.editable,
            scrollable = element.scrollable,
            enabled = element.enabled,
            password = element.isPassword,
        )
    }

    /** An explicit observe: return the whole tree grouped by window, and reset the baseline. */
    fun observe(snapshot: PhoneSnapshot): String {
        val nodes = nodesOf(snapshot)
        baseline = nodes
        return ScreenTreeDiff.fullTreeJson(nodes).toString()
    }

    /** An action receipt: only what appeared, disappeared or changed since the last reading. */
    fun changes(snapshot: PhoneSnapshot): ScreenTreeDiff.TreeChanges {
        val nodes = nodesOf(snapshot)
        val changes = ScreenTreeDiff.diff(baseline, nodes)
        baseline = nodes
        return changes
    }

    fun reset() {
        baseline = emptyList()
    }

    /** Labels the tree exposes, used to decide whether reading text is worth it. */
    fun treeLabels(snapshot: PhoneSnapshot): List<String> =
        snapshot.elements.filterNot { it.isPassword || it.masked }
            .flatMap { listOf(it.text, it.description, it.hintText) }
            .filter { it.isNotBlank() }

    /** A pixel-only surface is one whose content lives in the picture, not in the tree. */
    fun pixelOnlySurface(snapshot: PhoneSnapshot): Boolean {
        if (snapshot.elements.isEmpty()) return false
        val labels = treeLabels(snapshot).joinToString(" ").lowercase()
        val surface = listOf("视频", "直播", "video", "live", "canvas", "地图", "map", "游戏", "game")
            .any { labels.contains(it) }
        return surface || snapshot.elements.all { it.text.isBlank() && it.description.isBlank() }
    }

    /** Boxes that must never be read: password fields and already-masked nodes. */
    fun protectedRegions(snapshot: PhoneSnapshot, width: Int, height: Int): List<ScreenOcrFallbackPolicy.Region> =
        snapshot.elements.filter { it.isPassword || it.masked }.map { element ->
            ScreenOcrFallbackPolicy.Region(
                element.bounds.left * 1000 / width.coerceAtLeast(1),
                element.bounds.top * 1000 / height.coerceAtLeast(1),
                element.bounds.right * 1000 / width.coerceAtLeast(1),
                element.bounds.bottom * 1000 / height.coerceAtLeast(1),
            )
        }

    /**
     * Turn recognised lines into the visible-text field of a screen reading.
     * Only words the tree does not already carry survive; misrecognized lines
     * and anything over a password box are dropped.
     */
    fun visibleText(
        snapshot: PhoneSnapshot,
        lines: org.json.JSONArray?,
        width: Int,
        height: Int,
    ): TreeQuality.Supplement {
        if (lines == null || lines.length() == 0) return TreeQuality.Supplement(emptyList(), 0, TreeQuality.Status.UNAVAILABLE)
        val parsed = (0 until lines.length()).mapNotNull { index ->
            val line = lines.optJSONObject(index) ?: return@mapNotNull null
            val bounds = line.optJSONArray("bounds1000") ?: return@mapNotNull null
            if (bounds.length() != 4) return@mapNotNull null
            ScreenOcrFallbackPolicy.Line(
                line.optString("text"),
                ScreenOcrFallbackPolicy.Region(bounds.getInt(0), bounds.getInt(1), bounds.getInt(2), bounds.getInt(3)),
            )
        }
        return TreeQuality.merge(treeLabels(snapshot), parsed, protectedRegions(snapshot, width, height))
    }

    /** Whether reading the text on screen is worth it for this snapshot. */
    fun assess(snapshot: PhoneSnapshot, explicit: Boolean): TreeQuality.Assessment = TreeQuality.assess(
        TreeQuality.Input(
            packageName = snapshot.packageName,
            denial = snapshot.sensitiveReason,
            complete = !snapshot.truncated,
            hasPasswordNode = snapshot.elements.any { it.isPassword },
            paymentPackage = snapshot.packageName?.let(ActionSafetyPolicy::isPaymentPackage) == true,
            protectedScreen = snapshot.sensitive,
            labels = treeLabels(snapshot),
            nodeCount = snapshot.elements.size,
            pixelOnlySurface = pixelOnlySurface(snapshot),
            explicit = explicit,
        ),
    )
}