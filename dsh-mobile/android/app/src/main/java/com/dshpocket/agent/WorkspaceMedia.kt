package com.dshpocket.agent

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns
import com.dshpocket.agent.core.AgentTool
import com.dshpocket.agent.core.MediaKind
import com.dshpocket.agent.core.MediaOutput
import com.dshpocket.agent.core.MediaPipeline
import com.dshpocket.agent.core.ToolCall
import com.dshpocket.agent.core.ToolOutput
import com.dshpocket.agent.core.ToolRisk
import com.dshpocket.agent.core.ToolSpec
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.Workspace
import org.json.JSONObject
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.util.Locale

internal class WorkspaceMedia(
    private val context: Context,
    private val workspace: Workspace,
    private val cancelled: () -> Boolean,
) {
    private val resolver get() = context.contentResolver

    fun tools(): List<AgentTool> = listOf(
        tool("workspace_export_media", ToolRisk.WRITE,
            "Copy a workspace video, image or audio file to the public Android media library under Rurea.",
            mapOf("path" to mapOf("type" to "string")), listOf("path")) { call ->
            val path = call.arguments["path"] as? String ?: throw IllegalArgumentException("path must be a string")
            export(path)
        },
        tool("media_latest_output", ToolRisk.WRITE,
            "Find the latest accessible output of another app in MediaStore, strictly after a baseline. " +
                "Optionally copy the file into the workspace. Does not launch an app.",
            mapOf(
                "kind" to mediaKindParameter,
                "sinceEpochMs" to epochParameter,
                "importToWorkspace" to mapOf("type" to "boolean"),
                "fileName" to mapOf("type" to "string", "description" to "Optional new workspace filename when importing."),
            ), listOf("kind", "sinceEpochMs")) { call ->
            val kind = MediaKind.parse(call.arguments["kind"])
            val baseline = epochArgument(call.arguments["sinceEpochMs"])
            val import = call.arguments["importToWorkspace"]?.let {
                require(it is Boolean) { "importToWorkspace must be a boolean" }
                it
            } ?: false
            val name = call.arguments["fileName"]?.let {
                require(import && it is String) { "fileName requires importToWorkspace and must be a string" }
                MediaPipeline.importName(it)
            }
            val search = latest(kind, baseline)
            val found = search.output
            JSONObject().put("code", if (found == null) "NO_NEW_MEDIA" else "NEW_MEDIA")
                .put("checkedAtEpochMs", System.currentTimeMillis())
                .put("media", found?.toJson() ?: JSONObject.NULL)
                .put("visibility", search.visibility ?: JSONObject.NULL)
                .apply { if (found != null && import) put("workspacePath", import(found, name)) }
        },
    )

    private fun export(relative: String): JSONObject {
        if (Build.VERSION.SDK_INT < 29) throw IOException("MEDIA_EXPORT_UNAVAILABLE: needs Android 10 or later")
        val source = MediaPipeline.source(workspace, relative)
        val name = MediaPipeline.importName(source.fileName.toString())
        val mime = checkNotNull(MediaPipeline.mime(name))
        val kind = checkNotNull(MediaKind.ofMime(mime))
        val directory = when (kind) {
            MediaKind.VIDEO -> Environment.DIRECTORY_MOVIES
            MediaKind.IMAGE -> Environment.DIRECTORY_PICTURES
            MediaKind.AUDIO -> Environment.DIRECTORY_MUSIC
            else -> error("unsupported media kind")
        }
        val location = "$directory/Rurea/"
        val uri = resolver.insert(collection(kind, MediaStore.VOLUME_EXTERNAL_PRIMARY), ContentValues().apply {
            put(MediaColumns.DISPLAY_NAME, name)
            put(MediaColumns.MIME_TYPE, mime)
            put(MediaColumns.RELATIVE_PATH, location)
            put(MediaColumns.IS_PENDING, 1)
        }) ?: throw IOException("MediaStore could not create an entry")
        val size = try {
            val bytes = Files.newInputStream(source, NOFOLLOW_LINKS).use { input ->
                val output = resolver.openOutputStream(uri, "w") ?: throw IOException("MediaStore could not open output")
                output.use { MediaPipeline.copy(input, it, cancelled = cancelled) }
            }
            if (cancelled()) throw InterruptedException("CANCELLED")
            // Publishing IS_PENDING triggers MediaStore's scan and exposes the item to pickers.
            if (resolver.update(uri, ContentValues().apply { put(MediaColumns.IS_PENDING, 0) }, null, null) != 1) {
                throw IOException("MediaStore did not publish the entry")
            }
            bytes
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
        val actualName = runCatching {
            resolver.query(uri, arrayOf(MediaColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        }.getOrNull() ?: name
        return JSONObject().put("code", "MEDIA_EXPORTED").put("uri", uri.toString()).put("name", actualName)
            .put("mime", mime).put("sizeBytes", size).put("path", location + actualName)
    }

    data class Search(val output: MediaOutput?, val visibility: String?)

    fun latest(kind: MediaKind, baseline: Long): Search {
        val kinds = if (kind == MediaKind.ANY) listOf(MediaKind.VIDEO, MediaKind.IMAGE, MediaKind.AUDIO, MediaKind.DOCUMENT) else listOf(kind)
        val notes = mutableSetOf<String>()
        var latest: MediaOutput? = null
        for (type in kinds) {
            if (cancelled() || Thread.currentThread().isInterrupted) break
            visibility(type)?.let(notes::add)
            try {
                val volume = if (Build.VERSION.SDK_INT >= 29) MediaStore.VOLUME_EXTERNAL else "external"
                val found = query(type, collection(type, volume), baseline)
                if (found != null && (latest == null || found.modifiedEpochMs > latest.modifiedEpochMs)) latest = found
            } catch (_: SecurityException) {
                notes += "Permission denied by MediaStore for " + type.name.lowercase(Locale.ROOT) + ". Use the file picker or system share to import."
            }
        }
        return Search(latest, notes.joinToString(" ").ifEmpty { null })
    }

    private fun query(kind: MediaKind, collection: Uri, baseline: Long): MediaOutput? {
        val pending = Build.VERSION.SDK_INT >= 29
        val trashed = Build.VERSION.SDK_INT >= 30
        val duration = kind == MediaKind.VIDEO || kind == MediaKind.AUDIO
        val dimensions = kind == MediaKind.VIDEO || kind == MediaKind.IMAGE
        val projection = buildList {
            addAll(listOf(MediaColumns._ID, MediaColumns.DISPLAY_NAME, MediaColumns.MIME_TYPE, MediaColumns.SIZE, MediaColumns.DATE_MODIFIED))
            if (pending) addAll(listOf(MediaColumns.IS_PENDING, MediaColumns.VOLUME_NAME, MediaColumns.OWNER_PACKAGE_NAME))
            if (trashed) add(MediaColumns.IS_TRASHED)
            if (duration) add(MediaColumns.DURATION)
            if (dimensions) addAll(listOf(MediaColumns.WIDTH, MediaColumns.HEIGHT))
        }
        val selection = buildString {
            append("${MediaColumns.DATE_MODIFIED} > ? AND ${MediaColumns.SIZE} > 0")
            if (pending) append(" AND ${MediaColumns.IS_PENDING} = 0")
            if (trashed) append(" AND ${MediaColumns.IS_TRASHED} = 0")
            if (kind == MediaKind.DOCUMENT) append(" AND (${MediaColumns.MIME_TYPE} LIKE 'application/%' OR ${MediaColumns.MIME_TYPE} LIKE 'text/%')")
        }
        val args = Bundle().apply {
            putString(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION, selection)
            putStringArray(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, arrayOf((baseline / 1000).toString()))
            putString(android.content.ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "${MediaColumns.DATE_MODIFIED} DESC, ${MediaColumns._ID} DESC")
        }
        return resolver.query(collection, projection.toTypedArray(), args, null)?.use { cursor ->
            fun index(column: String) = cursor.getColumnIndexOrThrow(column)
            fun number(column: String) = cursor.getLong(index(column))
            fun label(column: String) = cursor.getString(index(column)).orEmpty()
            while (!cancelled() && !Thread.currentThread().isInterrupted && cursor.moveToNext()) {
                // Android 14+ limits queries that filter on owner_package_name to self-owned rows.
                if (pending && label(MediaColumns.OWNER_PACKAGE_NAME) == context.packageName) continue
                val itemCollection = if (pending) label(MediaColumns.VOLUME_NAME).takeIf(String::isNotBlank)
                    ?.let { collection(kind, it) } ?: collection else collection
                val item = MediaOutput(
                    uri = ContentUris.withAppendedId(itemCollection, number(MediaColumns._ID)).toString(),
                    name = label(MediaColumns.DISPLAY_NAME), mime = label(MediaColumns.MIME_TYPE),
                    sizeBytes = number(MediaColumns.SIZE), modifiedEpochMs = number(MediaColumns.DATE_MODIFIED) * 1000,
                    durationMs = if (duration) number(MediaColumns.DURATION).takeIf { it > 0 } else null,
                    width = if (dimensions) number(MediaColumns.WIDTH).toInt().takeIf { it > 0 } else null,
                    height = if (dimensions) number(MediaColumns.HEIGHT).toInt().takeIf { it > 0 } else null,
                )
                if (item.isReady(kind, baseline, pending && number(MediaColumns.IS_PENDING) != 0L,
                        trashed && number(MediaColumns.IS_TRASHED) != 0L)) return@use item
            }
            null
        }
    }

    private fun visibility(kind: MediaKind): String? {
        if (kind == MediaKind.DOCUMENT && Build.VERSION.SDK_INT >= 29) {
            return "Android scoped storage may hide documents or downloads created by other apps. Use the system file picker or share to Rurea for those files."
        }
        val permission = if (Build.VERSION.SDK_INT >= 33) when (kind) {
            MediaKind.VIDEO -> Manifest.permission.READ_MEDIA_VIDEO
            MediaKind.IMAGE -> Manifest.permission.READ_MEDIA_IMAGES
            MediaKind.AUDIO -> Manifest.permission.READ_MEDIA_AUDIO
            else -> return null
        } else Manifest.permission.READ_EXTERNAL_STORAGE
        if (context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) return null
        return "$permission is not fully granted. Results are limited to visible files. Enable the corresponding media permission in Android app settings or use the file picker or system share."
    }

    private fun import(found: MediaOutput, requestedName: String?): String {
        require(found.sizeBytes in 1..MediaPipeline.MAX_BYTES) { "media exceeds the 256 MiB workspace import cap" }
        val name = MediaPipeline.importName(requestedName ?: found.name)
        val destination = workspace.resolve(name)
        if (Files.exists(destination, NOFOLLOW_LINKS)) throw IOException("workspace destination already exists")
        val staged = Files.createTempFile(workspace.root, ".media-", ".pending")
        try {
            val input = resolver.openInputStream(Uri.parse(found.uri)) ?: throw IOException("MediaStore file is unavailable")
            val size = input.use { source -> Files.newOutputStream(staged).use { MediaPipeline.copy(source, it, cancelled = cancelled) } }
            if (cancelled()) throw InterruptedException("CANCELLED")
            if (size != found.sizeBytes) throw IOException("MediaStore file changed during import")
            // Both paths live in the same directory. The move refuses to replace an existing file.
            synchronized(workspace) {
                if (Files.exists(destination, NOFOLLOW_LINKS)) throw IOException("workspace destination already exists")
                Files.move(staged, destination)
            }
            return name
        } finally {
            Files.deleteIfExists(staged)
        }
    }

    private fun collection(kind: MediaKind, volume: String): Uri = when (kind) {
        MediaKind.VIDEO -> MediaStore.Video.Media.getContentUri(volume)
        MediaKind.IMAGE -> MediaStore.Images.Media.getContentUri(volume)
        MediaKind.AUDIO -> MediaStore.Audio.Media.getContentUri(volume)
        MediaKind.DOCUMENT -> MediaStore.Files.getContentUri(volume)
        MediaKind.ANY -> error("select a concrete media collection")
    }

    private fun tool(name: String, risk: ToolRisk, description: String, properties: Map<String, Any>,
        required: List<String>, operation: (ToolCall) -> JSONObject): AgentTool = object : AgentTool {
        override val risk = risk
        override val spec = ToolSpec(name, description, mapOf("type" to "object", "properties" to properties,
            "required" to required, "additionalProperties" to false))

        override fun execute(call: ToolCall): ToolOutput = try {
            ToolOutput(ToolStatus.OK, operation(call).toString())
        } catch (_: InterruptedException) {
            ToolOutput(ToolStatus.ERROR, JSONObject().put("code", "CANCELLED").toString())
        } catch (error: SecurityException) {
            ToolOutput(ToolStatus.ERROR, "MEDIA_PERMISSION_REQUIRED: use the system file picker or grant media access in Android settings")
        } catch (error: IllegalArgumentException) {
            ToolOutput(ToolStatus.ERROR, "INVALID_MEDIA_ARGUMENT: ${error.message}")
        } catch (error: IOException) {
            ToolOutput(ToolStatus.ERROR, "MEDIA_IO_FAILED: ${error.message}")
        }
    }
}

internal val mediaKindParameter = mapOf("type" to "string", "enum" to MediaKind.wireValues)
internal val epochParameter = mapOf("type" to "integer", "minimum" to 0,
    "description" to "Exclusive baseline in Unix milliseconds. Android MediaStore timestamps have one-second precision.")

internal fun epochArgument(value: Any?): Long {
    val number = (value as? Number)?.toDouble()
    require(number != null && number in 0.0..9_007_199_254_740_991.0 && number % 1.0 == 0.0) { "invalid sinceEpochMs" }
    return number.toLong()
}

internal fun MediaOutput.toJson(): JSONObject = JSONObject()
    .put("uri", uri).put("name", name).put("mime", mime).put("sizeBytes", sizeBytes)
    .put("modifiedEpochMs", modifiedEpochMs).put("durationMs", durationMs ?: JSONObject.NULL)
    .put("width", width ?: JSONObject.NULL).put("height", height ?: JSONObject.NULL)
