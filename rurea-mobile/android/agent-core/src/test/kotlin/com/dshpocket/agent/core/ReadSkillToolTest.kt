package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ReadSkillToolTest {
    @Test
    fun readsTheRequestedSkillAndOptionalPackagePath() {
        val tool = ReadSkillTool { name, path -> "$name:${path ?: "SKILL.md"}" }
        val result = tool.execute(ToolCall("call-1", "read_skill", mapOf("name" to "notes", "path" to "references/guide.md")))

        assertEquals(ToolRisk.READ, tool.risk)
        assertEquals(ToolStatus.OK, result.status)
        assertEquals("notes:references/guide.md", result.content)
    }

    @Test
    fun mapsOutOfScopeReadsToDenials() {
        val tool = ReadSkillTool { _, _ -> throw SecurityException("skill is unavailable") }
        val result = tool.execute(ToolCall("call-2", "read_skill", mapOf("name" to "private")))

        assertEquals(ToolStatus.DENIED, result.status)
        assertEquals("skill is unavailable", result.content)
    }

    @Test
    fun placesReadSkillAfterResidentToolsAndBeforeMountedPacks() {
        val selection = PackSelection(
            modes = mapOf("sandbox" to "always", "phone" to "catalog"),
            mounted = listOf("phone"),
        )
        val packs = SessionToolPacks(emptyList(), { selection }, { _, _ -> selection })
        val specs = listOf("workspace_read", "read_skill", "sandbox_status", "phone_open", "use_pack", "drop_pack")
            .map { ToolSpec(it, it) }
            .sortedBy { it.name }
        val names = packs.ordered(specs).map { it.name }
        val readPosition = names.indexOf("read_skill")

        assertEquals(listOf("drop_pack", "use_pack", "workspace_read", "sandbox_status"), names.take(readPosition))
        assertEquals("phone_open", names.last())
        assertEquals(
            listOf("drop_pack", "use_pack", "workspace_read", "sandbox_status", "phone_open"),
            names.filterNot { it == "read_skill" },
        )
    }
}
