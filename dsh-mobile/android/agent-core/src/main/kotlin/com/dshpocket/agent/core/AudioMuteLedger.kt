package com.dshpocket.agent.core

class AudioMuteLedger(private val load: () -> String = { "" }, private val save: (String) -> Unit = {}) {
    private val modes = linkedMapOf<String, String>()
    init { modes += parse(load()) }
    fun beforeMute(packageName: String, currentMode: String?): Boolean {
        val pkg = AppAccessPolicy.normalize(packageName) ?: return false
        if (pkg in modes) return false
        val mode = currentMode?.trim()?.lowercase()?.takeIf { it in setOf("allow", "ignore", "deny", "default", "foreground") } ?: return false
        save(format(modes + (pkg to mode)))
        modes[pkg] = mode
        return true
    }
    fun restore(packageName: String, write: (String, String) -> Boolean): Boolean {
        val mode = modes[packageName] ?: return true
        if (!write(packageName, mode)) return false
        save(format(modes - packageName))
        modes.remove(packageName)
        return true
    }
    fun restoreAll(write: (String, String) -> Boolean): Boolean {
        var ok = true
        modes.keys.toList().forEach { if (!restore(it, write)) ok = false }
        return ok && modes.isEmpty()
    }
    fun snapshot(): Map<String, String> = modes.toMap()
    companion object {
        fun parseSetMode(output: String): String? {
            val valid = setOf("allow", "ignore", "deny", "default", "foreground")
            val explicit = Regex("(?m)^PLAY_AUDIO:\\s*(\\w+)").find(output.trim())?.groupValues?.get(1)
            if (explicit != null) return explicit.takeIf { it in valid }
            if (!output.trim().startsWith("No operations.")) return null
            val default = Regex("Default mode:\\s*(\\w+)").find(output)?.groupValues?.get(1) ?: "allow"
            return default.takeIf { it in valid }
        }
        fun format(modes: Map<String, String>): String = modes.entries.joinToString("") { "${it.key} ${it.value}\n" }
        fun parse(text: String): Map<String, String> = text.lineSequence().mapNotNull { Regex("([A-Za-z0-9_.]+) ([a-z_]+)").matchEntire(it.trim())?.destructured }.associate { (pkg, mode) -> pkg to mode }
    }
}
