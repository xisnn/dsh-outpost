# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Keep standalone UID-2000 shell daemon entrypoint, UserService, AIDL, and provider.
-keep class com.dshpocket.agent.background.BackgroundDisplayDaemon {
    public static void main(java.lang.String[]);
}
-keep class com.dshpocket.agent.background.BackgroundDisplayUserService { *; }
-keep class com.dshpocket.agent.background.BackgroundDisplayBinderProvider { *; }
-keep class com.dshpocket.agent.background.IBackgroundDisplayService** { *; }
