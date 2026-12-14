package com.dshpocket.agent.core

enum class DemonstrationAction { OPEN, CLICK, LONG_CLICK, INPUT, SCROLL }

data class DemonstrationEvent(
    val action: DemonstrationAction,
    val packageName: String,
    val target: String,
    val atMs: Long,
    val isPassword: Boolean = false,
    val sensitive: Boolean = false,
    val targetId: String = "",
)

data class DemonstrationStep(val action: DemonstrationAction, val packageName: String, val target: String, val resourceId: String = "")

class DemonstrationRecorder(
    private val ownPackage: String,
    private val appAllowed: (String) -> Boolean,
) {
    private val steps = mutableListOf<DemonstrationStep>()
    private var previous: DemonstrationEvent? = null
    var paused = false
        private set

    fun pause(value: Boolean) {
        paused = value
        previous = null
    }

    fun record(event: DemonstrationEvent) {
        if (paused || event.isPassword || event.sensitive || event.packageName.isBlank() ||
            event.packageName == ownPackage || AppCatalog.isPaymentRestricted(event.packageName) ||
            !appAllowed(event.packageName) || !DemonstrationDraftBuilder.safe(event.target) ||
            !DemonstrationDraftBuilder.safe(event.targetId)
        ) {
            previous = null
            return
        }
        val prior = previous
        val mergeWindow = if (event.action == DemonstrationAction.CLICK) 400L else 2_000L
        val sameTarget = event.targetId.ifBlank { event.target } == prior?.let { it.targetId.ifBlank { it.target } }
        if (prior != null && prior.packageName == event.packageName && prior.action == event.action &&
            sameTarget && event.atMs - prior.atMs in 0..mergeWindow && event.action != DemonstrationAction.LONG_CLICK
        ) {
            previous = event
            return
        }
        if (steps.size >= MAX_STEPS) return
        steps += DemonstrationStep(event.action, event.packageName, event.target.trim().take(100), event.targetId.take(130))
        previous = event
    }

    fun finish(): List<DemonstrationStep> = steps.filter { appAllowed(it.packageName) }.also { clear() }

    fun clear() {
        steps.clear()
        previous = null
    }

    companion object { const val MAX_STEPS = 40 }
}
