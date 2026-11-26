package com.dshpocket.agent.background

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.AttributionSource
import android.content.Context
import android.content.ContextWrapper
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import android.os.Process
import android.util.Log
import kotlin.system.exitProcess

/**
 * Minimal-privilege UID 2000 daemon spawned via `app_process` over loopback ADB.
 * Instantiates [BackgroundDisplayUserService], registers its [IBackgroundDisplayService]
 * binder with [BackgroundDisplayBinderProvider], and exits automatically when destroyed
 * or when the host app process dies.
 */
object BackgroundDisplayDaemon {

    private const val TAG = "RureaBgDaemon"
    private const val SHELL_PACKAGE = "com.android.shell"

    @JvmStatic
    fun main(args: Array<String>) {
        var authority: String? = null
        var token: String? = null
        for (arg in args) {
            when {
                arg.startsWith("--authority=") -> authority = arg.substringAfter("--authority=")
                arg.startsWith("--token=") -> token = arg.substringAfter("--token=")
            }
        }
        if (authority.isNullOrBlank() || token.isNullOrBlank()) {
            Log.e(TAG, "Missing required --authority or --token argument")
            exitProcess(2)
        }

        prepareLooper()
        setNiceName()

        val shellContext = buildShellContext()
        val service = BackgroundDisplayUserService(shellContext)

        val reply = try {
            registerWithHost(shellContext, authority, token, service.asBinder())
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to register daemon binder with $authority", t)
            runCatching { service.releaseDisplay(-1) }
            exitProcess(3)
        }

        val hostWatcher = reply?.getBinder(BackgroundDisplayBinderProvider.EXTRA_HOST_WATCHER)
        if (hostWatcher != null) {
            runCatching {
                hostWatcher.linkToDeath(
                    {
                        Log.i(TAG, "Host app process died; tearing down background daemon")
                        runCatching { service.destroy() }
                        exitProcess(0)
                    },
                    0,
                )
            }
        }

        Log.i(TAG, "Daemon active (uid=${Process.myUid()}) registered with $authority")
        Looper.loop()
    }

    private fun prepareLooper() {
        runCatching {
            if (Looper.getMainLooper() == null) {
                @Suppress("DEPRECATION")
                Looper.prepareMainLooper()
            }
        }.onFailure {
            runCatching {
                if (Looper.myLooper() == null) {
                    Looper.prepare()
                }
            }
        }
    }

    private fun setNiceName() {
        runCatching {
            val clazz = Class.forName("android.ddm.DdmHandleAppName")
            clazz.getMethod("setAppName", String::class.java, Int::class.javaPrimitiveType)
                .invoke(null, "rurea_bg_daemon", Process.myUid())
        }
    }

    @SuppressLint("PrivateApi", "DiscouragedPrivateApi")
    private fun buildShellContext(): Context {
        val atClass = Class.forName("android.app.ActivityThread")
        var at = runCatching {
            atClass.getMethod("currentActivityThread").invoke(null)
        }.getOrNull()
        if (at == null) {
            at = runCatching { atClass.getMethod("systemMain").invoke(null) }.getOrNull()
                ?: atClass.getDeclaredConstructor().apply { isAccessible = true }.newInstance()
        }
        val sysCtx = atClass.getMethod("getSystemContext").invoke(at) as Context
        val pkgCtx = runCatching {
            sysCtx.createPackageContext(SHELL_PACKAGE, Context.CONTEXT_IGNORE_SECURITY)
        }.getOrDefault(sysCtx)
        return DaemonShellContext(pkgCtx)
    }

    private fun registerWithHost(
        shellContext: Context,
        authority: String,
        token: String,
        binder: IBinder,
    ): Bundle? {
        val extras = Bundle().apply {
            putBinder(BackgroundDisplayBinderProvider.EXTRA_BINDER, binder)
        }
        return try {
            registerViaActivityManager(shellContext, authority, token, extras)
        } catch (primaryError: Throwable) {
            Log.w(TAG, "ActivityManager provider call failed; trying ContentResolver.call", primaryError)
            shellContext.contentResolver.call(
                Uri.parse("content://$authority"),
                BackgroundDisplayBinderProvider.METHOD_REGISTER_BINDER,
                token,
                extras,
            )
        }
    }

    @SuppressLint("PrivateApi")
    private fun registerViaActivityManager(
        shellContext: Context,
        authority: String,
        token: String,
        extras: Bundle,
    ): Bundle? {
        val am = ActivityManager::class.java.getMethod("getService").invoke(null)
        val tokenBinder = Binder()
        val holder = runCatching {
            am.javaClass.getMethod(
                "getContentProviderExternal",
                String::class.java,
                Int::class.javaPrimitiveType,
                IBinder::class.java,
                String::class.java,
            ).invoke(am, authority, 0, tokenBinder, "rurea")
        }.getOrElse {
            am.javaClass.getMethod(
                "getContentProviderExternal",
                String::class.java,
                Int::class.javaPrimitiveType,
                IBinder::class.java,
            ).invoke(am, authority, 0, tokenBinder)
        } ?: error("ContentProviderHolder was null for $authority")

        try {
            val provider = holder.javaClass.getField("provider").get(holder)
                ?: error("ContentProvider $authority returned null provider")

            val methods = provider.javaClass.methods.filter { it.name == "call" }
            for (method in methods) {
                val params = method.parameterTypes
                if (Build.VERSION.SDK_INT >= 31 &&
                    params.size == 5 &&
                    params[0] == AttributionSource::class.java &&
                    params[1] == String::class.java &&
                    params[2] == String::class.java &&
                    params[3] == String::class.java &&
                    params[4] == Bundle::class.java
                ) {
                    return method.invoke(
                        provider,
                        shellContext.attributionSource,
                        authority,
                        BackgroundDisplayBinderProvider.METHOD_REGISTER_BINDER,
                        token,
                        extras,
                    ) as? Bundle
                }
                if (params.size == 5 &&
                    params[0] == String::class.java &&
                    params[1] == String::class.java &&
                    params[2] == String::class.java &&
                    params[3] == String::class.java &&
                    params[4] == Bundle::class.java
                ) {
                    return method.invoke(
                        provider,
                        SHELL_PACKAGE,
                        authority,
                        BackgroundDisplayBinderProvider.METHOD_REGISTER_BINDER,
                        token,
                        extras,
                    ) as? Bundle
                }
            }
            error("No compatible IContentProvider.call signature found")
        } finally {
            runCatching {
                am.javaClass.getMethod(
                    "removeContentProviderExternalAsUser",
                    String::class.java,
                    IBinder::class.java,
                    Int::class.javaPrimitiveType,
                ).invoke(am, authority, tokenBinder, 0)
            }.onFailure {
                runCatching {
                    am.javaClass.getMethod(
                        "removeContentProviderExternal",
                        String::class.java,
                        IBinder::class.java,
                    ).invoke(am, authority, tokenBinder)
                }
            }
        }
    }

    private class DaemonShellContext(base: Context) : ContextWrapper(base) {
        override fun getPackageName(): String = SHELL_PACKAGE

        override fun getOpPackageName(): String = SHELL_PACKAGE

        override fun getAttributionSource(): AttributionSource {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                return AttributionSource.Builder(Process.myUid())
                    .setPackageName(SHELL_PACKAGE)
                    .build()
            }
            return super.getAttributionSource()
        }
    }
}
