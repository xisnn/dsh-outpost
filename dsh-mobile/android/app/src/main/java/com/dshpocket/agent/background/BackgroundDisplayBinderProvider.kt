package com.dshpocket.agent.background

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.Process
import android.os.SystemClock
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Receives the one-time Binder handoff from [BackgroundDisplayDaemon] (running at
 * shell UID 2000 / root) after verifying both caller UID and single-use cryptographic token.
 */
class BackgroundDisplayBinderProvider : ContentProvider() {

    override fun onCreate(): Boolean = true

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
        if (method != METHOD_REGISTER_BINDER) {
            throw IllegalArgumentException("Unsupported provider method: $method")
        }
        val rawBinder = extras?.getBinder(EXTRA_BINDER)
            ?: throw IllegalArgumentException("Missing $EXTRA_BINDER binder")

        val presented = (arg ?: "").toByteArray(Charsets.UTF_8)
        val matchedSession = synchronized(lock) {
            val session = pendingSession
            pendingSession = null
            if (session == null || SystemClock.elapsedRealtime() > session.expiresAtElapsedMs) {
                return@synchronized null
            }
            if (!MessageDigest.isEqual(presented, session.expectedBytes)) {
                return@synchronized null
            }
            activeBinder = rawBinder
            session
        } ?: throw SecurityException("Invalid, expired, or already consumed daemon token")

        matchedSession.deliver(rawBinder)
        return Bundle().apply {
            putBinder(EXTRA_HOST_WATCHER, HOST_WATCHER_BINDER)
        }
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

        fun armPendingToken(context: Context): PendingRegistration {
            val token = generateUrlSafeToken()
            val expectedBytes = token.toByteArray(Charsets.UTF_8)
            val session = PendingRegistration(
                authority = authorityFor(context),
                token = token,
                expectedBytes = expectedBytes,
                expiresAtElapsedMs = SystemClock.elapsedRealtime() + TOKEN_TTL_MS,
            )
            synchronized(lock) {
                pendingSession = session
            }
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

        fun clearActiveBinder() {
            synchronized(lock) {
                pendingSession = null
                activeBinder = null
            }
        }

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
