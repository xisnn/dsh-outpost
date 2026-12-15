package com.dshpocket.agent.core

data class GesturePoint(val x: Float, val y: Float)

data class TouchGesture(val start: GesturePoint, val end: GesturePoint, val durationMs: Int, val longPress: Boolean) {
    fun crosses(left: Int, top: Int, right: Int, bottom: Int): Boolean {
        val dx = end.x - start.x
        val dy = end.y - start.y
        var enter = 0f
        var exit = 1f
        fun clip(origin: Float, delta: Float, min: Int, max: Int): Boolean {
            if (delta == 0f) return origin >= min && origin <= max
            val first = (min - origin) / delta
            val last = (max - origin) / delta
            enter = maxOf(enter, minOf(first, last))
            exit = minOf(exit, maxOf(first, last))
            return enter <= exit
        }
        return clip(start.x, dx, left, right) && clip(start.y, dy, top, bottom)
    }
}

data class PhoneGesture(
    val start: Target,
    val end: Target,
    val durationMs: Int,
    val longPress: Boolean,
) {
    sealed interface Target {
        data class Id(val value: String) : Target
        data class Fraction(val x: Double, val y: Double) : Target
    }

    val ids: Set<String> get() = listOfNotNull((start as? Target.Id)?.value, (end as? Target.Id)?.value).toSet()

    fun resolve(width: Int, height: Int, element: (String) -> GesturePoint?): TouchGesture {
        require(width > 0 && height > 0) { "DISPLAY_SIZE_UNAVAILABLE" }
        fun Target.point(): GesturePoint = when (this) {
            is Target.Id -> element(value) ?: throw IllegalArgumentException("STALE_ELEMENT")
            is Target.Fraction -> GesturePoint((x * (width - 1)).toFloat(), (y * (height - 1)).toFloat())
        }.also { point ->
            require(point.x >= 0 && point.x < width && point.y >= 0 && point.y < height) { "GESTURE_OUTSIDE_DISPLAY" }
        }
        val first = start.point()
        val last = end.point()
        require(longPress || first != last) { "drag endpoints must differ" }
        return TouchGesture(first, last, durationMs, longPress)
    }

    companion object {
        fun parse(args: Map<String, Any?>): PhoneGesture {
            val longPress = when (args["action"]) {
                "long_press" -> true
                "drag" -> false
                else -> throw IllegalArgumentException("action must be long_press or drag")
            }
            val duration = (args["durationMs"] as? Number)?.toDouble()
            val range = if (longPress) 400.0..2000.0 else 250.0..1500.0
            require(duration != null && duration in range && duration % 1 == 0.0) { "durationMs must be an integer in $range" }
            val allowed = if (longPress) setOf("id", "x", "y") else setOf("fromId", "fromX", "fromY", "toId", "toX", "toY")
            require(args.keys.all { it in allowed || it in setOf("action", "durationMs") }) { "unexpected gesture argument" }
            fun point(idKey: String, xKey: String, yKey: String): Target {
                val id = args[idKey]
                if (idKey in args) {
                    require(id is String && id.matches(Regex("n[1-9][0-9]*")) && xKey !in args && yKey !in args) {
                        "use $idKey or both normalized coordinates"
                    }
                    return Target.Id(id)
                }
                val x = (args[xKey] as? Number)?.toDouble()
                val y = (args[yKey] as? Number)?.toDouble()
                require(x != null && y != null && x in 0.0..1.0 && y in 0.0..1.0) { "$xKey and $yKey must be in [0, 1]" }
                return Target.Fraction(x, y)
            }
            val start = if (longPress) point("id", "x", "y") else point("fromId", "fromX", "fromY")
            val end = if (longPress) start else point("toId", "toX", "toY")
            require(longPress || (start != end && (start is Target.Id) == (end is Target.Id))) { "use two distinct IDs or two normalized points" }
            return PhoneGesture(start, end, duration.toInt(), longPress)
        }

        fun displayIsCurrent(expectedDisplay: Int, currentDisplay: Int, background: Boolean): Boolean =
            expectedDisplay == currentDisplay && if (background) currentDisplay > 0 else currentDisplay == 0
    }
}
