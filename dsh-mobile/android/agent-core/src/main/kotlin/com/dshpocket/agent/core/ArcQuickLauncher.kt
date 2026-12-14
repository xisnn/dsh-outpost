package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import kotlin.math.atan2
import kotlin.math.hypot

enum class ArcAction(val title: String, val compactTitle: String) {
    CAPTURE("收集本屏", "收集本屏"),
    VOICE("语音对讲", "语音对讲"),
    MINI_APPS("打开小工具", "小工具"),
    TASK("查看当前任务", "看任务"),
}

data class ArcQuickConfig(val enabled: Boolean = true, val slots: List<ArcAction> = ArcAction.entries.toList()) {
    init { require(slots.size == ArcAction.entries.size && slots.toSet() == ArcAction.entries.toSet()) { "请选择四个不同的快捷动作" } }

    fun encode(): String = buildJsonObject {
        put("enabled", enabled)
        put("slots", buildJsonArray { slots.forEach { add(it.name) } })
    }.toString()

    companion object {
        fun decode(raw: String): ArcQuickConfig {
            val obj = Json.parseToJsonElement(raw).jsonObject
            val flag = obj.getValue("enabled").jsonPrimitive
            require(!flag.isString && flag.booleanOrNull != null)
            return ArcQuickConfig(flag.boolean, obj.getValue("slots").jsonArray.map { ArcAction.valueOf(it.jsonPrimitive.content) })
        }
    }
}

object ArcSectors {
    const val INNER_DP = 48
    const val OUTER_DP = 144
    const val LABEL_RADIUS_DP = 104
    const val SECTOR_DEGREES = 45

    fun index(dx: Float, dy: Float, dock: CapsuleEdge): Int? {
        val inward = if (dock == CapsuleEdge.LEFT) dx else -dx
        val radius = hypot(inward, dy)
        if (inward < 0f || radius < INNER_DP || radius > OUTER_DP) return null
        val degrees = Math.toDegrees(atan2(dy, inward).toDouble())
        return ((degrees + 90.0) / SECTOR_DEGREES).toInt().coerceIn(0, 3)
    }
}
