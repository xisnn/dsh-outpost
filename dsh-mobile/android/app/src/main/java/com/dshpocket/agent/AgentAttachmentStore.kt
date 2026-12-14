package com.dshpocket.agent

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.media.ExifInterface
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.Base64
import android.webkit.MimeTypeMap
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.AttachmentWorkspaceCopies
import com.dshpocket.agent.core.ModelImagePart
import com.dshpocket.agent.core.PdfPreviewCache
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.VideoInspectPolicy
import com.dshpocket.agent.core.Workspace
import com.dshpocket.agent.core.WorkspaceRichReader
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import com.dshpocket.agent.core.OfficePreviewParts

data class AgentAttachmentMeta(
    val id: String,
    val kind: String, // "image" | "file"
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    val localPath: String,
    val uri: String,
    val width: Int? = null,
    val height: Int? = null,
    val pageCount: Int? = null,
    val workspacePath: String? = null,
    val screenSourcePackage: String? = null,
    val screenSummary: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("kind", kind)
        .put("name", name)
        .put("mimeType", mimeType)
        .put("sizeBytes", sizeBytes)
        .put("localPath", localPath)
        .put("uri", uri)
        .apply {
            if (width != null && width > 0) put("width", width)
            if (height != null && height > 0) put("height", height)
            if (pageCount != null && pageCount > 0) put("pageCount", pageCount)
            if (!workspacePath.isNullOrBlank()) put("workspacePath", workspacePath)
            if (!screenSummary.isNullOrBlank()) put("screenSummary", screenSummary)
            if (!screenSourcePackage.isNullOrBlank()) put("screenSourcePackage", screenSourcePackage)
        }

    companion object {
        fun fromJson(obj: JSONObject?): AgentAttachmentMeta? {
            if (obj == null) return null
            val id = obj.optString("id").trim().takeIf { it.isNotEmpty() } ?: return null
            val localPath = obj.optString("localPath").trim().takeIf { it.isNotEmpty() } ?: return null
            val uri = obj.optString("uri").trim().ifEmpty { Uri.fromFile(File(localPath)).toString() }
            val name = obj.optString("name").trim().ifEmpty { File(localPath).name }
            val kind = if (obj.optString("kind") == "image") "image" else "file"
            val mimeType = obj.optString("mimeType").trim()
                .ifEmpty { if (kind == "image") "image/jpeg" else "application/octet-stream" }
            val sizeBytes = obj.optLong("sizeBytes", 0L).coerceAtLeast(0L)
            val width = obj.optInt("width", 0).takeIf { it > 0 }
            val height = obj.optInt("height", 0).takeIf { it > 0 }
            val pageCount = obj.optInt("pageCount", 0).takeIf { it > 0 }
            val workspacePath = obj.optString("workspacePath").trim().takeIf { it.isNotEmpty() }
            return AgentAttachmentMeta(
                id = id,
                kind = kind,
                name = name,
                mimeType = mimeType,
                sizeBytes = sizeBytes,
                localPath = localPath,
                uri = uri,
                width = width,
                height = height,
                pageCount = pageCount,
                workspacePath = workspacePath,
                screenSummary = obj.optString("screenSummary").takeIf { it.isNotBlank() },
                screenSourcePackage = obj.optString("screenSourcePackage").takeIf { it.isNotBlank() },
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<AgentAttachmentMeta> {
            if (array == null) return emptyList()
            val out = mutableListOf<AgentAttachmentMeta>()
            for (i in 0 until array.length()) {
                fromJson(array.optJSONObject(i))?.let { out += it }
            }
            return out
        }
    }
}

/**
 * Owns persistent copies of user-attached images & files for Rurea, downscales model images,
 * renders PDF pages via native [PdfRenderer], mirrors uploaded files into `agent-workspace/uploads/`,
 * and extracts bounded context text from documents and spreadsheets.
 */
class AgentAttachmentStore(
    private val app: Context,
    workspace: Workspace,
    directory: File = File(app.filesDir, "agent-attachments"),
    cacheRoot: File = documentCache(app),
) {
    private val workspaceRoot = workspace.root.toFile()
    private val attachmentsRoot = directory.apply { mkdirs() }
    private val workspaceCopies = AttachmentWorkspaceCopies(workspace, attachmentsRoot)
    private val pdfCache = PdfPreviewCache(File(cacheRoot, "agent-pdf-pages"))

    @Synchronized
    fun stageItems(sessionId: String, items: JSONArray, screens: List<CollectedScreen> = emptyList(),
        beforeRead: () -> Unit = {}, opened: () -> Unit = {}, publishToWorkspace: Boolean = true): JSONArray {
        require(items.length() <= MAX_ATTACHMENTS_PER_MESSAGE) {
            "ATTACHMENTS_LIMIT_EXCEEDED: 单条消息最多上传 $MAX_ATTACHMENTS_PER_MESSAGE 个附件"
        }
        val sessionDir = sessionDirectory(sessionId.ifBlank { "default" })
        return workspaceCopies.stageBatch(sessionDir) { newId ->
            val result = JSONArray()
            for (i in 0 until items.length()) {
                val obj = items.optJSONObject(i)
                    ?: throw IllegalArgumentException("INVALID_ATTACHMENT_ITEM")
                val screen = screens.getOrNull(i)
                val screenSourcePackage = screen?.source
                val rawUri = obj.optString("uri").trim()
                require(rawUri.isNotEmpty()) { "MISSING_ATTACHMENT_URI" }

                val rawName = obj.optString("name").trim().ifEmpty { "attachment_${i + 1}" }
                val safeName = sanitizeFileName(rawName)
                val id = newId()
                if (screen != null) workspaceCopies.markCollectedScreen(sessionDir, id)
                val destFile = File(sessionDir, "${id}_$safeName")
                val declaredMime = obj.optString("mime").trim().takeIf { it.isNotEmpty() }
                val isVideoUpload = VideoInspectPolicy.isVideoPath(safeName) || VideoInspectPolicy.isVideoMime(declaredMime)
                val sizeLimit = if (isVideoUpload) MAX_SINGLE_VIDEO_BYTES else MAX_SINGLE_FILE_BYTES
                val sizeBytes = copySourceWithLimit(rawUri, destFile, beforeRead, opened, sizeLimit)
                val resolvedMime = resolveMimeType(safeName, declaredMime, rawUri)
                val isImage = obj.optString("kind") == "image" || resolvedMime.startsWith("image/")
                val dimensions = if (isImage) {
                    prepareModelImage(destFile, File(sessionDir, "model_$id.jpg"), MAX_MODEL_IMAGE_SIDE_PX, 85)
                } else null
                val pageCount = if (!isImage && isPdf(safeName, resolvedMime)) readPdfPageCount(destFile) else null
                // A captured summary belongs to the draft and must not appear in a running task's workspace.
                val workspacePath = if (publishToWorkspace && screenSourcePackage == null) workspaceCopies.upload(sessionDir, id, safeName, destFile) else null

                result.put(AgentAttachmentMeta(
                    id = id,
                    kind = if (isImage) "image" else "file",
                    name = rawName.take(120),
                    mimeType = resolvedMime,
                    sizeBytes = sizeBytes,
                    localPath = destFile.canonicalPath,
                    uri = Uri.fromFile(destFile).toString(),
                    width = dimensions?.first,
                    height = dimensions?.second,
                    pageCount = pageCount,
                    workspacePath = workspacePath,
                    screenSourcePackage = screenSourcePackage,
                    screenSummary = screen?.summary,
                ).toJson())
            }
            result
        }
    }

    @Synchronized
    fun removeAttachment(id: String): Boolean = workspaceCopies.removeAttachment(id)

    @Synchronized
    fun reapCollectedScreens(retained: Set<String>) = workspaceCopies.reapCollectedScreens(retained)

    @Synchronized
    fun deleteSessionAttachments(sessionId: String, removedIds: Set<String>, retainedIds: Set<String>) =
        workspaceCopies.deleteSessionAttachments(sessionDirectory(sessionId), removedIds, retainedIds)

    internal fun owns(sessionId: String, item: AgentAttachmentMeta): Boolean {
        val file = File(item.localPath).canonicalFile
        return file.parentFile == sessionDirectory(sessionId).canonicalFile && file.name.startsWith(item.id + "_") && file.isFile
    }

    private fun sessionDirectory(id: String): File {
        val segment = sanitizeSegment(id)
        require(segment.isNotBlank() && segment != "." && segment != "..") { "INVALID_SESSION_ID" }
        return File(attachmentsRoot, segment)
    }

    fun renderPdfPages(
        localPath: String,
        maxPages: Int = 15,
        maxSidePx: Int = 1440,
    ): JSONObject = renderPdfFile(verifyAccessibleStoredFile(localPath), maxPages, 0, maxSidePx)

    internal fun renderPdfFile(file: File, maxPages: Int, startPage: Int, maxSidePx: Int = 1440): JSONObject {
        require(startPage >= 0) { "INVALID_PDF_PAGE" }
        val pageLimit = maxPages.coerceIn(1, 25)
        val sideLimit = maxSidePx.coerceIn(1, 1440)
        val cacheKey = sha256Short("3:${file.canonicalPath}:${file.length()}:${file.lastModified()}:$startPage:$pageLimit:$sideLimit")
        return pdfCache.useEntry(cacheKey) { targetDir ->
            val pagesArray = JSONArray()
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
                PdfRenderer(fd).use { renderer ->
                    val total = renderer.pageCount
                    require(startPage < total || (startPage == 0 && total == 0)) { "INVALID_PDF_PAGE" }
                    val endPage = startPage + minOf(total - startPage, pageLimit)
                    for (index in startPage until endPage) {
                        val pageFile = File(targetDir, "page_${index + 1}.jpg")
                        val dims = if (pageFile.isFile && pageFile.length() > 0L) readImageBounds(pageFile) else null
                        val renderedDims = dims ?: renderer.openPage(index).use { page ->
                            val bitmap = renderPdfPageToBitmap(page, sideLimit)
                            try {
                                pdfCache.writePage(pageFile) { out ->
                                    check(bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out)) { "PDF_PREVIEW_ENCODE_FAILED" }
                                }
                                bitmap.width to bitmap.height
                            } finally {
                                bitmap.recycle()
                            }
                        }
                        pagesArray.put(
                            JSONObject()
                                .put("page", index + 1)
                                .put("width", renderedDims.first)
                                .put("height", renderedDims.second)
                                .put("uri", Uri.fromFile(pageFile).toString()),
                        )
                    }
                    JSONObject()
                        .put("ok", true)
                        .put("pageCount", total)
                        .put("renderedCount", pagesArray.length())
                        .put("pages", pagesArray)
                }
            }
        }
    }

    fun buildModelPayload(
        attachments: List<AgentAttachmentMeta>,
        includeImages: Boolean = true,
    ): Pair<String, List<ModelImagePart>> {
        if (attachments.isEmpty()) return "" to emptyList()
        val notes = mutableListOf<String>()
        val imageParts = mutableListOf<ModelImagePart>()

        for (att in attachments) {
            require(att.screenSourcePackage !in AgentSettingsStore(app).blockedPackages()) { "APP_BLOCKED: 屏幕摘要所属应用已禁用" }
            val file = runCatching { verifyAccessibleStoredFile(att.localPath) }.getOrNull()
            if (att.kind == "image") {
                val wsHint = att.workspacePath?.takeIf { it.isNotBlank() }?.let { " (workspacePath=\"$it\")" }.orEmpty()
                notes += "[已附图片: ${att.name}$wsHint]"
                att.screenSummary?.let { notes += "当前屏幕摘要 · "+att.screenSourcePackage+"\n"+it }
                if (att.screenSummary != null && includeImages) {
                    imageParts += requireNotNull(file?.let { encodeModelImage(it, att.id) }) { "无法读取收集图片" }
                } else if (includeImages && file != null) {
                    encodeModelImage(file, att.id)?.let { imageParts += it }
                }
                continue
            }

            if (file == null || !file.isFile) {
                notes += "[ATTACHED_FILE name=\"${att.name}\" missing_local_copy=true]"
                continue
            }

            if (isPdf(att.name, att.mimeType)) {
                val totalPages = att.pageCount ?: readPdfPageCount(file) ?: 0
                val pdfImgs = if (includeImages) renderPdfPagesForModel(file, MAX_PDF_MODEL_PAGES) else emptyList()
                imageParts += pdfImgs
                notes += "[ATTACHED_PDF name=\"${att.name}\" totalPages=$totalPages attachedImagePages=${pdfImgs.size} workspacePath=\"${att.workspacePath ?: ""}\"]"
                continue
            }

            val ext = att.name.substringAfterLast('.', "").lowercase()
            when {
                ext == "docx" -> {
                    val extracted = runCatching { extractDocxText(file) }.getOrNull().orEmpty()
                    if (extracted.isNotBlank()) {
                        mirrorExtractedWorkspaceCopy(att, file, ".txt", extracted)
                        val (clipped, truncated) = clipText(extracted, MAX_TEXT_EXTRACT_CHARS)
                        notes += buildFileBlock(att, clipped, truncated, "DOCX text")
                    } else {
                        notes += "[ATTACHED_FILE name=\"${att.name}\" mime=\"${att.mimeType}\" size=${att.sizeBytes} workspacePath=\"${att.workspacePath ?: ""}\" note=\"Could not extract plain text from DOCX\"]"
                    }
                }

                ext == "xlsx" -> {
                    val extracted = runCatching { extractXlsxTsv(file) }.getOrNull().orEmpty()
                    if (extracted.isNotBlank()) {
                        mirrorExtractedWorkspaceCopy(att, file, ".tsv", extracted)
                        val (clipped, truncated) = clipText(extracted, MAX_SHEET_EXTRACT_CHARS)
                        notes += buildFileBlock(att, clipped, truncated, "XLSX sheets")
                    } else {
                        notes += "[ATTACHED_FILE name=\"${att.name}\" mime=\"${att.mimeType}\" size=${att.sizeBytes} workspacePath=\"${att.workspacePath ?: ""}\" note=\"Spreadsheet has no readable cells\"]"
                    }
                }

                VideoInspectPolicy.isVideoPath(att.name) || VideoInspectPolicy.isVideoMime(att.mimeType) -> {
                    notes += "[ATTACHED_VIDEO name=\"${att.name}\" mime=\"${att.mimeType}\" size=${att.sizeBytes} workspacePath=\"${att.workspacePath ?: ""}\" note=\"Local video copied to workspace uploads/. Call workspace_read(path) for metadata + 6 keyframes, or mount pack 'media' via use_pack(\\\"media\\\") and call video_inspect(path, frames, start_sec, end_sec) for detailed range inspection.\"]"
                }

                isLikelyTextFile(file, att.name, att.mimeType) -> {
                    val raw = runCatching { file.readText(StandardCharsets.UTF_8) }.getOrNull().orEmpty()
                        .removePrefix("\uFEFF")
                    if (raw.isNotBlank()) {
                        val (clipped, truncated) = clipText(raw, MAX_TEXT_EXTRACT_CHARS)
                        notes += buildFileBlock(att, clipped, truncated, "text")
                    } else {
                        notes += "[ATTACHED_FILE name=\"${att.name}\" size=${att.sizeBytes} workspacePath=\"${att.workspacePath ?: ""}\" note=\"Empty text file\"]"
                    }
                }

                else -> {
                    notes += "[ATTACHED_FILE name=\"${att.name}\" mime=\"${att.mimeType}\" size=${att.sizeBytes} workspacePath=\"${att.workspacePath ?: ""}\" note=\"Binary file copied to workspace uploads/; use workspace_list/workspace_read if needed\"]"
                }
            }
        }

        return notes.joinToString("\n\n") to imageParts
    }

    private fun buildFileBlock(
        att: AgentAttachmentMeta,
        content: String,
        truncated: Boolean,
        kindLabel: String,
    ): String {
        val wsAttr = att.workspacePath?.let { " workspacePath=\"$it\"" }.orEmpty()
        val truncNote = if (truncated && !att.workspacePath.isNullOrBlank()) {
            "\n... [truncated; full content saved in workspace ${att.workspacePath} — inspect with workspace_read]"
        } else if (truncated) {
            "\n... [truncated]"
        } else {
            ""
        }
        return "[ATTACHED_FILE_START name=\"${att.name}\" kind=\"$kindLabel\"$wsAttr]\n$content$truncNote\n[ATTACHED_FILE_END]"
    }

    @Synchronized
    private fun mirrorExtractedWorkspaceCopy(att: AgentAttachmentMeta, file: File, suffix: String, content: String) {
        if (att.workspacePath.isNullOrBlank()) return
        runCatching {
            val sessionDir = file.parentFile ?: return
            if (sessionDir.parentFile != attachmentsRoot.canonicalFile || !file.name.startsWith("${att.id}_")) return
            if (!file.isFile) return
            workspaceCopies.mirror(
                sessionDir, att.id, att.workspacePath, suffix,
                content.take(MAX_WORKSPACE_MIRROR_CHARS).toByteArray(StandardCharsets.UTF_8),
            )
        }
    }

    fun workspaceRichReader(): WorkspaceRichReader = WorkspaceRichReader { path, relativePath, pagesSpec ->
        val file = path.toFile()
        if (!file.isFile) return@WorkspaceRichReader null
        val ext = file.name.substringAfterLast('.', "").lowercase()
        if (VideoInspectPolicy.isVideoExtension(ext)) {
            return@WorkspaceRichReader VideoFrameExtractor.inspect(file, relativePath)
        }
        val isSupportedRich = ext in IMAGE_EXTENSIONS || ext == "pdf" || ext == "docx" || ext == "xlsx"
        if (file.length() > MAX_SINGLE_FILE_BYTES) {
            return@WorkspaceRichReader ToolOutput(
                ToolStatus.ERROR,
                "FILE_TOO_LARGE: '$relativePath' exceeds ${MAX_SINGLE_FILE_BYTES / (1024 * 1024)} MB limit",
            )
        }
        if (!isSupportedRich) return@WorkspaceRichReader null

        when {
            ext in IMAGE_EXTENSIONS -> {
                val encoded = decodeAndOrientToWhiteBackedJpeg(file, MAX_MODEL_IMAGE_SIDE_PX, 85)
                    ?: return@WorkspaceRichReader ToolOutput(
                        ToolStatus.ERROR,
                        "IMAGE_DECODE_FAILED: could not decode workspace image '$relativePath'",
                    )
                val (bytes, dims) = encoded
                if (bytes.isEmpty() || bytes.size > 8 * 1024 * 1024) {
                    return@WorkspaceRichReader ToolOutput(
                        ToolStatus.ERROR,
                        "IMAGE_TOO_LARGE: encoded image '$relativePath' exceeds transfer limit",
                    )
                }
                val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                ToolOutput(
                    status = ToolStatus.OK,
                    content = "Loaded workspace image '$relativePath' (${dims.first}x${dims.second}, ${file.length()} bytes).",
                    images = listOf(ModelImagePart(mimeType = "image/jpeg", base64Data = b64)),
                )
            }

            ext == "pdf" -> {
                val totalPages = readPdfPageCount(file)
                    ?: return@WorkspaceRichReader ToolOutput(
                        ToolStatus.ERROR,
                        "PDF_UNREADABLE: failed to open '$relativePath' as PDF",
                    )
                if (totalPages <= 0) {
                    return@WorkspaceRichReader ToolOutput(
                        ToolStatus.ERROR,
                        "PDF_EMPTY: '$relativePath' has 0 pages.",
                    )
                }
                val range = parsePdfPageRange(pagesSpec, totalPages)
                    ?: return@WorkspaceRichReader ToolOutput(
                        ToolStatus.ERROR,
                        "INVALID_PAGES: '$pagesSpec'. Expected 'N' or 'A-B' within 1..$totalPages (max $MAX_WORKSPACE_PDF_PAGES_PER_CALL pages per call).",
                    )
                val (startPage, endPage) = range
                val images = encodePdfPageRange(file, startPage - 1, endPage)
                if (images.isEmpty()) {
                    return@WorkspaceRichReader ToolOutput(
                        ToolStatus.ERROR,
                        "PDF_RENDER_FAILED: could not render pages $startPage..$endPage of '$relativePath'.",
                    )
                }
                val nextHint = if (endPage < totalPages) {
                    " Pass pages=\"${endPage + 1}-${minOf(totalPages, endPage + MAX_WORKSPACE_PDF_PAGES_PER_CALL)}\" to inspect subsequent pages."
                } else {
                    ""
                }
                ToolOutput(
                    status = ToolStatus.OK,
                    content = "Rendered workspace PDF '$relativePath' pages $startPage..$endPage of $totalPages.$nextHint",
                    images = images,
                )
            }

            ext == "docx" -> {
                val extracted = runCatching { extractDocxText(file) }.getOrNull().orEmpty()
                if (extracted.isBlank()) {
                    ToolOutput(ToolStatus.ERROR, "DOCX_EMPTY: could not extract readable text from '$relativePath'.")
                } else {
                    val (clipped, truncated) = clipText(extracted, MAX_TEXT_EXTRACT_CHARS)
                    val suffix = if (truncated) "\n... [truncated at $MAX_TEXT_EXTRACT_CHARS chars]" else ""
                    ToolOutput(ToolStatus.OK, "$clipped$suffix")
                }
            }

            ext == "xlsx" -> {
                val extracted = runCatching { extractXlsxTsv(file) }.getOrNull().orEmpty()
                if (extracted.isBlank()) {
                    ToolOutput(ToolStatus.ERROR, "XLSX_EMPTY: '$relativePath' contains no readable worksheet cells.")
                } else {
                    val (clipped, truncated) = clipText(extracted, MAX_SHEET_EXTRACT_CHARS)
                    val suffix = if (truncated) "\n... [truncated at $MAX_SHEET_EXTRACT_CHARS chars]" else ""
                    ToolOutput(ToolStatus.OK, "$clipped$suffix")
                }
            }

            else -> null
        }
    }

    private fun parsePdfPageRange(spec: String?, totalPages: Int): Pair<Int, Int>? {
        if (spec.isNullOrBlank()) {
            return 1 to minOf(MAX_WORKSPACE_PDF_PAGES_DEFAULT, totalPages)
        }
        val clean = spec.trim()
        clean.toIntOrNull()?.let { single ->
            return if (single in 1..totalPages) single to single else null
        }
        val match = Regex("^(\\d+)\\s*-\\s*(\\d+)$").matchEntire(clean) ?: return null
        val start = match.groupValues[1].toIntOrNull() ?: return null
        val end = match.groupValues[2].toIntOrNull() ?: return null
        if (start < 1 || end < start || end > totalPages) return null
        if (end - start + 1 > MAX_WORKSPACE_PDF_PAGES_PER_CALL) return null
        return start to end
    }

    private fun encodeModelImage(originalFile: File, attachmentId: String): ModelImagePart? {
        val sessionDir = originalFile.parentFile ?: return null
        val cachedModelFile = File(sessionDir, "model_${attachmentId}.jpg")
        val targetFile = if (cachedModelFile.isFile && cachedModelFile.length() > 0L) {
            cachedModelFile
        } else {
            prepareModelImage(originalFile, cachedModelFile, MAX_MODEL_IMAGE_SIDE_PX, 85) ?: return null
            cachedModelFile
        }
        val bytes = runCatching { targetFile.readBytes() }.getOrNull() ?: return null
        if (bytes.isEmpty() || bytes.size > 8 * 1024 * 1024) return null
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return ModelImagePart(mimeType = "image/jpeg", base64Data = b64)
    }

    private fun renderPdfPagesForModel(file: File, maxPages: Int): List<ModelImagePart> =
        encodePdfPageRange(file, startIndexZeroBased = 0, endExclusiveInclusiveOneBased = maxPages)

    private fun encodePdfPageRange(
        file: File,
        startIndexZeroBased: Int,
        endExclusiveInclusiveOneBased: Int,
    ): List<ModelImagePart> = runCatching {
        val out = mutableListOf<ModelImagePart>()
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
            PdfRenderer(fd).use { renderer ->
                val endIndex = minOf(renderer.pageCount, endExclusiveInclusiveOneBased)
                val startIndex = startIndexZeroBased.coerceAtLeast(0)
                for (i in startIndex until endIndex) {
                    renderer.openPage(i).use { page ->
                        val bitmap = renderPdfPageToBitmap(page, MAX_PDF_MODEL_SIDE_PX)
                        try {
                            val baos = ByteArrayOutputStream()
                            bitmap.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                            val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                            out += ModelImagePart("image/jpeg", b64)
                        } finally {
                            bitmap.recycle()
                        }
                    }
                }
            }
        }
        out
    }.getOrDefault(emptyList())

    private fun renderPdfPageToBitmap(page: PdfRenderer.Page, maxSidePx: Int): Bitmap {
        val pageW = page.width.coerceAtLeast(1)
        val pageH = page.height.coerceAtLeast(1)
        val scale = minOf(
            maxSidePx.toFloat() / maxOf(pageW, pageH).toFloat(),
            2.2f,
        )
        val w = (pageW * scale).toInt().coerceAtLeast(1)
        val h = (pageH * scale).toInt().coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        return bitmap
    }

    private fun prepareModelImage(
        src: File,
        destJpeg: File,
        maxSidePx: Int,
        quality: Int,
    ): Pair<Int, Int>? = runCatching {
        val (bytes, dims) = decodeAndOrientToWhiteBackedJpeg(src, maxSidePx, quality) ?: return@runCatching null
        FileOutputStream(destJpeg).use { out -> out.write(bytes) }
        dims
    }.getOrNull()

    private fun decodeAndOrientToWhiteBackedJpeg(
        src: File,
        maxSidePx: Int,
        quality: Int,
    ): Pair<ByteArray, Pair<Int, Int>>? = runCatching {
        val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(src.absolutePath, boundsOpts)
        val rawW = boundsOpts.outWidth
        val rawH = boundsOpts.outHeight
        if (rawW <= 0 || rawH <= 0) return@runCatching null

        var inSampleSize = 1
        while (maxOf(rawW / inSampleSize, rawH / inSampleSize) > maxSidePx * 2) {
            inSampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { this.inSampleSize = inSampleSize }
        val decoded = BitmapFactory.decodeFile(src.absolutePath, decodeOpts) ?: return@runCatching null

        val orientation = runCatching {
            ExifInterface(src.absolutePath).getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL,
            )
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

        val matrix = Matrix()
        val maxDim = maxOf(decoded.width, decoded.height).coerceAtLeast(1)
        if (maxDim > maxSidePx) {
            val s = maxSidePx.toFloat() / maxDim.toFloat()
            matrix.postScale(s, s)
        }
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
        }

        val oriented = if (!matrix.isIdentity) {
            Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        } else {
            decoded
        }
        try {
            val baos = ByteArrayOutputStream()
            if (oriented.hasAlpha()) {
                val whiteBacked = Bitmap.createBitmap(oriented.width, oriented.height, Bitmap.Config.ARGB_8888)
                try {
                    whiteBacked.eraseColor(Color.WHITE)
                    Canvas(whiteBacked).drawBitmap(oriented, 0f, 0f, null)
                    whiteBacked.compress(Bitmap.CompressFormat.JPEG, quality, baos)
                } finally {
                    whiteBacked.recycle()
                }
            } else {
                oriented.compress(Bitmap.CompressFormat.JPEG, quality, baos)
            }
            val swapped = orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
                orientation == ExifInterface.ORIENTATION_ROTATE_270
            val dims = if (swapped) rawH to rawW else rawW to rawH
            baos.toByteArray() to dims
        } finally {
            if (oriented !== decoded) oriented.recycle()
            decoded.recycle()
        }
    }.getOrNull()

    private fun readImageBounds(file: File): Pair<Int, Int>? {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, opts)
        return if (opts.outWidth > 0 && opts.outHeight > 0) opts.outWidth to opts.outHeight else null
    }

    private fun readPdfPageCount(file: File): Int? = runCatching {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
            PdfRenderer(fd).use { it.pageCount }
        }
    }.getOrNull()

    private fun copySourceWithLimit(
        rawUri: String,
        destFile: File,
        beforeRead: () -> Unit,
        opened: () -> Unit,
        limitBytes: Long = MAX_SINGLE_FILE_BYTES,
    ): Long {
        beforeRead()
        val uri = Uri.parse(rawUri)
        val input: InputStream = when (uri.scheme?.lowercase()) {
            "content" -> app.contentResolver.openInputStream(uri)
                ?: throw IllegalArgumentException("CANNOT_OPEN_ATTACHMENT_URI")
            "file", null -> {
                val srcPath = uri.path ?: rawUri
                val srcFile = File(srcPath)
                verifyImportableLocalFile(srcFile).inputStream()
            }
            else -> throw IllegalArgumentException("UNSUPPORTED_ATTACHMENT_SCHEME")
        }
        input.use { stream ->
            opened()
            FileOutputStream(destFile).use { out ->
                val buf = ByteArray(16 * 1024)
                var total = 0L
                while (true) {
                    beforeRead()
                    val read = stream.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > limitBytes) {
                        runCatching { destFile.delete() }
                        throw IllegalArgumentException(
                            "ATTACHMENT_TOO_LARGE: 单个文件不能超过 ${limitBytes / (1024 * 1024)} MB",
                        )
                    }
                    out.write(buf, 0, read)
                }
                return total
            }
        }
    }

    private fun verifyImportableLocalFile(file: File): File {
        val canon = file.canonicalFile
        require(canon.isFile) { "ATTACHMENT_FILE_NOT_FOUND" }
        val appDataRoot = app.filesDir.parentFile?.canonicalPath
        if (appDataRoot != null) {
            val forbiddenDirs = listOf("shared_prefs", "databases", "datastore", "no_backup")
            for (sub in forbiddenDirs) {
                val forbidden = File(appDataRoot, sub).canonicalPath
                if (isSameOrChild(canon, forbidden)) {
                    throw SecurityException("ATTACHMENT_PATH_DENIED")
                }
            }
            val filesCanon = app.filesDir.canonicalPath
            if (isSameOrChild(canon, filesCanon)) {
                val allowedInternal = listOf(
                    File(app.filesDir, "outpost-share-inbox-v1").canonicalPath,
                    attachmentsRoot.canonicalPath,
                    workspaceRoot.canonicalPath,
                )
                if (allowedInternal.none { isSameOrChild(canon, it) }) {
                    throw SecurityException("ATTACHMENT_PATH_DENIED")
                }
            }
            val codeCacheCanon = app.codeCacheDir.canonicalPath
            if (isSameOrChild(canon, codeCacheCanon)) {
                throw SecurityException("ATTACHMENT_PATH_DENIED")
            }
        }
        return canon
    }

    private fun verifyAccessibleStoredFile(path: String): File {
        val canon = File(path).canonicalFile
        require(canon.isFile) { "ATTACHMENT_NOT_FOUND" }
        val allowedRoots = listOf(attachmentsRoot.canonicalPath, workspaceRoot.canonicalPath)
        if (allowedRoots.none { isSameOrChild(canon, it) }) {
            throw SecurityException("ATTACHMENT_PATH_DENIED")
        }
        return canon
    }

    private fun isSameOrChild(target: File, rootPath: String): Boolean {
        val p = target.canonicalPath
        return p == rootPath || p.startsWith(rootPath + File.separator)
    }

    private fun resolveMimeType(fileName: String, declared: String?, rawUri: String): String {
        if (!declared.isNullOrBlank() && declared != "application/octet-stream" && declared != "*/*") {
            return declared
        }
        runCatching {
            val uri = Uri.parse(rawUri)
            if (uri.scheme.equals("content", ignoreCase = true)) {
                app.contentResolver.getType(uri)?.takeIf { it.isNotBlank() && it != "*/*" }?.let { return it }
            }
        }
        val ext = fileName.substringAfterLast('.', "").lowercase()
        if (ext.isNotEmpty()) {
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let { return it }
        }
        return when (ext) {
            "md", "markdown" -> "text/markdown"
            "json", "jsonc" -> "application/json"
            "csv" -> "text/csv"
            "tsv" -> "text/tab-separated-values"
            "pdf" -> "application/pdf"
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            else -> VideoInspectPolicy.MIME_BY_EXTENSION[ext] ?: "application/octet-stream"
        }
    }

    private fun extractDocxText(file: File): String {
        val docBytes = OfficePreviewParts.open(file.toPath()).use { it.read("word/document.xml", MAX_XML_ENTRY_BYTES) } ?: return ""
        val factory = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }
        val parser = factory.newPullParser()
        parser.setInput(ByteArrayInputStream(docBytes), "UTF-8")
        val sb = StringBuilder()
        var event = parser.eventType
        while (event != XmlPullParser.END_DOCUMENT) {
            when (event) {
                XmlPullParser.START_TAG -> {
                    val local = parser.name.substringAfterLast(':')
                    when (local) {
                        "tab" -> sb.append('\t')
                        "br", "cr" -> sb.append('\n')
                    }
                }
                XmlPullParser.TEXT -> sb.append(parser.text)
                XmlPullParser.END_TAG -> {
                    val local = parser.name.substringAfterLast(':')
                    when (local) {
                        "p", "tr" -> if (sb.isNotEmpty() && sb.last() != '\n') sb.append('\n')
                        "tc" -> sb.append('\t')
                    }
                }
            }
            event = parser.next()
        }
        return sb.toString().replace(Regex("\\n{3,}"), "\n\n").trim()
    }

    private fun extractXlsxTsv(file: File): String = OfficePreviewParts.open(file.toPath()).use { parts ->
        val sharedStrings = parts.read("xl/sharedStrings.xml", MAX_XML_ENTRY_BYTES)?.let(::parseSharedStrings).orEmpty()
        val sheets = parts.names.filter { it.startsWith("xl/worksheets/sheet") && it.endsWith(".xml") }.sortedBy(::sheetOrderKey)
        val out = StringBuilder()
        for (sheet in sheets) {
            if (out.length > MAX_SHEET_EXTRACT_CHARS) break
            val remaining = MAX_SHEET_EXTRACT_CHARS + 1 - out.length
            val rows = parseWorksheetRows(requireNotNull(parts.read(sheet, MAX_XML_ENTRY_BYTES)), sharedStrings, 160, remaining)
            if (rows.isEmpty()) continue
            out.append("=== ").append(sheet.substringAfterLast('/').removeSuffix(".xml")).append(" ===\n")
            for (row in rows) out.append(row.joinToString("\t")).append('\n')
            out.append('\n')
        }
        out.toString().trim().take(MAX_SHEET_EXTRACT_CHARS + 1)
    }

    private fun parseSharedStrings(bytes: ByteArray): List<String> {
        val list = mutableListOf<String>()
        val parser = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }.newPullParser()
        parser.setInput(ByteArrayInputStream(bytes), "UTF-8")
        var inSi = false
        var inText = false
        val current = StringBuilder()
        var event = parser.eventType
        while (event != XmlPullParser.END_DOCUMENT) {
            when (event) {
                XmlPullParser.START_TAG -> {
                    val local = parser.name.substringAfterLast(':')
                    if (local == "si") {
                        inSi = true
                        current.setLength(0)
                    } else if (inSi && local == "t") {
                        inText = true
                    }
                }
                XmlPullParser.TEXT -> if (inSi && inText) current.append(parser.text)
                XmlPullParser.END_TAG -> {
                    val local = parser.name.substringAfterLast(':')
                    if (local == "t") {
                        inText = false
                    } else if (local == "si") {
                        list += current.toString()
                        inSi = false
                    }
                }
            }
            event = parser.next()
        }
        return list
    }

    private fun parseWorksheetRows(
        bytes: ByteArray,
        sharedStrings: List<String>,
        maxRows: Int,
        charBudget: Int,
    ): List<List<String>> {
        var remaining = charBudget
        var rowChars = 0
        val rows = mutableListOf<List<String>>()
        val parser = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }.newPullParser()
        parser.setInput(ByteArrayInputStream(bytes), "UTF-8")
        var currentRow = mutableListOf<String>()
        var cellType: String? = null
        var inValue = false
        var inInlineText = false
        val cellBuf = StringBuilder()
        var event = parser.eventType
        while (event != XmlPullParser.END_DOCUMENT) {
            when (event) {
                XmlPullParser.START_TAG -> {
                    val local = parser.name.substringAfterLast(':')
                    when (local) {
                        "row" -> { currentRow = mutableListOf(); rowChars = 0 }
                        "c" -> {
                            cellType = parser.getAttributeValue(null, "t")
                            cellBuf.setLength(0)
                        }
                        "v" -> inValue = true
                        "t" -> if (cellType == "inlineStr") inInlineText = true
                    }
                }
                XmlPullParser.TEXT -> if (inValue || inInlineText) cellBuf.append(parser.text)
                XmlPullParser.END_TAG -> {
                    val local = parser.name.substringAfterLast(':')
                    when (local) {
                        "v" -> inValue = false
                        "t" -> inInlineText = false
                        "c" -> {
                            val raw = cellBuf.toString()
                            val value = if (cellType == "s") {
                                raw.trim().toIntOrNull()?.let { sharedStrings.getOrNull(it) } ?: raw
                            } else {
                                raw
                            }
                            if (currentRow.size < 16_384 && rowChars < remaining) {
                                val excerpt = value.trim().replace(Regex("[\\r\\n\\t]+"), " ").take(remaining - rowChars)
                                currentRow += excerpt
                                rowChars += excerpt.length + 1
                            }
                            cellType = null
                        }
                        "row" -> {
                            if (currentRow.any { it.isNotEmpty() }) {
                                rows += currentRow.toList()
                                remaining -= rowChars
                                if (remaining <= 0 || rows.size >= maxRows) break
                            }
                        }
                    }
                }
            }
            event = parser.next()
        }
        return rows
    }

    private fun isLikelyTextFile(file: File, name: String, mimeType: String): Boolean {
        if (mimeType.startsWith("text/") || mimeType == "application/json" || mimeType == "application/xml") {
            return true
        }
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext in KNOWN_TEXT_EXTENSIONS) return true
        val sample = ByteArray(4096)
        val n = runCatching { file.inputStream().use { it.read(sample) } }.getOrDefault(0)
        if (n <= 0) return true
        var suspect = 0
        for (i in 0 until n) {
            val b = sample[i].toInt() and 0xFF
            if (b == 0) return false
            if (b < 0x09 || (b in 0x0E..0x1F && b != 0x1B)) suspect += 1
        }
        return suspect * 100 / n < 3
    }

    private fun clipText(text: String, maxChars: Int): Pair<String, Boolean> {
        if (text.length <= maxChars) return text to false
        return text.take(maxChars) to true
    }

    private fun isPdf(name: String, mimeType: String): Boolean =
        mimeType.equals("application/pdf", ignoreCase = true) ||
            name.substringAfterLast('.', "").equals("pdf", ignoreCase = true)

    private fun sheetOrderKey(path: String): Int =
        Regex("sheet(\\d+)\\.xml$").find(path)?.groupValues?.get(1)?.toIntOrNull() ?: Int.MAX_VALUE

    private fun sanitizeFileName(raw: String): String {
        val base = raw.substringAfterLast('/').substringAfterLast('\\').trim()
        val cleaned = base.replace(Regex("[^A-Za-z0-9._\\-\\u4e00-\\u9fa5]"), "_")
        return cleaned.trim('.').ifBlank { "file_${System.currentTimeMillis()}" }.take(80)
    }

    private fun sanitizeSegment(raw: String): String =
        raw.replace(Regex("[^A-Za-z0-9._-]"), "_").take(48)

    private fun sha256Short(value: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(StandardCharsets.UTF_8))
        return bytes.take(10).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    companion object {
        const val MAX_ATTACHMENTS_PER_MESSAGE = 6
        const val MAX_SINGLE_FILE_BYTES = 20L * 1024 * 1024
        const val MAX_SINGLE_VIDEO_BYTES = 100L * 1024 * 1024
        const val MAX_MODEL_IMAGE_SIDE_PX = 1568
        const val MAX_PDF_MODEL_PAGES = 5
        const val MAX_WORKSPACE_PDF_PAGES_DEFAULT = 3
        const val MAX_WORKSPACE_PDF_PAGES_PER_CALL = 4
        const val MAX_PDF_MODEL_SIDE_PX = 1360
        const val MAX_TEXT_EXTRACT_CHARS = 16_000
        const val MAX_SHEET_EXTRACT_CHARS = 12_000
        const val MAX_WORKSPACE_MIRROR_CHARS = 100_000
        private const val MAX_XML_ENTRY_BYTES = 4 * 1024 * 1024

        private val IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif")

        private val KNOWN_TEXT_EXTENSIONS = setOf(
            "txt", "md", "markdown", "json", "jsonc", "csv", "tsv", "log",
            "yaml", "yml", "toml", "ini", "xml", "html", "htm", "css",
            "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "sh", "ps1", "sql",
            "kt", "kts", "java", "c", "cpp", "h", "go", "rs", "rb", "php", "swift",
            "gradle", "properties",
        )
    }
}
