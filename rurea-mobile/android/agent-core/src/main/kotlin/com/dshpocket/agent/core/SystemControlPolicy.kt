package com.dshpocket.agent.core

object SystemControlPolicy {
    val writes = setOf("phone_alarm_set", "phone_dnd_set", "phone_brightness_set", "phone_volume_set")
    fun integer(args: Map<String, Any?>, key: String, range: IntRange): Int {
        val number = args[key] as? Number ?: throw IllegalArgumentException("需要整数 $key")
        val value = number.toInt()
        require(value in range && number.toDouble() == value.toDouble()) { "$key 超出范围 $range" }
        return value
    }
    fun days(args: Map<String, Any?>) = if ("days" in args) integer(args, "days", 1..7).also { require(it == 1 || it == 7) } else 1
    fun percent(value: Int, max: Int) = (value * max + 50) / 100
}
