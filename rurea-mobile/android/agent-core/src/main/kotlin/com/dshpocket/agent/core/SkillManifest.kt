package com.dshpocket.agent.core

import org.snakeyaml.engine.v2.api.LoadSettings
import org.snakeyaml.engine.v2.api.lowlevel.Compose
import org.snakeyaml.engine.v2.api.lowlevel.Parse
import org.snakeyaml.engine.v2.events.Event
import org.snakeyaml.engine.v2.exceptions.YamlEngineException
import org.snakeyaml.engine.v2.nodes.MappingNode
import org.snakeyaml.engine.v2.nodes.Node
import org.snakeyaml.engine.v2.nodes.ScalarNode
import org.snakeyaml.engine.v2.nodes.Tag
import org.snakeyaml.engine.v2.schema.FailsafeSchema

/** Parsed frontmatter and Markdown body for a standard skill directory. */
data class SkillManifest(
    val name: String,
    val description: String,
    val metadata: Map<String, String>,
    val instructions: String,
)

/** Reads YAML nodes without instantiating classes described by imported content. */
object SkillManifestParser {
    private const val MAX_HEADER = 16 * 1024
    private val delimiter = Regex("(?m)^(?:---|\\.\\.\\.)[ \\t]*(?:\\r?\\n|\\z)")
    private val settings = LoadSettings.builder()
        .setSchema(FailsafeSchema())
        .setMaxAliasesForCollections(0)
        .setUseMarks(false)
        .setCodePointLimit(MAX_HEADER)
        .build()

    fun parse(markdown: String): SkillManifest {
        require(markdown.length <= 512 * 1024) { "SKILL.md exceeds the document budget" }
        val content = markdown.removePrefix("\uFEFF")
        val opening = delimiter.find(content)
        require(opening != null && opening.range.first == 0 && opening.value.startsWith("---")) {
            "SKILL.md must start with YAML frontmatter"
        }
        val start = opening.range.last + 1
        val closing = requireNotNull(delimiter.find(content, start)) { "SKILL.md frontmatter is not closed" }
        require(closing.range.first - start <= MAX_HEADER) { "SKILL.md frontmatter exceeds the budget" }
        val body = content.substring(closing.range.last + 1)
        require(body.isNotBlank()) { "SKILL.md instructions are empty" }
        val header = content.substring(start, closing.range.first)
        val fields = try {
            var depth = 0
            for (event in Parse(settings).parseString(header)) {
                when (event.eventId) {
                    Event.ID.MappingStart, Event.ID.SequenceStart -> require(++depth <= 16) { "YAML nesting exceeds the budget" }
                    Event.ID.MappingEnd, Event.ID.SequenceEnd -> depth--
                    Event.ID.Alias -> throw IllegalArgumentException("YAML aliases are unsupported")
                    else -> Unit
                }
            }
            mapping(Compose(settings).composeString(header).orElse(null))
        } catch (e: YamlEngineException) {
            throw IllegalArgumentException("Invalid SKILL.md frontmatter", e)
        }
        val name = scalar(fields["name"])
        require(SkillNamePolicy.normalize(name) == name) { "Invalid SKILL.md name" }
        val description = scalar(fields["description"]).trim()
        require(description.length in 1..1024) { "Invalid SKILL.md description length" }
        val metadata = fields["metadata"]?.let { mapping(it).mapValues { (_, value) -> scalar(value) } }.orEmpty()
        return SkillManifest(name, description, metadata, body)
    }

    private fun mapping(node: Node?): Map<String, Node> {
        require(node is MappingNode && node.tag == Tag.MAP) { "Expected a YAML mapping" }
        val fields = linkedMapOf<String, Node>()
        for (field in node.value) {
            require(fields.put(scalar(field.keyNode), field.valueNode) == null) { "Duplicate YAML field" }
        }
        return fields
    }

    private fun scalar(node: Node?): String {
        require(node is ScalarNode && node.tag == Tag.STR) { "Expected a YAML string" }
        return node.value
    }
}

/** Standard package names are distinct from the broader legacy slash-slug format. */
object SkillNamePolicy {
    private val pattern = Regex("^[a-z0-9]+(?:-[a-z0-9]+)*$")

    fun normalize(raw: String?): String {
        val name = raw?.trim() ?: ""
        require(name.length in 1..64 && pattern.matches(name)) { "skill name must use lowercase letters, digits, and hyphens" }
        return name
    }
}

/** Path checks shared by readers and importers of skill directory contents. */
object SkillPathPolicy {
    private val allowedRoots = setOf("references", "scripts", "resources")

    fun normalizeRelativePath(raw: String): String {
        val value = raw.trim()
        require(value.isNotEmpty() && value.length <= MAX_PATH_CHARS) { "skill path is empty or too long" }
        require(!value.startsWith('/') && !value.startsWith('\\') && !Regex("^[A-Za-z]:").containsMatchIn(value)) {
            "skill path must be relative"
        }
        require('\\' !in value && value.none { it.code < 0x20 || it.code == 0x7f }) { "invalid skill path" }
        val segments = value.split('/')
        require(segments.none { it.isEmpty() || it == "." || it == ".." }) { "invalid skill path component" }
        require(segments.size == 1 && segments[0] == "SKILL.md" || segments.first() in allowedRoots) {
            "skill path is outside the supported package directories"
        }
        return segments.joinToString("/")
    }

    fun isSupportedPackagePath(raw: String): Boolean = runCatching { normalizeRelativePath(raw) }.isSuccess

    private const val MAX_PATH_CHARS = 512
}

data class SkillIndexEntry(val slug: String, val name: String, val description: String)

/** Creates a stable, short catalogue suitable for a cached system prompt. */
object SkillDisclosurePolicy {
    const val MAX_INDEX_CHARS = 2_048

    fun index(entries: List<SkillIndexEntry>, maxChars: Int = MAX_INDEX_CHARS): String {
        require(maxChars in 0..MAX_INDEX_CHARS) { "invalid skill index budget" }
        if (maxChars == 0) return ""
        val header = "Installed skills. Read a matching skill with read_skill.\n"
        if (header.length > maxChars) return ""
        val rows = entries.sortedWith(compareBy<SkillIndexEntry> { it.name.lowercase() }.thenBy { it.slug }).map { entry ->
            val slug = runCatching { SkillNamePolicy.normalize(entry.slug) }.getOrNull()
                ?: runCatching { SkillSlugPolicy.normalize(entry.slug) }.getOrNull()
                ?: return@map null
            val name = entry.name.replace(Regex("[\\r\\n\\t]+"), " ").trim().take(80)
            val description = entry.description.replace(Regex("[\\r\\n\\t]+"), " ").trim()
            val label = if (name.equals(slug, ignoreCase = true)) "/$slug" else "$name (/$slug)"
            if (description.isEmpty()) null else "- $label: ${description.take(MAX_DESCRIPTION_CHARS)}\n"
        }.filterNotNull()
        val output = StringBuilder(header)
        for (row in rows) {
            val remaining = maxChars - output.length
            if (remaining <= 0) break
            if (row.length <= remaining) {
                output.append(row)
            } else if (remaining > 12) {
                output.append(row.take(remaining - 3).trimEnd()).append("...")
                break
            }
        }
        return output.toString().trimEnd()
    }

    private const val MAX_DESCRIPTION_CHARS = 100
}
