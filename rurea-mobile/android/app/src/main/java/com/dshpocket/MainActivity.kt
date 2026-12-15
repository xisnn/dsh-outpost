package com.dshpocket

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.dshpocket.agent.AgentReminderReceiver
import com.dshpocket.agent.AgentRuntime
import com.dshpocket.agent.AgentScheduledTasks
import com.dshpocket.agent.PhoneBridge
import com.dshpocket.agent.background.BackgroundPairingNotification
import com.dshpocket.agent.background.BackgroundPairingSettings

class MainActivity : ReactActivity() {

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    AgentScheduledTasks.get(this).dispatch()
    // Recreating the Activity must not enqueue the same external share a second time.
    if (savedInstanceState == null) {
      ShareInbox.capture(this, intent)
      captureSkillLaunch(intent)
    }
    capturePairingSettings(intent)
  }

  override fun onResume() {
    super.onResume()
    com.dshpocket.agent.RunWindowPower.resume(this)
    // Overlay delivery follows the resumed activity.
    AppForegroundTracker.isForeground = true
    PhoneBridge.notifyCapabilitiesChanged("activity_resume")
    if (android.os.Build.VERSION.SDK_INT >= 31 &&
      com.dshpocket.agent.AgentSettingsStore(this).accessibilityRepairEnabled() &&
      !com.dshpocket.agent.OutpostAccessibilityService.hasResponsiveBinding()
    ) {
      com.dshpocket.agent.background.BackgroundDisplayController.get(this).requestAccessibilityRepair()
    }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      PhoneBridge.notifyCapabilitiesChanged("window_focus")
    }
  }

  override fun onPause() {
    com.dshpocket.agent.RunWindowPower.pause(this)
    AppForegroundTracker.isForeground = false
    super.onPause()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // A warm singleTask delivery brings its own URI grants. Always capture this intent,
    // even when MainActivity's original launch intent was an ordinary launcher intent.
    ShareInbox.capture(this, intent)
    captureSkillLaunch(intent)
    capturePairingSettings(intent)
    if (intent.hasExtra(com.dshpocket.agent.RureaOverlayInbox.EXTRA_OVERLAY_ROUTE)) {
      intent.removeExtra(com.dshpocket.agent.RureaOverlayInbox.EXTRA_OVERLAY_ROUTE)
      PhoneBridge.notifyCapabilitiesChanged("r21_overlay_open")
    }
  }

  private fun capturePairingSettings(incoming: Intent?) {
    if (incoming?.action != BackgroundPairingNotification.ACTION_OPEN_PAIRING_SETTINGS) return
    incoming.action = null
    runCatching { BackgroundPairingSettings.open(this) }.onFailure { failure ->
      Toast.makeText(this, failure.message ?: "请返回 Rurea 重试配对", Toast.LENGTH_LONG).show()
    }
  }

  private fun captureSkillLaunch(incoming: Intent?) {
    incoming?.data?.takeIf { it.scheme == "rurea-attention" }?.schemeSpecificPart?.let {
      AgentRuntime.get(this).openAttention(it)
      incoming.data = null
    }
    incoming?.getStringExtra("buddy_mainline")?.let { id ->
      incoming.removeExtra("buddy_mainline")
      if (id.startsWith("buddy-")) runCatching { AgentRuntime.get(this, id).switchSession(id) }
    }
    val prompt = incoming?.getStringExtra(AgentReminderReceiver.EXTRA_SKILL_PROMPT)
      ?.takeIf { it.isNotBlank() } ?: return
    val slug = incoming.getStringExtra(AgentReminderReceiver.EXTRA_SKILL_SLUG)
    incoming.removeExtra(AgentReminderReceiver.EXTRA_SKILL_PROMPT)
    incoming.removeExtra(AgentReminderReceiver.EXTRA_SKILL_SLUG)
    AgentRuntime.capturePendingSkillLaunch(slug, prompt)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "DshPocket"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
