package com.dshpocket

import android.app.Application
import com.dshpocket.agent.AgentPackage
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.load
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.defaults.DefaultReactNativeHost
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader

class MainApplication : Application(), ReactApplication {

  override val reactNativeHost: ReactNativeHost =
      object : DefaultReactNativeHost(this) {
        override fun getPackages(): List<ReactPackage> =
            PackageList(this).packages.apply {
              add(ShareInboxPackage())
              add(AgentPackage())
              add(com.dshpocket.agent.RureaBrowserPackage())
              add(com.dshpocket.agent.LinuxSandboxPackage())
            }

        override fun getJSMainModuleName(): String = "index"

        override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG && !BuildConfig.BUNDLED_TEST_ENTRY

        override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
        override val isHermesEnabled: Boolean = BuildConfig.IS_HERMES_ENABLED
      }

  override val reactHost: ReactHost
    get() = getDefaultReactHost(applicationContext, reactNativeHost)

  override fun onCreate() {
    super.onCreate()
    ShareInbox.initialize(this)
    if (android.os.Build.VERSION.SDK_INT < 28 || getProcessName() == packageName) {
      ReactFontManager.getInstance().addCustomFont(this, "Rurea Reading", R.font.rurea_reading)
      runCatching { com.dshpocket.agent.RureaBrowserManager.finishPendingDeletions(this) }
        .onFailure { android.util.Log.w("RureaBrowser", "Profile cleanup pending") }
    }
    SoLoader.init(this, OpenSourceMergedSoMapping)
    if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED) {
      // If you opted-in for the New Architecture, we load the native entry point for this app.
      load()
    }
  }
}
