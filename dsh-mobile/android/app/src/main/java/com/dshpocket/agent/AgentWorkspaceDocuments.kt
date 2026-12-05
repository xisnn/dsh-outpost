package com.dshpocket.agent

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.ActivityOptions
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Base64
import android.util.Base64OutputStream
import android.view.Display
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import com.dshpocket.SplashActivity
import com.dshpocket.agent.core.OfficeFiles
import com.dshpocket.agent.core.MediaPipeline
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.PptOutlineExtractor
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.WeChatFileTransfer
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.channels.Channels
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.CRC32
import java.util.zip.ZipException
import java.util.zip.ZipFile

/** Workspace document preview, public export and sharing. */
internal class AgentWorkspaceDocuments(
    private val context: Context,
    private val attachments: AgentAttachmentStore,
    private val library: com.dshpocket.agent.core.OutputLibrary,
    private val cacheRoot: File = documentCache(context),
) {

    private val main = Handler(Looper.getMainLooper())
    private val inFlight = AtomicBoolean()
    private data class PendingWeChatFile(val name: String, val displayId: Int, val expiresAt: Long)
    private var pendingWeChatFile: PendingWeChatFile? = null
    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "dsh-workspace-documents").apply { isDaemon = true }
    }

    fun read(path: String, promise: Promise) = submit(path, promise) { document ->
        val primaryPart = when (document.extension) {
            "docx" -> "word/document.xml"
            "xlsx" -> "xl/workbook.xml"
            else -> throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "请使用 PowerPoint 或 PDF 专用预览")
        }
        // Inspect and encode the same bytes even if the workspace document is replaced.
        val snapshot = Files.createTempFile(cacheRoot.toPath(), "rurea-preview-", ".tmp")
        val encoded = try {
            Files.newOutputStream(snapshot).use { copy(document.source, it) }
            validatePreview(snapshot, primaryPart)
            val encodedLength = ((Files.size(snapshot) + 2) / 3 * 4).toInt()
            val bytes = ByteArrayOutputStream(encodedLength)
            Base64OutputStream(bytes, Base64.NO_WRAP).use { copy(snapshot, it) }
            bytes.toString(Charsets.US_ASCII.name())
        } finally {
            snapshot.toFile().delete()
        }
        resolve(promise, encoded)
    }

    fun readPptOutline(path: String, promise: Promise) = submit(path, promise) { document ->
        if (document.extension != "pptx") throw invalidPackage()
        val snapshot = Files.createTempFile(cacheRoot.toPath(), "rurea-ppt-outline-", ".tmp")
        val outline = try {
            Files.newOutputStream(snapshot).use { copy(document.source, it) }
            PptOutlineExtractor.extract(snapshot)
        } catch (error: IllegalArgumentException) {
            throw invalidPackage(error)
        } finally {
            snapshot.toFile().delete()
        }
        resolve(promise, outline)
    }

    fun renderPdf(path: String, maxPages: Int, startPage: Int, promise: Promise) = submit(path, promise) { document ->
        if (document.extension != "pdf") throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "请选择 PDF 文件")
        val result = attachments.renderPdfFile(document.source.toFile(), maxPages, startPage)
        resolve(promise, result.toString())
    }

    fun save(path: String, promise: Promise) = submit(path, promise) { document ->
        resolve(promise, export(document).toString())
    }

    fun share(path: String, promise: Promise) = choose(path, promise, Intent.ACTION_SEND)

    fun openMedia(path: String, promise: Promise) = choose(path, promise, Intent.ACTION_VIEW, true)

    fun open(path: String, promise: Promise) = choose(path, promise, Intent.ACTION_VIEW)

    fun outboundTools(): List<AgentTool> = listOf(
        outboundTool("workspace_export_public", "Publish a workspace document to Download/Rurea. Optionally identify the installed app where you will select it for delivery.") { document, target ->
            if (target != null && context.packageManager.getLaunchIntentForPackage(target) == null) {
                throw DocumentError("WORKSPACE_DOCUMENT_NO_TARGET", "Cannot open $target for file selection. Omit targetPackage to export only.")
            }
            export(document).apply { if (target != null) put("targetPackage", target) }
        },
        outboundTool("phone_share_file", "Share a workspace document, video, image or audio file. An optional targetPackage opens a receiver in that app. This does not confirm delivery.") { document, target ->
            launchAgentShare(document, target)
        },
    )

    private fun outboundTool(
        name: String,
        description: String,
        operation: (Document, String?) -> JSONObject,
    ): AgentTool = object : AgentTool {
        override val risk = ToolRisk.WRITE
        override val spec = ToolSpec(name, description, mapOf(
            "type" to "object",
            "properties" to mapOf(
                "path" to mapOf("type" to "string", "description" to if (name == "phone_share_file")
                    "Relative workspace document, video, image or audio path." else "Relative workspace .md, .txt, .docx, .xlsx, .pptx or .pdf path."),
                "targetPackage" to mapOf("type" to "string", "description" to "Optional Android package of the intended file receiver."),
            ),
            "required" to listOf("path"),
            "additionalProperties" to false,
        ))

        override fun execute(call: ToolCall): ToolOutput = try {
            val path = call.arguments["path"] as? String ?: throw IllegalArgumentException("path must be a string")
            val target = call.arguments["targetPackage"]?.let {
                require(it is String && PACKAGE_NAME.matches(it)) { "invalid targetPackage" }
                it
            }
            val document = resolveDocument(path, outbound = true, allowMedia = name == "phone_share_file")
            val result = operation(document, target)
            ToolOutput(ToolStatus.OK, result.toString())
        } catch (error: DocumentError) {
            val denied = error.code in setOf("APP_BLOCKED", "PAYMENT_HARD_DENIED")
            ToolOutput(if (denied) ToolStatus.DENIED else ToolStatus.ERROR, "${error.code}: ${error.message}")
        }
    }

    private val lifecycle = Any()

    fun close() = synchronized(lifecycle) { executor.shutdown() }

    @Synchronized
    fun pendingWeChatDocument(displayId: Int): String? = pendingWeChatFile
        ?.takeIf { it.displayId == displayId && it.expiresAt > SystemClock.elapsedRealtime() }
        ?.name

    @Synchronized
    fun consumeWeChatDocument(displayId: Int, name: String): Boolean {
        if (pendingWeChatDocument(displayId) != name) return false
        pendingWeChatFile = null
        return true
    }

    @Synchronized
    fun clearPendingWeChatDocument() {
        pendingWeChatFile = null
    }

    private fun submit(path: String, promise: Promise, media: Boolean = false, operation: (Document) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            promise.reject("AGENT_UNSUPPORTED", "当前 Android 版本不支持工作区文档")
            return
        }
        if (!inFlight.compareAndSet(false, true)) {
            promise.reject("WORKSPACE_DOCUMENT_BUSY", "正在处理另一份文档，请稍后重试")
            return
        }
        try {
            executor.execute {
                try {
                    synchronized(lifecycle) {
                        if (executor.isShutdown) throw noActivity()
                        operation(resolveDocument(path, allowMedia = media))
                    }
                } catch (error: Exception) {
                    reject(promise, error)
                }
            }
        } catch (error: RejectedExecutionException) {
            reject(promise, error)
        }
    }

    private fun resolveDocument(relativePath: String, outbound: Boolean = false, allowMedia: Boolean = false): Document {
        val workspace = library.storageFor(relativePath)
        val mediaMime = MediaPipeline.mime(relativePath).takeIf { allowMedia }
        val source = try {
            when {
                mediaMime != null -> MediaPipeline.source(workspace, relativePath)
                outbound -> OfficeFiles.resolveOutbound(workspace, relativePath)
                else -> OfficeFiles.resolve(workspace, relativePath)
            }
        } catch (error: IllegalArgumentException) {
            throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "工作区文档不存在或路径无效", error)
        }
        val name = source.fileName.toString()
        val extension = name.substringAfterLast('.').lowercase(Locale.ROOT)
        val mime = mediaMime ?: when (extension) {
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            "pdf" -> "application/pdf"
            "md" -> "text/markdown"
            "txt" -> "text/plain"
            else -> throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "仅支持 DOCX、XLSX、PPTX 和 PDF 文档")
        }
        val sanitized = name.substringBeforeLast('.')
            .map { if (it.isISOControl() || it in INVALID_FILENAME_CHARACTERS) '_' else it }
            .joinToString("")
            .trim()
            .trimStart('.')
            .take(72)
        // Leave room for extensions and duplicate suffixes even for multibyte names.
        val stem = if (sanitized.lastOrNull()?.isHighSurrogate() == true) sanitized.dropLast(1) else sanitized
        return Document(source, stem.trim().ifBlank { "document" }, extension, mime)
    }

    private fun copy(source: Path, output: OutputStream, limit: Long = OfficeFiles.MAX_FILE_BYTES): Long {
        val channel = Files.newByteChannel(source, StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)
        Channels.newInputStream(channel).use { input ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var total = 0L
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                total += count
                if (total > limit) tooLarge()
                output.write(buffer, 0, count)
            }
            if (total == 0L) throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "工作区文档为空")
            return total
        }
    }

    private fun export(document: Document): JSONObject =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) saveToMediaStore(document) else saveToPublicDownloads(document)

    private fun validatePreview(snapshot: Path, primaryPart: String) {
        try {
            ZipFile(snapshot.toFile()).use { zip ->
                if (zip.size() > MAX_PREVIEW_ENTRIES) tooLarge()
                val primary = zip.getEntry(primaryPart)
                if (primary == null || primary.isDirectory || primary.size <= 0L) throw invalidPackage()
                val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                val names = mutableSetOf<String>()
                var total = 0L
                for (entry in zip.entries()) {
                    if (!names.add(entry.name)) throw invalidPackage()
                    if (entry.size > MAX_PREVIEW_EXPANDED_BYTES - total) tooLarge()
                    var size = 0L
                    val checksum = CRC32()
                    zip.getInputStream(entry).use { input ->
                        while (true) {
                            val count = input.read(buffer)
                            if (count == -1) break
                            size += count
                            if (size > MAX_PREVIEW_EXPANDED_BYTES - total) tooLarge()
                            checksum.update(buffer, 0, count)
                        }
                    }
                    if (size != entry.size || checksum.value != entry.crc) throw invalidPackage()
                    total += size
                }
            }
        } catch (error: ZipException) {
            throw invalidPackage(error)
        } catch (error: EOFException) {
            throw invalidPackage(error)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveToMediaStore(document: Document): JSONObject {
        val resolver = context.contentResolver
        val downloads = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, document.name)
            put(MediaStore.MediaColumns.MIME_TYPE, document.mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$DOWNLOAD_LOCATION/")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(downloads, values) ?: throw IOException("Could not create download")
        try {
            val output = resolver.openOutputStream(uri, "w") ?: throw IOException("Could not open download")
            val size = output.use { copy(document.source, it) }
            val published = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            if (resolver.update(uri, published, null, null) != 1) throw IOException("Could not publish download")
            val name = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
                ?: throw IOException("Could not verify published download name")
            return savedDocument(name, uri, size)
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }

    @Suppress("DEPRECATION")
    private fun saveToPublicDownloads(document: Document): JSONObject {
        if (context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            throw DocumentError("WORKSPACE_DOCUMENT_PERMISSION_REQUIRED", "保存到下载目录需要存储权限")
        }
        val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).canonicalFile
        val directory = File(downloads, "Rurea")
        if (directory.canonicalFile != directory || (!directory.mkdirs() && !directory.isDirectory)) {
            throw IOException("Could not open Downloads/Rurea")
        }
        for (index in 0 until 1000) {
            val name = if (index == 0) document.name else "${document.stem} ($index).${document.extension}"
            val file = File(directory, name)
            val output = try {
                Files.newOutputStream(file.toPath(), StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
            } catch (_: FileAlreadyExistsException) {
                continue
            }
            val size = try {
                output.use { copy(document.source, it) }
            } catch (error: Exception) {
                file.delete()
                throw error
            }
            MediaScannerConnection.scanFile(context, arrayOf(file.path), arrayOf(document.mime), null)
            return savedDocument(name, Uri.fromFile(file), size)
        }
        throw IOException("Could not create a unique download")
    }

    private fun savedDocument(name: String, uri: Uri, size: Long): JSONObject = JSONObject()
        .put("name", name)
        .put("location", DOWNLOAD_LOCATION)
        .put("path", "$DOWNLOAD_LOCATION/$name")
        .put("sizeBytes", size)
        .put("uri", uri.toString())

    private fun choose(path: String, promise: Promise, action: String, media: Boolean = false) = submit(path, promise, media) { document ->
        val file = stage(document)
        try {
            val intent = documentIntent(document, file, action)
            if (!main.post { synchronized(lifecycle) { launchChooser(intent, file, promise) } }) throw noActivity()
        } catch (error: Exception) {
            discard(file)
            throw error
        }
    }

    private fun documentIntent(document: Document, file: File, action: String): Intent {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.provider", file)
        check(uri.pathSegments.firstOrNull() == FILE_PROVIDER_ROOT)
        return Intent(action).apply {
            if (action == Intent.ACTION_SEND) {
                type = document.mime
                putExtra(Intent.EXTRA_STREAM, uri)
            } else {
                setDataAndType(uri, document.mime)
            }
            clipData = ClipData.newRawUri(document.name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    private fun launchAgentShare(document: Document, targetPackage: String?): JSONObject {
        clearPendingWeChatDocument()
        val displayId = PhoneBridge.shareDisplayId()
        if (displayId < Display.DEFAULT_DISPLAY) throw shareDisplayUnavailable()
        fun checkAccess() {
            val blocked = AgentSettingsStore(context).blockedPackages()
            val foreground = OutpostAccessibilityService.instance?.snapshot(displayId)?.packageName
            if (targetPackage in blocked || foreground in blocked) throw DocumentError("APP_BLOCKED", "Application access is disabled")
            if (com.dshpocket.agent.core.AppCatalog.isPaymentRestricted(targetPackage.orEmpty()) ||
                com.dshpocket.agent.core.AppCatalog.isPaymentRestricted(foreground.orEmpty())) {
                throw DocumentError("PAYMENT_HARD_DENIED", "Payment or banking app is restricted")
            }
            if (PhoneBridge.isCancelled() || PhoneBridge.shareDisplayId() != displayId) throw shareDisplayUnavailable()
        }
        checkAccess()
        val file = stage(document)
        try {
            val send = documentIntent(document, file, Intent.ACTION_SEND).setPackage(targetPackage)
            val receiver = when {
                shareHandlerExists(send) -> send
                targetPackage != null -> documentIntent(document, file, Intent.ACTION_VIEW).setPackage(targetPackage)
                    .takeIf(::shareHandlerExists) ?: throw shareHandlerUnavailable(targetPackage)
                else -> throw shareHandlerUnavailable(targetPackage)
            }
            val launch = if (targetPackage != null) receiver else chooser(receiver)
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            // Task reuse can bring an earlier file receiver forward without delivering this URI.
            if (targetPackage != null) launch.addFlags(Intent.FLAG_ACTIVITY_MULTIPLE_TASK)
            if (PhoneBridge.shareDisplayId() != displayId) throw shareDisplayUnavailable()
            if (displayId != Display.DEFAULT_DISPLAY) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
                    context.getSystemService(DisplayManager::class.java)?.getDisplay(displayId) == null
                ) throw shareDisplayUnavailable()
                val directAllowed = context.getSystemService(ActivityManager::class.java)
                    ?.isActivityStartAllowedOnDisplay(context, displayId, launch) == true
                if (directAllowed) {
                    checkAccess()
                    PhoneBridge.beginRun(true)
                    context.startActivity(launch, ActivityOptions.makeBasic().setLaunchDisplayId(displayId).toBundle())
                } else if (targetPackage != null) {
                    // Android 12 shell-owned virtual displays with FLAG_OWN_CONTENT_ONLY reject app-UID
                    // cross-display startActivity; grant read URI permission explicitly to targetPackage
                    // and launch onto the exact virtual display through the shell display owner.
                    val shareUri = receiver.clipData?.getItemAt(0)?.uri ?: throw shareDisplayUnavailable()
                    val shareAction = receiver.action ?: Intent.ACTION_SEND
                    checkAccess()
                    context.grantUriPermission(targetPackage, shareUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    try {
                        checkAccess()
                        PhoneBridge.beginRun(true)
                        if (PhoneBridge.backgroundShare(displayId, targetPackage, shareAction, shareUri.toString(), document.mime) != "OK") {
                            throw shareDisplayUnavailable()
                        }
                    } catch (failure: Exception) {
                        runCatching { context.revokeUriPermission(targetPackage, shareUri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
                        throw failure
                    }
                } else {
                    throw shareDisplayUnavailable()
                }
            } else {
                checkAccess()
                context.startActivity(launch)
            }
            if (targetPackage == WeChatFileTransfer.PACKAGE && MediaPipeline.mime(document.name) == null) synchronized(this) {
                pendingWeChatFile = PendingWeChatFile(document.name, displayId, SystemClock.elapsedRealtime() + TimeUnit.MINUTES.toMillis(2))
            }
            return JSONObject()
                .put("status", "launch_requested")
                .put("name", document.name)
                .put("sizeBytes", file.length())
                .put("displayId", displayId)
                .put("intentAction", receiver.action)
                .put("targetPackage", targetPackage ?: JSONObject.NULL)
        } catch (error: Exception) {
            discard(file)
            when (error) {
                is ActivityNotFoundException -> throw shareHandlerUnavailable(targetPackage)
                is SecurityException, is IllegalArgumentException -> if (displayId != Display.DEFAULT_DISPLAY) throw shareDisplayUnavailable()
            }
            throw error
        }
    }

    private fun shareHandlerExists(intent: Intent): Boolean = context.packageManager
        .queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        .any { it.activityInfo.packageName != context.packageName && it.activityInfo.exported }

    private fun shareHandlerUnavailable(targetPackage: String?) = DocumentError(
        "WORKSPACE_DOCUMENT_NO_HANDLER",
        "${targetPackage ?: "没有应用"} 未提供此文件类型的分享接收页。可先用 workspace_export_media 或 workspace_export_public 导出，再在目标 App 内选择文件。",
    )

    private fun shareDisplayUnavailable() = DocumentError(
        "SHARE_BACKGROUND_DISPLAY_UNAVAILABLE",
        "系统未允许在当前副屏打开分享。可先用 workspace_export_media 或 workspace_export_public 导出，再在目标 App 内选择文件。",
    )

    private fun chooser(intent: Intent): Intent {
        val sharing = intent.action == Intent.ACTION_SEND
        return Intent.createChooser(intent, if (sharing) "分享文档" else "打开文档").apply {
            if (sharing) putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context, SplashActivity::class.java)))
        }
    }

    private fun stage(document: Document): File {
        val root = File(File(context.cacheDir, STAGING_DIRECTORY), cacheRoot.name)
        Files.createDirectories(root.toPath())
        val expiresBefore = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1)
        root.listFiles()?.forEach { directory ->
            if (directory.lastModified() < expiresBefore) directory.deleteRecursively()
        }
        if ((root.list()?.size ?: 0) >= MAX_STAGED_DOCUMENTS) {
            throw DocumentError("WORKSPACE_DOCUMENT_BUSY", "临时文档缓存已满，请稍后重试")
        }
        val directory = Files.createTempDirectory(root.toPath(), "document-").toFile()
        val file = File(directory, document.name)
        try {
            val limit = if (MediaPipeline.mime(document.name) != null) MediaPipeline.MAX_BYTES else OfficeFiles.MAX_FILE_BYTES
            file.outputStream().use { copy(document.source, it, limit) }
            return file
        } catch (error: Exception) {
            discard(file)
            throw error
        }
    }

    private fun launchChooser(intent: Intent, file: File, promise: Promise) {
        try {
            val activity = foregroundActivity()
            val canHandle = activity.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
                .any { it.activityInfo.packageName != context.packageName }
            if (!canHandle) throw ActivityNotFoundException()
            activity.startActivity(chooser(intent))
        } catch (error: Exception) {
            runCatching { executor.execute { discard(file) } }
            reject(promise, error)
            return
        }
        resolve(promise, null)
    }

    private fun foregroundActivity(): Activity {
        val react = context as? ReactApplicationContext ?: throw noActivity()
        val activity = react.currentActivity
        if (executor.isShutdown || !react.hasActiveReactInstance() || react.lifecycleState != LifecycleState.RESUMED ||
            activity == null || activity.isFinishing || activity.isDestroyed
        ) throw noActivity()
        return activity
    }

    private fun discard(file: File) {
        file.delete()
        file.parentFile?.delete()
    }

    private fun resolve(promise: Promise, result: Any?) {
        inFlight.set(false)
        promise.resolve(result)
    }

    private fun reject(promise: Promise, error: Exception) {
        val failure = when (error) {
            is DocumentError -> error
            is NoSuchFileException -> DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "工作区文档不存在")
            is ActivityNotFoundException -> DocumentError("WORKSPACE_DOCUMENT_NO_HANDLER", "手机上没有可以处理这种文档的应用")
            else -> DocumentError("WORKSPACE_DOCUMENT_FAILED", "无法处理文档，请重试")
        }
        inFlight.set(false)
        promise.reject(failure.code, failure.message)
    }

    private fun tooLarge(): Nothing = throw DocumentError("WORKSPACE_DOCUMENT_TOO_LARGE", "文档超出大小限制")

    private fun noActivity() = DocumentError("WORKSPACE_DOCUMENT_NO_ACTIVITY", "请返回应用后重试")

    private fun invalidPackage(cause: Exception? = null) =
        DocumentError("WORKSPACE_DOCUMENT_INVALID_PACKAGE", "文档格式不正确或文件已损坏", cause)

    private data class Document(val source: Path, val stem: String, val extension: String, val mime: String) {
        val name: String get() = "$stem.$extension"
    }

    private class DocumentError(val code: String, message: String, cause: Throwable? = null) : IOException(message, cause)

    companion object {
        const val DOWNLOAD_LOCATION = "Download/Rurea"
        const val STAGING_DIRECTORY = "rurea-office-exports"
        const val FILE_PROVIDER_ROOT = "rurea-office"
        const val INVALID_FILENAME_CHARACTERS = "\\/:*?\"<>|"
        const val MAX_PREVIEW_ENTRIES = 1024
        const val MAX_PREVIEW_EXPANDED_BYTES = 64L * 1024 * 1024
        const val MAX_STAGED_DOCUMENTS = 32
        val PACKAGE_NAME = Regex("[a-zA-Z][a-zA-Z0-9_]*(?:\\.[a-zA-Z][a-zA-Z0-9_]*)+")
    }
}
