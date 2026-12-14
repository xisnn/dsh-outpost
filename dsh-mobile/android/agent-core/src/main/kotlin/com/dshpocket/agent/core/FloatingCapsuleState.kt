package com.dshpocket.agent.core

enum class CapsuleEdge { LEFT, RIGHT }
enum class CapsuleSignal { IDLE, RUNNING, ATTENTION }
enum class CapsuleTap { WAIT, EXPAND, CAPTURE, IGNORE }

data class FloatingCapsuleState(
    val enabled: Boolean = false,
    val foregroundPackage: String? = null,
    val ownPackage: String,
    val locked: Boolean = false,
    val running: Boolean = false,
    val approvalPending: Boolean = false,
    val takeoverPending: Boolean = false,
    val edge: CapsuleEdge = CapsuleEdge.RIGHT,
)
