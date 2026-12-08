package com.dshpocket.agent.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * R27.13 incremental screen receipts.
 *
 * An action result already carries the screen after the action, so the model
 * does not have to call an observe tool after every step. Two shapes exist:
 *
 *  - [TreeChanges]: only what appeared, disappeared or changed. Unlisted paths
 *    are unchanged. A new node arrives as an updated entry carrying its whole
 *    subtree; an existing node arrives with only the attributes that moved.
 *  - [fullTreeJson]: the whole screen grouped by window, and only produced for
 *    an explicit observe call.
 *
 * Paths are w<windowId>/<childIndex>/<childIndex>/... so a node keeps the same
 * address as long as its ancestors keep the same children.
 */
object ScreenTreeDiff {

    /** One readable node. [path] is the stable address used by [TreeChanges]. */
    data class Node(
        val path: String,
        val windowId: Int,
        val id: String = "",
        val text: String = "",
        val description: String = "",
        val hintText: String = "",
        val className: String = "",
        val resourceId: String = "",
        val bounds: String = "",
        val clickable: Boolean = false,
        val editable: Boolean = false,
        val scrollable: Boolean = false,
        val enabled: Boolean = true,
        val password: Boolean = false,
    ) {
        /** Attributes that participate in the diff. Order is fixed for stable output. */
        fun attributes(): Map<String, String> = linkedMapOf(
            "id" to id,
            "text" to text,
            "description" to description,
            "hintText" to hintText,
            "class" to className,
            "resourceId" to resourceId,
            "bounds" to bounds,
            "clickable" to clickable.toString(),
            "editable" to editable.toString(),
            "scrollable" to scrollable.toString(),
            "enabled" to enabled.toString(),
            "password" to password.toString(),
        )

        fun toJson(): JsonObject = buildJsonObject {
            put("path", path)
            for ((key, value) in attributes()) put(key, value)
        }
    }

    /** One changed node: either a few new attributes, or a whole new subtree. */
    data class Updated(
        val path: String,
        val props: Map<String, String> = emptyMap(),
        val subtree: List<Node>? = null,
    ) {
        fun toJson(): JsonObject = buildJsonObject {
            put("path", path)
            if (subtree != null) {
                put("subtree", buildJsonArray { subtree.forEach { add(it.toJson()) } })
            } else {
                for ((key, value) in props) put(key, value)
            }
        }
    }

    data class TreeChanges(
        val updated: List<Updated> = emptyList(),
        val removed: List<String> = emptyList(),
    ) {
        val isEmpty: Boolean get() = updated.isEmpty() && removed.isEmpty()

        fun toJson(): JsonObject = buildJsonObject {
            put("updated", buildJsonArray { updated.forEach { add(it.toJson()) } })
            put("removed", buildJsonArray { removed.forEach { add(JsonPrimitive(it)) } })
        }
    }

    private fun isAncestorOrSelf(candidate: String, of: String): Boolean =
        candidate == of || of.startsWith(candidate + "/")

    /**
     * Diff two readings of the same screen.
     *
     * A node present in both readings reports only its changed attributes. A
     * node that only exists in [after] reports itself plus every descendant,
     * because the model has never seen that subtree. A node that only exists in
     * [before] reports its path under removed; descendants of a removed node are
     * not repeated.
     */
    fun diff(before: List<Node>, after: List<Node>): TreeChanges {
        val beforeByPath = before.associateBy { it.path }
        val afterByPath = after.associateBy { it.path }
        val removedRoots = before.map { it.path }
            .filter { it !in afterByPath }
            .filter { path ->
                before.none { other ->
                    other.path != path && other.path !in afterByPath && isAncestorOrSelf(other.path, path)
                }
            }
        val updated = mutableListOf<Updated>()
        for (node in after) {
            val previous = beforeByPath[node.path]
            if (previous == null) {
                val descendants = after.filter { it.path != node.path && isAncestorOrSelf(node.path, it.path) }
                updated += Updated(node.path, subtree = listOf(node) + descendants)
                continue
            }
            val now = node.attributes()
            val then = previous.attributes()
            val changed = now.filter { (key, value) -> then[key] != value }
            if (changed.isNotEmpty()) updated += Updated(node.path, props = changed)
        }
        // A subtree reported in full already covers its descendants.
        val subtreeRoots = updated.filter { it.subtree != null }.map { it.path }
        val pruned = updated.filter { entry ->
            subtreeRoots.none { root -> root != entry.path && isAncestorOrSelf(root, entry.path) }
        }
        return TreeChanges(pruned, removedRoots)
    }

    /** The whole screen, grouped by window. Only an explicit observe returns this. */
    fun fullTreeJson(nodes: List<Node>): JsonObject = buildJsonObject {
        val windows = nodes.groupBy { it.windowId }.toSortedMap()
        for ((windowId, windowNodes) in windows) {
            put("w" + windowId, buildJsonArray { windowNodes.forEach { add(it.toJson()) } })
        }
    }

    /** Build a path for a node from its window and child index chain. */
    fun pathOf(windowId: Int, childIndexes: List<Int>): String =
        (listOf("w" + windowId) + childIndexes.map { it.toString() }).joinToString("/")

    internal fun jsonArrayOf(values: List<String>): JsonArray =
        buildJsonArray { values.forEach { add(JsonPrimitive(it)) } }
}