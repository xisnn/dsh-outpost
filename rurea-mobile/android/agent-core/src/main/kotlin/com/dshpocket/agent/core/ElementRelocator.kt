package com.dshpocket.agent.core

import kotlin.math.hypot

/**
 * R16.3: bounded safe relocation for ordinary read-only browsing taps.
 *
 * Feed pages refresh lightly (a badge count, a new card above the fold) and
 * shift positional ids. Instead of failing every such tap with STALE_SCREEN,
 * the adapter may propose the SAME control again when it can be identified
 * unambiguously by package + role/label/resourceId within a bounded shift.
 * This only proposes a candidate: the caller re-runs the full safety policy
 * on the live node before acting. High-risk and approval-bound actions never
 * use relocation; they keep the strict fingerprint/node binding.
 *
 * Pure Kotlin so the contract is covered by JVM tests in CI.
 */
object ElementRelocator {
    const val MAX_SHIFT_PX = 320

    data class Element(
        val id: String,
        val text: String,
        val description: String,
        val className: String,
        val resourceId: String,
        val editable: Boolean,
        val password: Boolean,
        val centerX: Int,
        val centerY: Int,
    )

    fun relocate(
        publishedPackage: String?,
        livePackage: String?,
        published: List<Element>,
        live: List<Element>,
        elementId: String,
        maxShiftPx: Int = MAX_SHIFT_PX,
    ): String? {
        if (publishedPackage.isNullOrBlank() || publishedPackage != livePackage) return null
        val target = published.firstOrNull { it.id == elementId } ?: return null
        if (target.editable || target.password) return null
        val matches = live.filter { candidate ->
            !candidate.editable && !candidate.password &&
                identityMatch(target, candidate) &&
                hypot(
                    (target.centerX - candidate.centerX).toDouble(),
                    (target.centerY - candidate.centerY).toDouble(),
                ) <= maxShiftPx
        }
        return matches.singleOrNull()?.id
    }

    private fun identityMatch(target: Element, candidate: Element): Boolean {
        if (target.className != candidate.className) return false
        if (target.resourceId.isNotBlank() && target.resourceId != candidate.resourceId) return false
        val label = target.text.ifBlank { target.description }
        if (label == ScreenSensitivity.MASK) return false
        if (label.isBlank()) return target.resourceId.isNotBlank() && candidate.text.isBlank() && candidate.description.isBlank()
        return label == candidate.text || label == candidate.description
    }
}
