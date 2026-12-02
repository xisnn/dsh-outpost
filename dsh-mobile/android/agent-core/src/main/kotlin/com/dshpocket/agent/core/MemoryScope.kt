package com.dshpocket.agent.core

object MemoryScope {
    fun matches(scope: String?, owner: String?, activeProject: String?): Boolean = when (scope) {
        null, "global" -> true
        "project" -> !owner.isNullOrBlank() && owner == activeProject
        else -> false
    }
}
