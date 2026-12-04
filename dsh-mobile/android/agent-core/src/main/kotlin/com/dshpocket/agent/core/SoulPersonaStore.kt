package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path

/** One atomic Markdown file keeps the switch and the body at the same revision. */
class SoulPersonaStore(directory: Path) {
    data class Persona(val enabled: Boolean, val text: String)
    private val file = directory.resolve("SOUL.md")

    @Synchronized fun read(): Persona {
        require(!Files.isSymbolicLink(file.parent)) { SoulPersonaPolicy.RESERVED }
        if (Files.notExists(file, NOFOLLOW_LINKS)) return default()
        val raw = Files.newInputStream(file, NOFOLLOW_LINKS).use { boundedUtf8(it, 10100) }
        val header = raw.substringBefore('\n')
        require(header == ON || header == OFF) { "人格文件格式异常，请在设置中恢复默认。" }
        return Persona(header == ON, SoulPersonaPolicy.validate(raw.substringAfter('\n')))
    }

    @Synchronized fun save(enabled: Boolean, text: String): Persona {
        require(!Files.isSymbolicLink(file.parent) && !Files.isSymbolicLink(file)) { SoulPersonaPolicy.RESERVED }
        val body = SoulPersonaPolicy.validate(text)
        Files.createDirectories(file.parent)
        val raw = (if (enabled) ON else OFF) + "\n" + body
        StorageMigrator.atomicWriteBytes(file, raw.toByteArray(Charsets.UTF_8), ".persona-", requireAtomicMove = true)
        return Persona(enabled, body)
    }

    companion object {
        private const val ON = "<!-- custom persona: on -->"
        private const val OFF = "<!-- custom persona: off -->"
        fun default() = Persona(true, SoulPersonaPolicy.templates.values.first())
        fun importMarkdown(input: InputStream): String = SoulPersonaPolicy.validate(boundedUtf8(input, 10003).removePrefix("\uFEFF"))
        private fun boundedUtf8(input: InputStream, limit: Int): String {
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(2048)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                require(output.size() + n <= limit) { "人格文档过长，最多 2500 字。" }
                output.write(buffer, 0, n)
            }
            return Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(output.toByteArray())).toString()
        }
    }
}
