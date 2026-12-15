package com.dshpocket.agent.background

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.AttributionSource
import android.content.Context
import android.content.ContextWrapper
import android.database.ContentObserver
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import android.util.Log
import kotlin.system.exitProcess

/**
 * Minimal-privilege UID 2000 daemon spawned via `app_process` over loopback ADB.
 * Instantiates [BackgroundDisplayUserService], registers its [IBackgroundDisplayService]
 * binder with [BackgroundDisplayBinderProvider]. The optional accessibility monitor
 * uses the same process and drops all display surfaces when its host dies.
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

        val handler = Handler(requireNotNull(Looper.myLooper()))
        val host = HostRegistration(shellContext, handler, authority, service)
        service.startAccessibilityMonitor(handler, host::recoverAccessibility, host::checkDetached)

        val reply = try {
            registerWithHost(shellContext, authority, token, service.asBinder())
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to register daemon binder with $authority", t)
            runCatching { service.releaseDisplay(-1) }
            exitProcess(3)
        }

        host.attach(reply ?: exitProcess(3))
        Log.i(TAG, "Daemon active (uid=${Process.myUid()}) registered with $authority")
        Looper.loop()
    }

    private class HostRegistration(
        private val shell: Context,
        private val handler: Handler,
        private val authority: String,
        private val service: BackgroundDisplayUserService,
    ) {
        private var host: IBinder? = null
        private var token: String? = null
        private val observer = object : ContentObserver(handler) {
            override fun onChange(selfChange: Boolean) { reattach() }
        }

        fun attach(reply: Bundle) {
            val watcher = reply.getBinder(BackgroundDisplayBinderProvider.EXTRA_HOST_WATCHER) ?: exitProcess(3)
            if (token == null) {
                token = reply.getString(BackgroundDisplayBinderProvider.EXTRA_RESUME_TOKEN) ?: exitProcess(3)
                runCatching { shell.contentResolver.registerContentObserver(Uri.parse("content://$authority"), false, observer) }
                    .onFailure { Log.w(TAG, "Host reattachment observation unavailable", it) }
            }
            host = watcher
            try {
                watcher.linkToDeath({ handler.post { detach(watcher) } }, 0)
            } catch (_: android.os.RemoteException) {
                detach(watcher)
            }
        }

        private fun detach(watcher: IBinder) {
            if (host !== watcher) return
            host = null
            service.releaseDisplays()
            if (!service.retainForAccessibility()) service.destroy()
            service.accessibilityHostExited()
            Log.i(TAG, "Host process exited; accessibility monitor still active (shell pid=" + Process.myPid() + ")")
        }

        fun checkDetached(retain: Boolean) {
            if (host != null) return
            if (!retain) service.destroy()
            if (service.hostProcessRunning()) reattach()
        }

        fun reattach() {
            if (host?.isBinderAlive == true) return
            host?.let(::detach)
            if (!service.retainForAccessibility()) return
            val resumeToken = token ?: return
            try {
                val reply = registerWithHost(shell, authority, resumeToken, service.asBinder())
                attach(reply ?: exitProcess(3))
            } catch (_: SecurityException) {
                service.destroy()
            } catch (failure: Exception) {
                Log.w(TAG, "Host reattachment unavailable", failure)
            }
        }

        fun recoverAccessibility(): Boolean {
            reattach()
            if (host?.isBinderAlive != true) return false
            val resumeToken = token ?: return false
            return runCatching {
                callHost(shell, authority, BackgroundDisplayBinderProvider.METHOD_RESTORE_ACCESSIBILITY_BINDING, resumeToken)
                    ?.getBoolean(BackgroundDisplayBinderProvider.EXTRA_BINDING_RESTORED) == true
            }.getOrDefault(false)
        }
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
        return callHost(shellContext, authority, BackgroundDisplayBinderProvider.METHOD_REGISTER_BINDER, token, extras)
    }

    private fun callHost(
        shellContext: Context,
        authority: String,
        operation: String,
        token: String,
        extras: Bundle = Bundle(),
    ): Bundle? {
        return try {
            callViaActivityManager(shellContext, authority, operation, token, extras)
        } catch (primaryError: Throwable) {
            Log.w(TAG, "ActivityManager provider call failed; trying ContentResolver.call", primaryError)
            shellContext.contentResolver.call(
                Uri.parse("content://$authority"),
                operation,
                token,
                extras,
            )
        }
    }

    @SuppressLint("PrivateApi")
    private fun callViaActivityManager(
        shellContext: Context,
        authority: String,
        operation: String,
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
                        operation,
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
                        operation,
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
