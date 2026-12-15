package com.dshpocket.agent.background

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.IBinder
import android.os.Process
import android.os.SystemClock
import com.dshpocket.agent.AgentSettingsStore
import com.dshpocket.agent.OutpostAccessibilityService
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Receives the one-time Binder handoff from [BackgroundDisplayDaemon] (running at
 * shell UID 2000 / root) after verifying both caller UID and single-use cryptographic token.
 */
class BackgroundDisplayBinderProvider : ContentProvider() {

    override fun onCreate(): Boolean {
        val app = context ?: return false
        if (BackgroundModeStore(app).daemonResumeToken() != null) {
            Handler(Looper.getMainLooper()).post { requestResume(app) }
        }
        return true
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        val callerUid = Binder.getCallingUid()
        if (callerUid != Process.SHELL_UID && callerUid != 0) {
            throw SecurityException("Rejected daemon binder from unauthorized uid=$callerUid")
        }
        if (method == METHOD_RESTORE_ACCESSIBILITY_BINDING) return restoreAccessibilityBinding(arg)
        if (method != METHOD_REGISTER_BINDER) {
            throw IllegalArgumentException("Unsupported provider method: $method")
        }
        val rawBinder = extras?.getBinder(EXTRA_BINDER)
            ?: throw IllegalArgumentException("Missing $EXTRA_BINDER binder")

        val app = requireNotNull(context)
        val mode = BackgroundModeStore(app)
        val presented = (arg ?: "").toByteArray(Charsets.UTF_8)
        val resumeToken = synchronized(lock) {
            val pending = pendingSession
            val initial = pending != null && SystemClock.elapsedRealtime() <= pending.expiresAtElapsedMs &&
                MessageDigest.isEqual(presented, pending.expectedBytes)
            val saved = mode.daemonResumeToken()
            val resume = pending == null && saved != null && activeBinder?.isBinderAlive != true &&
                MessageDigest.isEqual(presented, saved.toByteArray(Charsets.UTF_8))
            if (!initial && !resume) throw SecurityException("Invalid or retired daemon registration")
            val token = if (initial) generateUrlSafeToken() else requireNotNull(saved)
            if (initial) check(mode.setDaemonResumeToken(token)) { "Cannot save daemon registration" }
            val settings = AgentSettingsStore(app)
            if (OutpostAccessibilityService.systemGrantPresent(app)) {
                settings.setAccessibilityEverAuthorized(true)
            }
            val shell = IBackgroundDisplayService.Stub.asInterface(rawBinder)
            shell.setAccessibilityRepairConfig(
                settings.accessibilityRepairEnabled(),
                settings.accessibilityEverAuthorized(),
                mode.tcpKeepaliveEnabled(),
            )
            activeBinder = rawBinder
            pendingSession = null
            if (initial) pending?.deliver(rawBinder)
            resuming?.countDown()
            token
        }

        return Bundle().apply {
            putBinder(EXTRA_HOST_WATCHER, HOST_WATCHER_BINDER)
            putString(EXTRA_RESUME_TOKEN, resumeToken)
        }
    }

    private fun restoreAccessibilityBinding(token: String?): Bundle {
        val app = requireNotNull(context)
        val restored = synchronized(lock) {
            val saved = BackgroundModeStore(app).daemonResumeToken()
            if (saved == null || !MessageDigest.isEqual(
                    token.orEmpty().toByteArray(Charsets.UTF_8), saved.toByteArray(Charsets.UTF_8),
                ) || activeBinder?.isBinderAlive != true) {
                throw SecurityException("Invalid or retired daemon registration")
            }
            AgentSettingsStore(app).accessibilityRepairEnabled() && OutpostAccessibilityService.reconnectFrameworkBinding()
        }
        return Bundle().apply { putBoolean(EXTRA_BINDING_RESTORED, restored) }
    }

    class PendingRegistration internal constructor(
        val authority: String,
        val token: String,
        internal val expectedBytes: ByteArray,
        internal val expiresAtElapsedMs: Long,
    ) {
        private val latch = CountDownLatch(1)

        @Volatile
        private var binder: IBinder? = null

        internal fun deliver(received: IBinder) {
            binder = received
            latch.countDown()
        }

        fun await(timeoutMs: Long): IBinder? {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS)
            return binder
        }
    }

    companion object {
        const val AUTHORITY_SUFFIX = ".rurea.bgdisplay"
        const val METHOD_REGISTER_BINDER = "registerBinder"
        const val EXTRA_BINDER = "binder"
        const val EXTRA_HOST_WATCHER = "hostWatcher"
        const val EXTRA_RESUME_TOKEN = "resumeToken"
        const val METHOD_RESTORE_ACCESSIBILITY_BINDING = "restoreAccessibilityBinding"
        const val EXTRA_BINDING_RESTORED = "bindingRestored"

        private const val TOKEN_TTL_MS = 30_000L
        private const val TOKEN_BYTES = 32
        private const val BASE64_URL =
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

        private val lock = Any()
        private val rng = SecureRandom()
        private val HOST_WATCHER_BINDER: IBinder = Binder()

        @Volatile
        private var pendingSession: PendingRegistration? = null

        @Volatile
        private var activeBinder: IBinder? = null

        fun authorityFor(context: Context): String = "${context.packageName}$AUTHORITY_SUFFIX"

        private var resuming: CountDownLatch? = null

        fun requestResume(context: Context) {
            runCatching { context.contentResolver.notifyChange(Uri.parse("content://${authorityFor(context)}"), null, 0) }
        }

        fun awaitRetainedBinder(context: Context): IBinder? {
            currentLiveBinder()?.let { return it }
            if (BackgroundModeStore(context).daemonResumeToken() == null) return null
            val latch = synchronized(lock) {
                resuming ?: CountDownLatch(1).also { resuming = it }
            }
            requestResume(context)
            try {
                latch.await(900, TimeUnit.MILLISECONDS)
            } finally {
                synchronized(lock) { if (resuming === latch) resuming = null }
            }
            return currentLiveBinder()
        }

        fun setAccessibilityRepairEnabled(context: Context, enabled: Boolean): Boolean = synchronized(lock) {
            val settings = AgentSettingsStore(context)
            val mode = BackgroundModeStore(context)
            if (enabled && OutpostAccessibilityService.systemGrantPresent(context)) {
                settings.setAccessibilityEverAuthorized(true)
            }
            val shell = activeBinder?.let(IBackgroundDisplayService.Stub::asInterface)
            if (!enabled) {
                runCatching {
                    shell?.setAccessibilityRepairConfig(
                        false,
                        settings.accessibilityEverAuthorized(),
                        mode.tcpKeepaliveEnabled(),
                    )
                }
            }
            val saved = settings.setAccessibilityRepairEnabled(enabled)
            if (saved && enabled) {
                runCatching {
                    shell?.setAccessibilityRepairConfig(
                        true,
                        settings.accessibilityEverAuthorized(),
                        mode.tcpKeepaliveEnabled(),
                    )
                }
            }
            saved
        }

        fun syncAccessibilityRepairConfig(context: Context) {
            val shell = synchronized(lock) { activeBinder }?.let(IBackgroundDisplayService.Stub::asInterface) ?: return
            val settings = AgentSettingsStore(context)
            val mode = BackgroundModeStore(context)
            if (OutpostAccessibilityService.systemGrantPresent(context)) {
                settings.setAccessibilityEverAuthorized(true)
            }
            runCatching {
                shell.setAccessibilityRepairConfig(
                    settings.accessibilityRepairEnabled(),
                    settings.accessibilityEverAuthorized(),
                    mode.tcpKeepaliveEnabled(),
                )
            }
        }

        fun armPendingToken(context: Context): PendingRegistration? {
            val token = generateUrlSafeToken()
            val expectedBytes = token.toByteArray(Charsets.UTF_8)
            val session = PendingRegistration(
                authority = authorityFor(context),
                token = token,
                expectedBytes = expectedBytes,
                expiresAtElapsedMs = SystemClock.elapsedRealtime() + TOKEN_TTL_MS,
            )
            synchronized(lock) {
                if (activeBinder?.isBinderAlive == true) return null
                check(BackgroundModeStore(context).setDaemonResumeToken(null)) { "Cannot retire daemon registration" }
                pendingSession = session
            }
            requestResume(context)
            return session
        }

        fun currentLiveBinder(): IBinder? {
            val current = synchronized(lock) { activeBinder } ?: return null
            if (!current.isBinderAlive || !current.pingBinder()) {
                synchronized(lock) {
                    if (activeBinder === current) {
                        activeBinder = null
                    }
                }
                return null
            }
            return current
        }

        fun clearActiveBinder(context: Context, expected: IBinder? = null) {
            synchronized(lock) {
                if (expected != null && activeBinder !== expected) return
                pendingSession = null
                activeBinder = null
                BackgroundModeStore(context).setDaemonResumeToken(null)
            }
            requestResume(context)
        }

        fun peekLiveBinder(): IBinder? = activeBinder?.takeIf { it.isBinderAlive }

        private fun generateUrlSafeToken(): String {
            val bytes = ByteArray(TOKEN_BYTES)
            rng.nextBytes(bytes)
            val out = StringBuilder(((bytes.size + 2) / 3) * 4)
            var i = 0
            while (i < bytes.size) {
                val b0 = bytes[i++].toInt() and 0xFF
                val hasB1 = i < bytes.size
                val b1 = if (hasB1) bytes[i++].toInt() and 0xFF else 0
                val hasB2 = i < bytes.size
                val b2 = if (hasB2) bytes[i++].toInt() and 0xFF else 0
                val triple = (b0 shl 16) or (b1 shl 8) or b2
                out.append(BASE64_URL[(triple ushr 18) and 0x3F])
                out.append(BASE64_URL[(triple ushr 12) and 0x3F])
                if (hasB1) out.append(BASE64_URL[(triple ushr 6) and 0x3F])
                if (hasB2) out.append(BASE64_URL[triple and 0x3F])
            }
            return out.toString()
        }
    }
}
