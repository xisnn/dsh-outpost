package com.dshpocket.agent.background

import android.content.Context

/** Persisted "auto-start background display" preference; local-only. */
class BackgroundModeStore(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences("agent-background-mode", Context.MODE_PRIVATE)

    fun enabled(): Boolean =
        if (prefs.contains(KEY_ENABLED)) {
            prefs.getBoolean(KEY_ENABLED, false)
        } else {
            everAuthorized() || builtinPaired()
        }

    fun setEnabled(value: Boolean) {
        prefs.edit().putBoolean(KEY_ENABLED, value).apply()
    }

    /**
     * Whether this install has ever created a background display. After a
     * revocation the process is force-stopped by Shizuku, so the controller
     * has no in-memory history; this flag lets the UI say "permission was
     * revoked" instead of "permission was never granted".
     */
    fun everAuthorized(): Boolean = prefs.getBoolean(KEY_EVER_AUTHORIZED, false)

    fun markAuthorized() {
        if (!everAuthorized()) prefs.edit().putBoolean(KEY_EVER_AUTHORIZED, true).apply()
    }

    fun builtinPaired(): Boolean = prefs.getBoolean(KEY_BUILTIN_PAIRED, false)

    fun setBuiltinPaired(value: Boolean) {
        prefs.edit().putBoolean(KEY_BUILTIN_PAIRED, value).apply()
    }

    fun daemonResumeToken(): String? = prefs.getString(KEY_DAEMON_RESUME_TOKEN, null)

    fun setDaemonResumeToken(token: String?): Boolean =
        prefs.edit().putString(KEY_DAEMON_RESUME_TOKEN, token).commit()

    fun lastConnectPort(): Int = prefs.getInt(KEY_LAST_CONNECT_PORT, -1)

    fun setLastConnectPort(port: Int) {
        prefs.edit().putInt(KEY_LAST_CONNECT_PORT, port).apply()
    }

    fun tcpKeepaliveEnabled(): Boolean = prefs.getBoolean(KEY_TCP_KEEPALIVE_ENABLED, true)

    fun setTcpKeepaliveEnabled(value: Boolean) = synchronized(tcpKeepaliveLock) {
        prefs.edit().putBoolean(KEY_TCP_KEEPALIVE_ENABLED, value).apply()
    }

    /** Serialize the ADB packet write with disabling the preference. */
    fun sendIfTcpKeepaliveEnabled(send: () -> Unit): Boolean = synchronized(tcpKeepaliveLock) {
        if (!tcpKeepaliveEnabled()) return@synchronized false
        send()
        true
    }

    private companion object {
        val tcpKeepaliveLock = Any()
        const val KEY_TCP_KEEPALIVE_ENABLED = "tcp_keepalive_enabled"
        const val KEY_ENABLED = "enabled"
        const val KEY_EVER_AUTHORIZED = "ever_authorized"
        const val KEY_BUILTIN_PAIRED = "builtin_paired"
        const val KEY_DAEMON_RESUME_TOKEN = "daemon_resume_token"
        const val KEY_LAST_CONNECT_PORT = "last_connect_port"
    }
}
