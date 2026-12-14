package com.dshpocket.agent.core

/**
 * R27.14 配对码读取：读屏正则认，不依赖控件 ID 或界面语言。
 *
 *   6 位码  : \d{6}
 *   IP:端口 : (?<![\w.:])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})(?![\w.:])
 *
 * **有歧义就当没读到**（singleOrNull()）—— 屏幕上出现两个候选时宁可让用户自己看。
 */
object PairingCode {

    /** 6 位码。两侧加了数字边界，避免从更长的数字串里截出一段。 */
    val CODE = Regex("(?<!\\d)\\d{6}(?!\\d)")

    /** IP:端口 */
    val ADDRESS = Regex("(?<![\\w.:])(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3}):(\\d{1,5})(?![\\w.:])")

    const val LENGTH = 6

    fun isValid(code: String): Boolean = code.trim().length == LENGTH && code.trim().all { it.isDigit() }

    /** 读配对码；读到多个或一个都没有都返回 null。 */
    fun readCode(text: String?): String? {
        if (text.isNullOrBlank()) return null
        return CODE.findAll(text).map { it.value }.distinct().toList().take(2).singleOrNull()
    }

    /** 读 IP:端口；读到多个或一个都没有都返回 null。 */
    fun readAddress(text: String?): String? {
        if (text.isNullOrBlank()) return null
        return ADDRESS.findAll(text).map { it.value }.distinct().toList().take(2).singleOrNull()
    }

    /** 端口号（ADDRESS 的第 5 组）。 */
    fun portOf(address: String?): Int? {
        if (address.isNullOrBlank()) return null
        val match = ADDRESS.find(address) ?: return null
        return match.groupValues[5].toIntOrNull()
    }
}
