package com.dshpocket.agent.core

/** A small adapter that keeps filesystem and buddy authorization in the owner store. */
class ReadSkillTool(
    private val reader: (name: String, path: String?) -> String,
) : AgentTool {
    override val spec = ToolSpec(
        name = "read_skill",
        description = "Read the full instructions for an enabled skill, or one supported file from that skill package. Use this when a skill description matches the user's request.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "name" to mapOf("type" to "string", "description" to "The skill name or slash slug from the available skills list."),
                "path" to mapOf("type" to "string", "description" to "Optional package-relative path such as references/guide.md."),
            ),
            "required" to listOf("name"),
            "additionalProperties" to false,
        ),
    )

    override val risk = ToolRisk.READ

    override fun execute(call: ToolCall): ToolOutput {
        val name = call.arguments["name"] as? String
            ?: return ToolOutput(ToolStatus.ERROR, "read_skill requires a skill name")
        val path = call.arguments["path"] as? String
        if (call.arguments.containsKey("path") && path == null) {
            return ToolOutput(ToolStatus.ERROR, "read_skill path must be a string")
        }
        return try {
            ToolOutput(ToolStatus.OK, reader(name, path))
        } catch (error: SecurityException) {
            ToolOutput(ToolStatus.DENIED, error.message ?: "skill access denied")
        } catch (error: IllegalArgumentException) {
            ToolOutput(ToolStatus.DENIED, error.message ?: "invalid skill request")
        } catch (error: Exception) {
            ToolOutput(ToolStatus.ERROR, error.message ?: "skill read failed")
        }
    }
}
