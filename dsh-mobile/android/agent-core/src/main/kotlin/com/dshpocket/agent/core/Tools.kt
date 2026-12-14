package com.dshpocket.agent.core

import java.nio.charset.StandardCharsets
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import kotlin.io.path.name

data class ToolOutput(
    val status: ToolStatus,
    val content: String,
    val images: List<ModelImagePart> = emptyList(),
    val deliverable: OfficeDeliverable? = null,
    val playbookObservation: PlaybookObservation? = null,
)

fun interface WorkspaceRichReader {
    fun readIfSupported(file: Path, relativePath: String, pagesSpec: String?): ToolOutput?
}

interface DeadlinePollingTool : AgentTool

interface AgentTool {
    val spec: ToolSpec
    val risk: ToolRisk
    fun execute(call: ToolCall): ToolOutput

    fun prepareWrite(call: ToolCall): PreparedWrite? = null

    /** Tools may narrow execution when the policy allowed the call without approval. */
    fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict): ToolOutput = execute(call)
}

class ToolRegistry(tools: List<AgentTool>, private val packs: SessionToolPacks? = null) {
    private val byName = tools.associateBy { it.spec.name }
    private val definitions = tools.map { it.spec }.sortedBy { it.name }
    val specs: List<ToolSpec> get() = packs?.ordered(definitions) ?: definitions
    fun rejection(name: String) = packs?.rejection(name)

    init {
        require(byName.size == tools.size) { "duplicate tool name" }
    }

    fun find(name: String): AgentTool? = byName[name]?.takeIf { rejection(name) == null }
}

data class ApprovalRequest(
    val runId: String,
    val call: ToolCall,
    val tool: ToolSpec,
    val risk: ToolRisk,
    val digest: String,
    val reason: String,
    val code: String? = null,
    val fileDiff: FileChangePreview? = null,
)

enum class ApprovalDecision {
    ALLOW_ONCE,
    REJECT,
}

fun interface ApprovalGate {
    fun decide(request: ApprovalRequest): ApprovalDecision
}

private fun freezeArgument(value: Any?): Any? = when (value) {
    is Map<*, *> -> java.util.Collections.unmodifiableMap(value.entries.associate { it.key to freezeArgument(it.value) })
    is List<*> -> java.util.Collections.unmodifiableList(value.map(::freezeArgument))
    else -> value
}

/**
 * The only place a tool is allowed to run. Approval binds to the exact tool call
 * id and argument digest; a gate that answers for a different call cannot approve
 * this one because the digest/id are supplied by the executor.
 */
class ActionExecutor(
    val registry: ToolRegistry,
    private val approvals: ApprovalGate,
    /**
     * Optional veto checked before the approval gate. It lets the Android
     * layer reject an action that cannot be performed safely (for example a
     * background display home/recents key) without asking the user first.
     */
    private val preApproval: ((AgentTool, ToolCall) -> ToolOutput?)? = null,
    /**
     * Optional defense-in-depth veto checked after the user's decision and
     * immediately before execution. It lets the Android layer fail closed when
     * the background display disappeared while the approval was pending.
     */
    private val preExecute: ((AgentTool, ToolCall) -> ToolOutput?)? = null,
    /**
     * Optional C2 three-tier safety policy (hard-deny / require-approval / autonomous).
     * When omitted, non-READ tools default to requiring approval.
     */
    private val safetyPolicy: ((AgentTool, ToolCall) -> ActionSafetyPolicy.Verdict)? = null,
    private val maxReadToolRetries: Int = 1,
    private val retryDelayMs: Long = 0L,
) {
    fun evaluateSafety(tool: AgentTool, call: ToolCall): ActionSafetyPolicy.Verdict {
        if (safetyPolicy != null) return safetyPolicy.invoke(tool, call)
        return if (tool.risk == ToolRisk.READ) {
            ActionSafetyPolicy.Verdict(ActionSafetyPolicy.Tier.AUTONOMOUS, "READ_AUTONOMOUS", "read-only tool")
        } else {
            ActionSafetyPolicy.Verdict(
                ActionSafetyPolicy.Tier.REQUIRE_APPROVAL,
                "DEFAULT_APPROVAL",
                "tool ${call.name} requires approval",
            )
        }
    }

    fun requiresApproval(tool: AgentTool, call: ToolCall): Boolean =
        evaluateSafety(tool, call).tier == ActionSafetyPolicy.Tier.REQUIRE_APPROVAL

    fun execute(runId: String, call: ToolCall, batchGuard: (() -> String?)? = null, onExecuting: (() -> Unit)? = null): ToolResult =
        executeFrozen(runId, call.copy(arguments = java.util.Collections.unmodifiableMap(call.arguments.mapValues { freezeArgument(it.value) })), batchGuard, onExecuting)

    private fun executeFrozen(runId: String, call: ToolCall, batchGuard: (() -> String?)?, onExecuting: (() -> Unit)?): ToolResult {
        fun denied(): ToolResult? = registry.rejection(call.name)?.let {
            ToolResult(call.id, call.name, ToolStatus.DENIED, it, digestArguments(call.arguments))
        }
        denied()?.let { return it }
        val tool = registry.find(call.name)
            ?: return ToolResult(call.id, call.name, ToolStatus.ERROR, "unknown tool: ${call.name}", digestArguments(call.arguments))
        var digest = digestArguments(call.arguments)
        var prepared: PreparedWrite? = null
        val pre = preApproval?.invoke(tool, call)
        if (pre != null) return ToolResult(call.id, call.name, pre.status, pre.content, digest)
        val verdict = evaluateSafety(tool, call)
        when (verdict.tier) {
            ActionSafetyPolicy.Tier.HARD_DENY -> {
                return ToolResult(call.id, call.name, ToolStatus.DENIED, "${verdict.code}: ${verdict.reason}", digest)
            }
            ActionSafetyPolicy.Tier.REQUIRE_APPROVAL -> {
                if (batchGuard != null) return ToolResult(call.id, call.name, ToolStatus.DENIED, "APPROVAL_REQUIRED: " + verdict.code, digest)
                val decision = try {
                    if (tool is McpToolAdapter && tool.remoteFilePreview) {
                        val previewDecision = approvals.decide(ApprovalRequest(runId, call, tool.spec, tool.risk, digest,
                            "允许向服务查询目标文件的当前版本？核对预览后会再次确认写入。", "REMOTE_FILE_PREVIEW"))
                        if (previewDecision != ApprovalDecision.ALLOW_ONCE) {
                            return ToolResult(call.id, call.name, ToolStatus.DENIED, "preview rejected", digest)
                        }
                    }
                    prepared = tool.prepareWrite(call)
                    prepared?.let { digest = digestArguments(mapOf("call" to call.arguments, "base" to it.version)) }
                    approvals.decide(
                        ApprovalRequest(
                            runId = runId,
                            call = call,
                            tool = tool.spec,
                            risk = tool.risk,
                            digest = digest,
                            reason = verdict.reason,
                            code = verdict.code,
                            fileDiff = prepared?.preview,
                        ),
                    )
                } catch (error: Exception) {
                    return ToolResult(call.id, call.name, ToolStatus.ERROR, "approval unavailable: ${error.message}", digest)
                }
                if (decision != ApprovalDecision.ALLOW_ONCE) {
                    return ToolResult(call.id, call.name, ToolStatus.DENIED, "approval rejected", digest)
                }
            }
            ActionSafetyPolicy.Tier.AUTONOMOUS -> Unit
        }
        val veto = preExecute?.invoke(tool, call)
        if (veto != null) {
            return ToolResult(call.id, call.name, veto.status, veto.content, digest,
                playbookObservation = veto.playbookObservation,
            )
        }
        if (batchGuard != null) {
            val fresh = evaluateSafety(tool, call)
            val code = when (fresh.tier) {
                ActionSafetyPolicy.Tier.HARD_DENY -> fresh.code
                ActionSafetyPolicy.Tier.REQUIRE_APPROVAL -> "APPROVAL_REQUIRED"
                else -> batchGuard()
            }
            if (code != null) return ToolResult(call.id, call.name, ToolStatus.DENIED, code, digest)
        }
        onExecuting?.invoke()
        var attempt = 0
        val maxAttempts = if (batchGuard == null && tool.risk == ToolRisk.READ && tool !is DeadlinePollingTool) {
            1 + maxReadToolRetries.coerceAtLeast(0)
        } else 1
        while (true) {
            denied()?.let { return it }
            val attemptResult = try {
                val output = prepared?.commit?.invoke() ?: tool.execute(call, verdict)
                ToolResult(
                    callId = call.id,
                    name = call.name,
                    status = output.status,
                    content = output.content,
                    digest = digest,
                    images = if (output.status == ToolStatus.OK) output.images else emptyList(),
                    deliverable = output.deliverable.takeIf { output.status == ToolStatus.OK },
                    playbookObservation = output.playbookObservation,
                )
            } catch (error: Exception) {
                ToolResult(call.id, call.name, ToolStatus.ERROR, "tool error: ${error.message}", digest)
            }
            attempt += 1
            if (
                attempt < maxAttempts &&
                ToolRecoveryPolicy.isRetryableReadError(tool.risk, attemptResult.status, attemptResult.content)
            ) {
                if (retryDelayMs > 0L) {
                    try {
                        Thread.sleep(retryDelayMs)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        return attemptResult
                    }
                }
                continue
            }
            return attemptResult
        }
    }
}

/** Confines tools to one workspace. Resolution is lexical first, then checks existing symlinks. */
class Workspace(root: Path, val officeRenderer: OfficeRenderer? = null, private val published: Workspace? = null) {
    val root: Path = root.toAbsolutePath().normalize().also { Files.createDirectories(it) }

    fun storageForRead(relative: String): Workspace {
        val storage = published ?: return this
        val parts = java.nio.file.Paths.get(relative.replace('\\', '/')).normalize()
        return if (parts.firstOrNull()?.toString() == "sandbox-outputs") storage else this
    }

    internal fun requireWritable(relative: String) {
        require(storageForRead(relative) === this) { "published outputs are read-only. To save a revision, choose a new filename in the workspace root, with no directory prefix." }
    }

    fun list(relative: String): List<Path> {
        val directory = storageForRead(relative).resolve(relative)
        require(Files.isDirectory(directory)) { "not a directory: $relative" }
        val entries = Files.list(directory).use { it.collect(java.util.stream.Collectors.toList()) }
        return if (published != null && directory == root && published.root != root)
            entries.filter { it.fileName.toString() != "sandbox-outputs" } + listOf(published.resolve("sandbox-outputs")) else entries
    }

    fun resolve(relative: String): Path {
        SoulPersonaPolicy.checkPath(relative)
        require(relative.isNotBlank()) { "empty path" }
        require(!relative.startsWith("/") && !relative.startsWith("\\") && !Regex("^[A-Za-z]:").containsMatchIn(relative)) {
            "absolute path is not allowed"
        }
        require(!Files.isSymbolicLink(root)) { "symlink is not allowed" }
        requireWritable(relative)
        val candidate = root.resolve(relative.replace('\\', '/')).normalize()
        require(candidate.startsWith(root)) { "path escapes workspace" }
        var current = root
        for (part in root.relativize(candidate)) {
            current = current.resolve(part)
            if (Files.isSymbolicLink(current)) {
                throw IllegalArgumentException("symlink is not allowed")
            }
        }
        return candidate
    }
}

class WorkspaceReadTool(
    private val workspace: Workspace,
    private val richReader: WorkspaceRichReader? = null,
) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "workspace_read",
        description = "Read a file inside the workspace. Supports UTF-8 text/code files, images (.png/.jpg/.jpeg/.webp/.gif/.bmp/.heic) returned visually, local videos (.mp4/.mov/.m4v/.webm/.mkv/.3gp) sampled as keyframe images with metadata, .pdf documents (rendered visually by page range), and .docx/.xlsx documents. PowerPoint (.pptx) returns a slide outline with titles, text, table excerpts and speaker notes.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to mapOf("type" to "string"),
                "pages" to mapOf(
                    "type" to "string",
                    "description" to "Optional 1-based page or slide range for PDF and PPTX, e.g. '1-3' or '4' (max 4 per call).",
                ),
            ),
            "required" to listOf("path"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val relative = stringArgument(call, "path")
        val storage = workspace.storageForRead(relative)
        val path = storage.resolve(relative)
        require(Files.isRegularFile(path)) { "file not found: ${call.arguments["path"]}" }
        val pagesSpec = (call.arguments["pages"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        if (path.fileName.toString().endsWith(".pptx", ignoreCase = true)) {
            val presentation = OfficeFiles.existing(storage, relative, setOf("pptx"), OfficeFiles.MAX_FILE_BYTES)
            return ToolOutput(ToolStatus.OK, PptOutlineExtractor.readWorkspace(presentation, pagesSpec))
        }
        richReader?.readIfSupported(path, relative, pagesSpec)?.let { return it }
        if (looksBinaryFile(path)) {
            return ToolOutput(
                ToolStatus.ERROR,
                "BINARY_FILE_UNSUPPORTED: '$relative' is a binary file and cannot be decoded as UTF-8 text.",
            )
        }
        val size = Files.size(path)
        require(size <= MAX_TEXT_BYTES) { "file is too large" }
        return ToolOutput(ToolStatus.OK, String(Files.readAllBytes(path), StandardCharsets.UTF_8))
    }

    private fun looksBinaryFile(path: Path): Boolean {
        val sample = ByteArray(4096)
        val n = Files.newInputStream(path).use { it.read(sample) }
        if (n <= 0) return false
        if (n >= 5 &&
            sample[0] == 0x25.toByte() &&
            sample[1] == 0x50.toByte() &&
            sample[2] == 0x44.toByte() &&
            sample[3] == 0x46.toByte() &&
            sample[4] == 0x2D.toByte()
        ) {
            return true // %PDF-
        }
        if (n >= 4) {
            val isPng = sample[0] == 0x89.toByte() && sample[1] == 0x50.toByte() && sample[2] == 0x4E.toByte() && sample[3] == 0x47.toByte()
            val isJpeg = sample[0] == 0xFF.toByte() && sample[1] == 0xD8.toByte() && sample[2] == 0xFF.toByte()
            val isZip = sample[0] == 0x50.toByte() && sample[1] == 0x4B.toByte() && sample[2] == 0x03.toByte() && sample[3] == 0x04.toByte()
            val isGif = sample[0] == 0x47.toByte() && sample[1] == 0x49.toByte() && sample[2] == 0x46.toByte() && sample[3] == 0x38.toByte()
            val isWebp = n >= 12 &&
                sample[0] == 0x52.toByte() && sample[1] == 0x49.toByte() && sample[2] == 0x46.toByte() && sample[3] == 0x46.toByte() &&
                sample[8] == 0x57.toByte() && sample[9] == 0x45.toByte() && sample[10] == 0x42.toByte() && sample[11] == 0x50.toByte()
            if (isPng || isJpeg || isZip || isGif || isWebp) return true
        }
        for (i in 0 until n) {
            if (sample[i].toInt() == 0) return true
        }
        return false
    }
}

class WorkspaceWriteTool(private val workspace: Workspace) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "workspace_write",
        description = "Write text, Markdown, CSV, source code, or HTML to a UTF-8 workspace file.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to mapOf(
                    "type" to "string",
                    "description" to "Writable workspace-relative path. To revise a sandbox export, use a new filename only. The sandbox-outputs/ directory is read-only.",
                ),
                "content" to mapOf("type" to "string"),
            ),
            "required" to listOf("path", "content"),
        ),
    )

    override fun prepareWrite(call: ToolCall) = prepareWorkspaceWrite(workspace, this, call)

    override fun execute(call: ToolCall): ToolOutput = synchronized(workspace) {
        val path = workspace.resolve(stringArgument(call, "path"))
        val content = stringArgument(call, "content")
        val bytes = content.toByteArray(StandardCharsets.UTF_8)
        require(bytes.size <= MAX_TEXT_BYTES) { "content is too large" }
        Files.createDirectories(path.parent)
        val temporary = Files.createTempFile(path.parent, ".agent-write-", ".tmp")
        try {
            Files.write(temporary, bytes)
            try {
                Files.move(temporary, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(temporary, path, StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            Files.deleteIfExists(temporary)
        }
        ToolOutput(ToolStatus.OK, "wrote ${bytes.size} bytes to ${path.name}")
    }
}

class WorkspaceListTool(private val workspace: Workspace) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec(
        name = "workspace_list",
        description = "List files and directories inside the workspace.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf("path" to mapOf("type" to "string")),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val relative = (call.arguments["path"] as? String)?.takeIf { it.isNotBlank() } ?: "."
        val names = workspace.list(relative).map { it.fileName.toString() }.sorted()
        return ToolOutput(ToolStatus.OK, names.joinToString("\n"))
    }
}

class WorkspaceAppendTool(private val workspace: Workspace) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        name = "workspace_append",
        description = "Append UTF-8 notes to a workspace .md or .txt file. Parent folders are created. Include any needed newline in content.",
        parameters = mapOf(
            "type" to "object",
            "properties" to mapOf("path" to mapOf("type" to "string"), "content" to mapOf("type" to "string")),
            "required" to listOf("path", "content"),
        ),
    )

    override fun prepareWrite(call: ToolCall) = prepareWorkspaceWrite(workspace, this, call)

    override fun execute(call: ToolCall): ToolOutput = synchronized(workspace) {
        val content = stringArgument(call, "content")
        val bytes = content.toByteArray(StandardCharsets.UTF_8)
        require(content.isNotBlank() && bytes.size <= MAX_APPEND_BYTES) { "append must contain text within $MAX_APPEND_BYTES UTF-8 bytes" }
        val relative = stringArgument(call, "path")
        val path = OfficeFiles.textAppendPath(workspace, relative)
        val previousSize = if (Files.exists(path, NOFOLLOW_LINKS)) Files.size(path) else 0
        require(previousSize <= MAX_TEXT_BYTES - bytes.size) { "append exceeds $MAX_TEXT_BYTES total bytes" }
        val temporary = Files.createTempFile(path.parent, ".agent-append-", ".tmp")
        try {
            Files.newOutputStream(temporary).use { output ->
                if (previousSize > 0) {
                    val previous = ByteArray(previousSize.toInt())
                    java.io.DataInputStream(Files.newInputStream(path, NOFOLLOW_LINKS)).use { input ->
                        input.readFully(previous)
                        require(input.read() == -1) { "workspace file changed during append" }
                    }
                    output.write(previous)
                }
                output.write(bytes)
            }
            require(OfficeFiles.textAppendPath(workspace, relative) == path) { "workspace changed during append" }
            try {
                Files.move(temporary, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(temporary, path, StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            Files.deleteIfExists(temporary)
        }
        ToolOutput(ToolStatus.OK, "appended ${bytes.size} bytes to $relative (total ${previousSize + bytes.size} bytes)")
    }

    private companion object {
        const val MAX_APPEND_BYTES = 32 * 1024
    }
}

private fun prepareWorkspaceWrite(workspace: Workspace, tool: AgentTool, call: ToolCall): PreparedWrite = synchronized(workspace) {
    val relative = stringArgument(call, "path")
    val content = stringArgument(call, "content")
    require(content.toByteArray().size <= MAX_TEXT_BYTES) { "content is too large" }
    fun target() = if (tool is WorkspaceAppendTool) OfficeFiles.textAppendPath(workspace, relative, createParents = false) else workspace.resolve(relative)
    val path = target()
    val base = fileBase(path)
    val frozen = call.copy(arguments = mapOf("path" to relative, "content" to content))
    PreparedWrite(base.version, previewWrite(relative, base, content, tool is WorkspaceAppendTool)) {
        synchronized(workspace) {
            if (target() != path || fileBase(path).version != base.version) {
                ToolOutput(ToolStatus.DENIED, "STALE_FILE_APPROVAL: file changed; request a new preview")
            } else tool.execute(frozen)
        }
    }
}

private fun stringArgument(call: ToolCall, name: String): String {
    val value = call.arguments[name]
    require(value is String) { "argument $name must be a string" }
    return value
}

private const val MAX_TEXT_BYTES = 256 * 1024
