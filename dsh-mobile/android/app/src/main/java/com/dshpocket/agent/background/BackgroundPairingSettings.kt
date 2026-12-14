package com.dshpocket.agent.background

import android.app.Activity
import android.app.AlertDialog
import android.provider.Settings
import android.widget.Toast
import com.dshpocket.agent.core.RouteAction
import com.dshpocket.agent.core.SettingsIntentPlan
import com.dshpocket.agent.core.SettingsIntentPlan.SettingsTarget
import com.dshpocket.agent.core.VendorSetupProfile
import com.dshpocket.agent.releaseIdleDisplayForSystemAuth
import com.dshpocket.agent.startSettingsIntent
import com.dshpocket.agent.vendorProfile

internal object BackgroundPairingSettings {
    enum class Entry { SETTINGS_OPENED, GUIDE_SHOWN }

    fun open(activity: Activity): Entry {
        releaseIdleDisplayForSystemAuth(activity)
        val developerEnabled = Settings.Global.getInt(activity.contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1
        val route = if (developerEnabled) null else VendorSetupProfile.developerOptions(vendorProfile(activity))
        val target = SettingsIntentPlan.pairingSettingsTarget(developerEnabled, route?.action == RouteAction.ENABLE_SWITCH)
        if (target == SettingsTarget.WIRELESS_DEBUGGING && startSettingsIntent(activity, target, allowFallback = false)) {
            return Entry.SETTINGS_OPENED
        }

        val title: String
        val instructions: String
        val button: String
        val manualTarget: SettingsTarget
        when (target) {
            SettingsTarget.WIRELESS_DEBUGGING -> {
                title = "打开无线调试"
                instructions = "在系统设置里搜索「开发者选项」，进入后打开「无线调试」并选择「使用配对码配对设备」。"
                button = "打开系统设置"
                manualTarget = SettingsTarget.DEVELOPER_OPTIONS
            }
            SettingsTarget.DEVELOPER_OPTIONS -> {
                title = "先开启开发者选项"
                instructions = "打开系统设置里的「开发者选项」总开关，然后返回 Rurea，再点一次「打开无线调试设置」。"
                button = "去开发者选项"
                manualTarget = target
            }
            else -> {
                title = "先开启开发者选项"
                val versionPath = listOfNotNull("关于手机", route?.intermediateLabel, route?.targetLabels?.firstOrNull() ?: "版本号").joinToString(" → ")
                instructions = "在系统设置的「$versionPath」连续点按，通常需要 7 次，直到系统提示已开启开发者选项。然后返回 Rurea，再点一次「打开无线调试设置」。"
                button = "去关于手机"
                manualTarget = target
            }
        }
        AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(title)
            .setMessage(instructions)
            .setNegativeButton("取消", null)
            .setPositiveButton(button) { _, _ ->
                openManualSettings(activity, manualTarget)
            }
            .show()
        return Entry.GUIDE_SHOWN
    }

    private fun openManualSettings(activity: Activity, target: SettingsTarget) {
        val result = runCatching {
            releaseIdleDisplayForSystemAuth(activity)
            startSettingsIntent(activity, target)
        }
        if (result.getOrNull() != true) {
            val message = result.exceptionOrNull()?.message ?: "请手动打开系统设置，按刚才的步骤继续。"
            Toast.makeText(activity, message, Toast.LENGTH_LONG).show()
        }
    }
}
