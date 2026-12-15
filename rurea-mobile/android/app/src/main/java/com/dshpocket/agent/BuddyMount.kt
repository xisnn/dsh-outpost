package com.dshpocket.agent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract as Documents
import com.dshpocket.agent.core.*
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext

internal object BuddyMount {
    private val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    private fun prefs(app: Context) = app.getSharedPreferences("buddy-directory-grants", Context.MODE_PRIVATE)
    @Synchronized fun uri(app: Context, owner: String) = prefs(app).getString(owner, null)?.let(Uri::parse)
    @Synchronized fun bind(app: Context, owner: String, selected: Uri, returnedFlags: Int) {
        app.externalDocument(selected)
        require(Documents.isTreeUri(selected) && selected.authority == "com.android.externalstorage.documents") { "请选择手机上的本地目录" }
        require(returnedFlags and flags == flags) { "该目录未授予读写权限" }
        val path = Documents.getTreeDocumentId(selected).lowercase().trimEnd('/')
        require(path.substringAfter(':').isNotBlank() && !path.contains(Regex(""":android/(?:data|obb)(?:/|$)""")))
        SoulPersonaPolicy.checkPath(path)
        val before = uri(app, owner)
        if (before == selected) return
        for ((other, value) in prefs(app).all) if (other != owner) {
            val occupied = Documents.getTreeDocumentId(Uri.parse(value as String)).lowercase().trimEnd('/')
            require(path != occupied && !path.startsWith("$occupied/") && !occupied.startsWith("$path/")) { "该目录与其他伙伴的授权重叠" }
        }
        app.contentResolver.takePersistableUriPermission(selected, flags)
        try { check(prefs(app).edit().putString(owner, selected.toString()).commit()) }
        catch (e: Exception) { app.contentResolver.releasePersistableUriPermission(selected, flags); throw e }
        before?.let { release(app, it) }
    }
    private fun release(app: Context, value: Uri) {
        if (app.contentResolver.persistedUriPermissions.any { it.uri == value }) app.contentResolver.releasePersistableUriPermission(value, flags)
    }
    @Synchronized fun unbind(app: Context, owner: String) {
        uri(app, owner)?.let { release(app, it) }
        check(prefs(app).edit().remove(owner).commit())
    }
    fun tools(app: Context, owner: String): List<AgentTool> {
        val tree = uri(app, owner) ?: return emptyList()
        return listOf("list", "read", "write").map { op -> object : AgentTool {
            override val risk = ToolRisk.DANGEROUS
            override val spec = ToolSpec("directory_$op", "Approved $op in this companion's selected local directory. Paths are relative. Text files only for reading and writing.",
                mapOf("type" to "object", "properties" to mapOf("path" to mapOf("type" to "string"), "text" to mapOf("type" to "string")),
                    "required" to if (op == "write") listOf("path", "text") else listOf("path")))
            override fun execute(call: ToolCall) = ToolOutput(ToolStatus.DENIED, "请先确认本次目录操作")
            override fun execute(call: ToolCall, verdict: ActionSafetyPolicy.Verdict): ToolOutput = synchronized(BuddyMount) {
                if (verdict.tier != ActionSafetyPolicy.Tier.REQUIRE_APPROVAL || uri(app, owner) != tree) return@synchronized execute(call)
                val path = call.arguments["path"] as? String ?: return@synchronized execute(call)
                val parts = if (path.isEmpty() && op == "list") emptyList() else path.split('/')
                require(parts.all { it.isNotBlank() && !it.startsWith('.') && it.length <= 160 && '\\' !in it && ':' !in it && it.none(Char::isISOControl) })
                SoulPersonaPolicy.checkPath(path)
                val resolver = app.contentResolver
                fun children(parent: Uri): List<Pair<String, Uri>> {
                    val rows = Documents.buildChildDocumentsUriUsingTree(tree, Documents.getDocumentId(parent))
                    return requireNotNull(resolver.query(rows, arrayOf(Documents.Document.COLUMN_DISPLAY_NAME, Documents.Document.COLUMN_DOCUMENT_ID), null, null, null)).use { c ->
                        buildList { while (c.moveToNext()) { val name = c.getString(0) ?: continue
                            if (!SoulPersonaPolicy.reserved(name) && !name.startsWith('.')) add(name to Documents.buildDocumentUriUsingTree(tree, c.getString(1)))
                        } }
                    }
                }
                var doc = Documents.buildDocumentUriUsingTree(tree, Documents.getTreeDocumentId(tree))
                for ((i, name) in parts.withIndex()) {
                    val match = children(doc).singleOrNull { it.first == name }?.second
                    doc = match ?: if (op == "write" && i == parts.lastIndex) {
                        require(name.endsWith(".txt", true) || name.endsWith(".md", true)); requireNotNull(Documents.createDocument(resolver, doc, if (name.endsWith(".md", true)) "text/markdown" else "text/plain", name))
                    } else error("未找到所选目录内的文件")
                }
                val value = when (op) {
                    "list" -> children(doc).map { it.first }.sorted().take(200).joinToString("\n")
                    "read" -> { require(path.endsWith(".md", true) || path.endsWith(".txt", true)); requireNotNull(resolver.openInputStream(doc)).bufferedReader().use { reader ->
                        val chars = CharArray(16000); val n = reader.read(chars); String(chars, 0, maxOf(0, n))
                    } }
                    else -> { require(path.endsWith(".md", true) || path.endsWith(".txt", true)); val body = call.arguments.getValue("text") as String; require(body.length <= 16000)
                        requireNotNull(resolver.openOutputStream(doc, "wt")).use { it.write(body.toByteArray()) }; "已写入 $path" }
                }
                ToolOutput(ToolStatus.OK, value)
            }
        } }
    }
}

internal class BuddyTreePicker(private val react: ReactApplicationContext) : BaseActivityEventListener() {
    private var pending: Pair<String, Promise>? = null
    init { react.addActivityEventListener(this) }
    fun open(owner: String, promise: Promise) = react.runOnUiQueueThread {
        try {
            check(pending == null) { "目录选择器已打开" }
            check(AgentRuntime.get(react, owner).buddyId == owner)
            val activity = requireNotNull(react.currentActivity)
            pending = owner to promise
            try { activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION), 27541) }
            catch (e: Exception) { pending = null; throw e }
        } catch (e: Exception) { promise.reject("BUDDY_TREE", e) }
    }
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != 27541) return
        val (owner, promise) = pending ?: return
        pending = null
        if (resultCode != Activity.RESULT_OK || data?.data == null) { promise.resolve(false); return }
        try { AgentRuntime.get(react, owner).bindDirectory(requireNotNull(data.data), data.flags); promise.resolve(true) }
        catch (e: Exception) { promise.reject("BUDDY_TREE", e) }
    }
    fun close() { react.removeActivityEventListener(this); pending?.second?.reject("BUDDY_TREE", "目录选择已关闭"); pending = null }
}
