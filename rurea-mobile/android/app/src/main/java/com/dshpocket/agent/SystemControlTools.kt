package com.dshpocket.agent

import android.app.AlarmManager
import android.app.AppOpsManager
import android.app.NotificationManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Process
import android.provider.AlarmClock
import android.provider.Settings
import com.dshpocket.agent.core.*
import org.json.JSONArray
import org.json.JSONObject

internal class SystemControlTools(private val app: Context) {
    private val audio get() = app.getSystemService(AudioManager::class.java)
    private val notifications get() = app.getSystemService(NotificationManager::class.java)
    private val filters = mapOf("all" to 1, "priority" to 2, "none" to 3, "alarms" to 4)
    private val settings = AgentSettingsStore(app)
    private fun permission(name: String): String? = when {
        name == "phone_usage_stats" && app.getSystemService(AppOpsManager::class.java).checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), app.packageName) != AppOpsManager.MODE_ALLOWED -> Settings.ACTION_USAGE_ACCESS_SETTINGS
        name == "phone_brightness_set" && !Settings.System.canWrite(app) -> Settings.ACTION_MANAGE_WRITE_SETTINGS
        name == "phone_dnd_set" && !notifications.isNotificationPolicyAccessGranted -> Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS
        else -> null
    }
    fun tools(): List<AgentTool> {
        fun tool(name: String, description: String, fields: Map<String, String> = emptyMap(), optional: Set<String> = emptySet(),
                 action: (Map<String, Any?>) -> JSONObject) = object : AgentTool {
            override val risk = if (name in SystemControlPolicy.writes) ToolRisk.WRITE else ToolRisk.READ
            override val spec = ToolSpec(name, description, mapOf("type" to "object", "properties" to fields.mapValues { mapOf("type" to it.value) },
                "required" to fields.keys.filterNot { it in optional }, "additionalProperties" to false))
            override fun execute(call: ToolCall): ToolOutput {
                permission(name)?.let { return ToolOutput(ToolStatus.DENIED, JSONObject().put("code", "SYSTEM_PERMISSION_REQUIRED")
                    .put("settingsAction", it).put("message", "请在设置的手机数据权限中打开系统授权页").toString()) }
                require(fields.keys.containsAll(call.arguments.keys))
                return ToolOutput(ToolStatus.OK, action(call.arguments).toString())
            }
        }
        return listOf(tool("phone_usage_stats", "Rank foreground application use in the last 1 or 7 days, in milliseconds.", mapOf("days" to "integer"), setOf("days")) { args ->
            val days = SystemControlPolicy.days(args)
            val now = System.currentTimeMillis()
            val blocked = settings.blockedPackages()
            val rows = app.getSystemService(UsageStatsManager::class.java).queryAndAggregateUsageStats(now - days * 86400000L, now)
                .values.filter { it.totalTimeInForeground > 0 && it.packageName !in blocked && !AppCatalog.isPaymentRestricted(it.packageName) }.sortedByDescending { it.totalTimeInForeground }
            JSONObject().put("days", days).put("apps", JSONArray(rows.take(50).map { JSONObject().put("package", it.packageName).put("foregroundMs", it.totalTimeInForeground) }))
        }, tool("phone_alarm_read", "Read the next alarm time exposed by Android.") {
            JSONObject().put("nextAlarmMs", app.getSystemService(AlarmManager::class.java).nextAlarmClock?.triggerTime ?: JSONObject.NULL)
        }, tool("phone_alarm_set", "Request a system alarm, hour 0–23 and minute 0–59.", mapOf("hour" to "integer", "minute" to "integer")) { args ->
            val intent = Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, SystemControlPolicy.integer(args, "hour", 0..23))
                .putExtra(AlarmClock.EXTRA_MINUTES, SystemControlPolicy.integer(args, "minute", 0..59)).putExtra(AlarmClock.EXTRA_SKIP_UI, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val target = requireNotNull(intent.resolveActivity(app.packageManager)) { "系统未提供闹钟应用" }
            require(!AppCatalog.isPaymentRestricted(target.packageName) && target.packageName != app.packageName)
            check(settings.ifAppAccessible(target.packageName) { app.startActivity(intent.setComponent(target)); true }) { "APP_BLOCKED" }
            JSONObject().put("requested", true)
        }, tool("phone_dnd_read", "Read the current interruption filter.") { dnd() },
            tool("phone_dnd_set", "Set the interruption filter to all, priority, none or alarms.", mapOf("mode" to "string")) {
                notifications.setInterruptionFilter(requireNotNull(filters[it["mode"]])); dnd()
            }, tool("phone_brightness_read", "Read system brightness (0–255) and automatic mode.") { brightness() },
            tool("phone_brightness_set", "Set screen brightness, 1–255.", mapOf("value" to "integer")) {
                check(Settings.System.putInt(app.contentResolver, Settings.System.SCREEN_BRIGHTNESS, SystemControlPolicy.integer(it, "value", 1..255))); brightness()
            }, tool("phone_volume_read", "Read media stream level and maximum.") { volume() },
            tool("phone_volume_set", "Set media volume, 0–100 percent.", mapOf("percent" to "integer")) {
                val value = SystemControlPolicy.integer(it, "percent", 0..100)
                check(!audio.isVolumeFixed) { "此设备的媒体音量固定" }
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, SystemControlPolicy.percent(value, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)), 0)
                volume()
            })
    }
    private fun dnd() = JSONObject().put("mode", filters.entries.find { it.value == notifications.currentInterruptionFilter }?.key ?: "unknown")
    private fun brightness() = JSONObject().put("value", Settings.System.getInt(app.contentResolver, Settings.System.SCREEN_BRIGHTNESS))
        .put("automatic", Settings.System.getInt(app.contentResolver, Settings.System.SCREEN_BRIGHTNESS_MODE, 0) == 1)
    private fun volume() = JSONObject().put("value", audio.getStreamVolume(AudioManager.STREAM_MUSIC)).put("max", audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC))
}
