package com.dshpocket.agent

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.util.Base64OutputStream
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import com.dshpocket.SplashActivity
import com.dshpocket.agent.core.OfficeFiles
import com.dshpocket.agent.core.PptOutlineExtractor
import com.dshpocket.agent.core.Workspace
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

/** User-initiated access to the Office documents in the agent workspace. */
internal class AgentWorkspaceDocuments(private val react: ReactApplicationContext) {
    private val workspace by lazy { Workspace(File(react.filesDir, "agent-workspace").toPath()) }
    private val main = Handler(Looper.getMainLooper())
    private val inFlight = AtomicBoolean()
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
        val snapshot = Files.createTempFile(react.cacheDir.toPath(), "rurea-preview-", ".tmp")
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
        val snapshot = Files.createTempFile(react.cacheDir.toPath(), "rurea-ppt-outline-", ".tmp")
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
        val result = AgentRuntime.get(react).renderWorkspacePdf(document.source.toFile(), maxPages, startPage)
        resolve(promise, result.toString())
    }

    fun save(path: String, promise: Promise) = submit(path, promise) { document ->
        val saved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveToMediaStore(document)
        } else {
            saveToPublicDownloads(document)
        }
        resolve(promise, saved.toString())
    }

    fun share(path: String, promise: Promise) = choose(path, promise, Intent.ACTION_SEND)

    fun open(path: String, promise: Promise) = choose(path, promise, Intent.ACTION_VIEW)

    fun close() {
        executor.shutdown()
    }

    private fun submit(path: String, promise: Promise, operation: (Document) -> Unit) {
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
                    operation(resolveDocument(path))
                } catch (error: Exception) {
                    reject(promise, error)
                }
            }
        } catch (error: RejectedExecutionException) {
            reject(promise, error)
        }
    }

    private fun resolveDocument(relativePath: String): Document {
        val source = try {
            OfficeFiles.resolve(workspace, relativePath)
        } catch (error: IllegalArgumentException) {
            throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "工作区文档不存在或路径无效", error)
        }
        val name = source.fileName.toString()
        val extension = name.substringAfterLast('.').lowercase(Locale.ROOT)
        val mime = when (extension) {
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            "pdf" -> "application/pdf"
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

    private fun copy(source: Path, output: OutputStream) {
        val channel = Files.newByteChannel(source, StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)
        Channels.newInputStream(channel).use { input ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var total = 0L
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                total += count
                if (total > OfficeFiles.MAX_FILE_BYTES) tooLarge()
                output.write(buffer, 0, count)
            }
            if (total == 0L) throw DocumentError("WORKSPACE_DOCUMENT_UNAVAILABLE", "工作区文档为空")
        }
    }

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
        val resolver = react.contentResolver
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
            output.use { copy(document.source, it) }
            val name = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
                ?: document.name
            val result = savedDocument(name, uri)
            val published = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            if (resolver.update(uri, published, null, null) != 1) throw IOException("Could not publish download")
            return result
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }

    @Suppress("DEPRECATION")
    private fun saveToPublicDownloads(document: Document): JSONObject {
        if (react.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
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
            try {
                output.use { copy(document.source, it) }
            } catch (error: Exception) {
                file.delete()
                throw error
            }
            runCatching { MediaScannerConnection.scanFile(react, arrayOf(file.path), arrayOf(document.mime), null) }
            return savedDocument(name, Uri.fromFile(file))
        }
        throw IOException("Could not create a unique download")
    }

    private fun savedDocument(name: String, uri: Uri): JSONObject = JSONObject()
        .put("name", name)
        .put("location", DOWNLOAD_LOCATION)
        .put("uri", uri.toString())

    private fun choose(path: String, promise: Promise, action: String) = submit(path, promise) { document ->
        val file = stage(document)
        try {
            val uri = FileProvider.getUriForFile(react, "${react.packageName}.provider", file)
            check(uri.pathSegments.firstOrNull() == FILE_PROVIDER_ROOT)
            val intent = Intent(action).apply {
                if (action == Intent.ACTION_SEND) {
                    type = document.mime
                    putExtra(Intent.EXTRA_STREAM, uri)
                } else {
                    setDataAndType(uri, document.mime)
                }
                clipData = ClipData.newRawUri(document.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (!main.post { launchChooser(intent, file, promise) }) throw noActivity()
        } catch (error: Exception) {
            discard(file)
            throw error
        }
    }

    private fun stage(document: Document): File {
        val root = File(react.cacheDir, STAGING_DIRECTORY)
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
            file.outputStream().use { copy(document.source, it) }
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
                .any { it.activityInfo.packageName != react.packageName }
            if (!canHandle) throw ActivityNotFoundException()
            val sharing = intent.action == Intent.ACTION_SEND
            val chooser = Intent.createChooser(intent, if (sharing) "分享文档" else "打开文档")
            if (sharing) {
                chooser.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(react, SplashActivity::class.java)))
            }
            activity.startActivity(chooser)
        } catch (error: Exception) {
            runCatching { executor.execute { discard(file) } }
            reject(promise, error)
            return
        }
        resolve(promise, null)
    }

    private fun foregroundActivity(): Activity {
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

    private companion object {
        const val DOWNLOAD_LOCATION = "Download/Rurea"
        const val STAGING_DIRECTORY = "rurea-office-exports"
        const val FILE_PROVIDER_ROOT = "rurea-office"
        const val INVALID_FILENAME_CHARACTERS = "\\/:*?\"<>|"
        const val MAX_PREVIEW_ENTRIES = 1024
        const val MAX_PREVIEW_EXPANDED_BYTES = 64L * 1024 * 1024
        const val MAX_STAGED_DOCUMENTS = 32
    }
}
