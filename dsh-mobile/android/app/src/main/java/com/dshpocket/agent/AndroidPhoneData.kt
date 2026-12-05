package com.dshpocket.agent

import android.Manifest.permission
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import android.provider.CalendarContract.Instances
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Note
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.Contacts
import android.provider.ContactsContract.Data
import android.provider.MediaStore.Images.Media
import com.dshpocket.agent.core.PhoneDataPolicy
import com.dshpocket.agent.core.Workspace
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.TimeZone

internal class AndroidPhoneData(private val context: Context, private val beforeQuery: () -> Unit = {}) {
    private val resolver get() = context.contentResolver
    val imagePermission get() = if (Build.VERSION.SDK_INT >= 33) permission.READ_MEDIA_IMAGES else permission.READ_EXTERNAL_STORAGE
    fun granted(name: String) = context.checkSelfPermission(name) == PERMISSION_GRANTED
    fun partialImages() = Build.VERSION.SDK_INT >= 34 && granted(permission.READ_MEDIA_VISUAL_USER_SELECTED)
    fun missing(names: List<String>) = names.filterNot { granted(it) || it == imagePermission && partialImages() }

    private fun query(uri: Uri, columns: Array<String>, selection: String? = null, args: Array<String>? = null,
                      order: String? = null): Cursor {
        beforeQuery()
        return resolver.query(uri, columns, selection, args, order) ?: throw IOException("数据提供方暂不可用")
    }

    private fun Cursor.nextAllowed(): Boolean {
        beforeQuery()
        return moveToNext()
    }

    fun calendar(window: PhoneDataPolicy.Window, onItem: () -> Unit = {}): JSONObject {
        val uri = Instances.CONTENT_URI.buildUpon().apply {
            ContentUris.appendId(this, window.start)
            ContentUris.appendId(this, window.end)
        }.build()
        val rows = JSONArray()
        query(uri, arrayOf(Instances.TITLE, Instances.BEGIN, Instances.END, Instances.EVENT_LOCATION,
            Instances.CALENDAR_DISPLAY_NAME), "${Instances.BEGIN} < ? AND ${Instances.END} > ?", arrayOf(window.end.toString(), window.start.toString()),
            "${Instances.BEGIN} ASC, ${Instances.EVENT_ID} ASC").use { cursor ->
            while (rows.length() < window.limit && cursor.nextAllowed()) {
                rows.put(JSONObject().put("title", cursor.getString(0).orEmpty()).put("startMs", cursor.getLong(1)).put("endMs", cursor.getLong(2))
                    .put("location", cursor.getString(3).orEmpty()).put("calendar", cursor.getString(4).orEmpty()))
                onItem()
            }
        }
        return JSONObject().put("events", rows)
    }

    fun create(event: PhoneDataPolicy.Event): JSONObject {
        val cal = query(Calendars.CONTENT_URI, arrayOf(Calendars._ID, Calendars.CALENDAR_DISPLAY_NAME),
            "${Calendars.CALENDAR_ACCESS_LEVEL} >= ? AND ${Calendars.VISIBLE} = 1", arrayOf(Calendars.CAL_ACCESS_CONTRIBUTOR.toString()),
            "${Calendars.IS_PRIMARY} DESC, ${Calendars._ID} ASC").use { c ->
            check(c.moveToFirst()) { "NO_WRITABLE_CALENDAR: 手机没有可写日历" }
            c.getLong(0) to c.getString(1).orEmpty()
        }
        val values = ContentValues().apply {
            put(Events.CALENDAR_ID, cal.first)
            put(Events.TITLE, event.title)
            put(Events.DTSTART, event.start)
            put(Events.DTEND, event.end)
            put(Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
            put(Events.EVENT_LOCATION, event.location)
        }
        val uri = resolver.insert(Events.CONTENT_URI, values) ?: throw IOException("日历未保存")
        return JSONObject().put("eventId", ContentUris.parseId(uri)).put("calendar", cal.second)
    }

    fun contacts(search: PhoneDataPolicy.Search, onItem: () -> Unit = {}): JSONObject {
        val rows = JSONArray()
        val uri = Uri.withAppendedPath(Contacts.CONTENT_FILTER_URI, Uri.encode(search.keyword)).buildUpon()
            .appendQueryParameter(ContactsContract.LIMIT_PARAM_KEY, search.limit.toString()).build()
        query(uri, arrayOf(Contacts._ID, Contacts.DISPLAY_NAME_PRIMARY)).use { c ->
            while (rows.length() < search.limit && c.nextAllowed()) {
                val name = c.getString(1).orEmpty()
                val numbers = mutableListOf<String>()
                var note = ""
                query(Data.CONTENT_URI, arrayOf(Data.MIMETYPE, Data.DATA1),
                    "${Data.CONTACT_ID} = ? AND ${Data.MIMETYPE} IN (?, ?)", arrayOf(c.getLong(0).toString(), Phone.CONTENT_ITEM_TYPE, Note.CONTENT_ITEM_TYPE),
                    "${Data.IS_SUPER_PRIMARY} DESC, ${Data._ID} ASC").use { detail ->
                    while (detail.nextAllowed()) {
                        val value = detail.getString(1).orEmpty()
                        if (detail.getString(0) == Phone.CONTENT_ITEM_TYPE && numbers.size < 15) numbers += value.take(128)
                        else if (detail.getString(0) == Note.CONTENT_ITEM_TYPE && note.isEmpty()) note = value.take(500)
                    }
                }
                // Some providers interpret punctuation as a wildcard. Enforce a literal match on returned fields.
                if (PhoneDataPolicy.matchesContact(search.keyword, name, numbers)) {
                    rows.put(JSONObject().put("name", name).put("numbers", JSONArray(numbers)).put("note", note))
                    onItem()
                }
            }
        }
        return JSONObject().put("contacts", rows)
    }

    fun gallery(request: PhoneDataPolicy.Gallery, untilMs: Long? = null, onItem: () -> Unit = {}): JSONObject {
        val args = mutableListOf((request.since / 1000 + if (request.since % 1000 == 0L) 0 else 1).toString())
        val selection = buildList {
            add("${Media.DATE_ADDED} >= ?")
            if (untilMs != null) { add("${Media.DATE_ADDED} < ?"); args += ((untilMs + 999) / 1000).toString() }
            if (request.album.isNotEmpty()) { add("${Media.BUCKET_DISPLAY_NAME} = ?"); args += request.album }
            if (Build.VERSION.SDK_INT >= 29) add("${Media.IS_PENDING} = 0")
            if (Build.VERSION.SDK_INT >= 30) add("${Media.IS_TRASHED} = 0")
        }.joinToString(" AND ")
        val rows = JSONArray()
        query(Media.EXTERNAL_CONTENT_URI, arrayOf(Media._ID, Media.DISPLAY_NAME, Media.BUCKET_DISPLAY_NAME,
            Media.DATE_ADDED, Media.SIZE, Media.MIME_TYPE), selection, args.toTypedArray(), "${Media.DATE_ADDED} DESC, ${Media._ID} DESC").use { c ->
            while (rows.length() < request.limit && c.nextAllowed()) {
                rows.put(JSONObject().put("imageId", c.getLong(0)).put("name", c.getString(1).orEmpty()).put("album", c.getString(2).orEmpty())
                    .put("addedMs", c.getLong(3) * 1000).put("sizeBytes", c.getLong(4)).put("mime", c.getString(5).orEmpty()))
                onItem()
            }
        }
        return JSONObject().put("photos", rows)
    }

    fun copy(workspace: Workspace, args: Map<String, Any?>): JSONObject {
        val uri = ContentUris.withAppendedId(Media.EXTERNAL_CONTENT_URI, PhoneDataPolicy.imageId(args))
        val size = query(uri, arrayOf(Media.SIZE, Media.MIME_TYPE)).use { c ->
            require(c.moveToFirst() && c.getString(1)?.startsWith("image/") == true) { "找不到可读取的照片" }
            if (c.isNull(0)) null else c.getLong(0)
        }
        val count = PhoneDataPolicy.copy(workspace, args, size) { resolver.openInputStream(uri) ?: throw IOException("无法打开照片") }
        return JSONObject().put("path", args["path"]).put("bytes", count)
    }
}
