package com.dshpocket.agent

import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.ResearchCollector
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import org.json.JSONArray
import org.json.JSONObject

/**
 * R27.13 material collector.
 *
 * The run reads a detail page, this tool puts what was read into the evidence
 * ledger and writes the result into the standalone quick inbox. The inbox write
 * always excludes the message from memory, so research never pollutes a human
 * conversation and never reaches the memory index.
 */
internal class ResearchCollectTool(
    private val ledger: com.dshpocket.agent.core.EvidenceLedger,
    private val write: (ResearchCollector.InboxMessage) -> Unit,
) : AgentTool {

    override val risk = ToolRisk.WRITE

    override val spec = ToolSpec(
        name = "research_collect",
        description = "Store what was read on a detail page into the evidence ledger and write the collected " +
            "material into the standalone quick inbox. Call it once per collected item, after reading the " +
            "detail page title and author. The inbox write is always excluded from memory.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "query" to mapOf("type" to "string", "description" to "The search term used."),
                "package" to mapOf("type" to "string", "description" to "The source app package name."),
                "items" to mapOf(
                    "type" to "array",
                    "description" to "Collected items, each with title, author and source.",
                    "items" to mapOf(
                        "type" to "object",
                        "properties" to mapOf(
                            "title" to mapOf("type" to "string"),
                            "author" to mapOf("type" to "string"),
                            "source" to mapOf("type" to "string"),
                        ),
                        "required" to listOf("title"),
                    ),
                ),
            ),
            "required" to listOf("query", "package", "items"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val query = (call.arguments["query"] as? String)?.trim().orEmpty()
        val packageName = (call.arguments["package"] as? String)?.trim().orEmpty()
        if (query.isEmpty() || packageName.isEmpty()) {
            return ToolOutput(ToolStatus.ERROR, "QUERY_AND_PACKAGE_REQUIRED")
        }
        val raw = call.arguments["items"]
        val array = raw as? List<*>
            ?: return ToolOutput(ToolStatus.ERROR, "ITEMS_REQUIRED: pass the items you actually read")
        val items = array.mapNotNull { entry ->
            val map = entry as? Map<*, *> ?: return@mapNotNull null
            val title = (map["title"] as? String)?.trim().orEmpty()
            val author = (map["author"] as? String)?.trim().orEmpty()
            val source = (map["source"] as? String)?.trim().orEmpty().ifEmpty { packageName }
            if (title.isEmpty() && author.isEmpty()) return@mapNotNull null
            ResearchCollector.Item(title, author, source)
        }
        if (items.isEmpty()) return ToolOutput(ToolStatus.ERROR, "ITEMS_EMPTY: nothing was read")

        // Everything collected goes into the ledger first, so the answer can be checked against it.
        val stored = items.map { item ->
            val entry = ledger.record(
                source = com.dshpocket.agent.core.EvidenceLedger.Source.SCREEN,
                origin = item.source,
                rawText = listOf(item.title, item.author).filter { it.isNotEmpty() }.joinToString(" "),
            )
            if (entry == null) item else item.copy(evidenceId = entry.id)
        }

        val message = ResearchCollector.inboxMessage(query, stored, packageName)
        write(message)
        return ToolOutput(
            ToolStatus.OK,
            JSONObject()
                .put("collected", stored.size)
                .put("inboxSessionId", message.sessionId)
                .put("excludeFromMemory", message.excludeFromMemory)
                .put("evidenceIds", JSONArray(stored.mapNotNull { it.evidenceId }))
                .toString(),
        )
    }
}