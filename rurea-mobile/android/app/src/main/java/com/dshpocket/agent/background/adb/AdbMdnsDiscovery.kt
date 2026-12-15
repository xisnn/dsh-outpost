package com.dshpocket.agent.background.adb

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import androidx.annotation.RequiresApi
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.Executors

/**
 * Discovers local Android Wireless Debugging pairing (`_adb-tls-pairing._tcp`) and
 * connect (`_adb-tls-connect._tcp`) services on this device via [NsdManager].
 */
class AdbMdnsDiscovery(
    context: Context,
    private val onEndpointChanged: (State) -> Unit,
) {
    data class Endpoint(
        val host: String,
        val port: Int,
        val serviceName: String,
    )

    data class State(
        val discovering: Boolean,
        val pairing: Endpoint?,
        val connect: Endpoint?,
    )

    private val nsd = context.applicationContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
    private val lock = Any()
    private val executor: Executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "rurea-adb-mdns").apply { isDaemon = true }
    }
    private val pairingEntries = ConcurrentHashMap<String, Endpoint>()
    private val connectEntries = ConcurrentHashMap<String, Endpoint>()
    private val infoCallbacks = ConcurrentHashMap<String, Any>()

    private var running = false
    private var pairingListener: NsdManager.DiscoveryListener? = null
    private var connectListener: NsdManager.DiscoveryListener? = null

    fun currentState(): State = synchronized(lock) {
        State(
            discovering = running,
            pairing = pairingEntries.values.firstOrNull(),
            connect = connectEntries.values.firstOrNull(),
        )
    }

    fun start() {
        val manager = nsd ?: return
        synchronized(lock) {
            if (running) return
            running = true
            pairingListener = createDiscoveryListener(PAIRING_SERVICE_TYPE, pairingEntries).also {
                runCatching { manager.discoverServices(PAIRING_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, it) }
            }
            connectListener = createDiscoveryListener(CONNECT_SERVICE_TYPE, connectEntries).also {
                runCatching { manager.discoverServices(CONNECT_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, it) }
            }
        }
        emitState()
    }

    fun stop() {
        val manager = nsd
        synchronized(lock) {
            if (!running) return
            running = false
            pairingListener?.let { listener -> runCatching { manager?.stopServiceDiscovery(listener) } }
            connectListener?.let { listener -> runCatching { manager?.stopServiceDiscovery(listener) } }
            pairingListener = null
            connectListener = null

            if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                for (cb in infoCallbacks.values) {
                    @Suppress("UNCHECKED_CAST")
                    (cb as? NsdManager.ServiceInfoCallback)?.let {
                        runCatching { manager.unregisterServiceInfoCallback(it) }
                    }
                }
            }
            infoCallbacks.clear()
            pairingEntries.clear()
            connectEntries.clear()
        }
        emitState()
    }

    private fun emitState() {
        onEndpointChanged(currentState())
    }

    private fun createDiscoveryListener(
        serviceType: String,
        targetMap: ConcurrentHashMap<String, Endpoint>,
    ): NsdManager.DiscoveryListener = object : NsdManager.DiscoveryListener {
        override fun onStartDiscoveryFailed(type: String?, errorCode: Int) = Unit

        override fun onStopDiscoveryFailed(type: String?, errorCode: Int) = Unit

        override fun onDiscoveryStarted(type: String?) = Unit

        override fun onDiscoveryStopped(type: String?) = Unit

        override fun onServiceFound(serviceInfo: NsdServiceInfo) {
            resolveEndpoint(serviceType, serviceInfo, targetMap)
        }

        override fun onServiceLost(serviceInfo: NsdServiceInfo) {
            targetMap.remove(serviceInfo.serviceName)
            emitState()
        }
    }

    private fun resolveEndpoint(
        serviceType: String,
        serviceInfo: NsdServiceInfo,
        targetMap: ConcurrentHashMap<String, Endpoint>,
    ) {
        val manager = nsd ?: return
        val key = "$serviceType:${serviceInfo.serviceName}"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            registerApi34Callback(manager, key, serviceInfo, targetMap)
        } else {
            @Suppress("DEPRECATION")
            manager.resolveService(
                serviceInfo,
                object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo?, errorCode: Int) = Unit

                    override fun onServiceResolved(resolved: NsdServiceInfo) {
                        val host = resolved.host ?: return
                        acceptResolved(resolved.serviceName, listOf(host), resolved.port, targetMap)
                    }
                },
            )
        }
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private fun registerApi34Callback(
        manager: NsdManager,
        key: String,
        serviceInfo: NsdServiceInfo,
        targetMap: ConcurrentHashMap<String, Endpoint>,
    ) {
        if (infoCallbacks.containsKey(key)) return
        val cb = object : NsdManager.ServiceInfoCallback {
            override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {
                infoCallbacks.remove(key)
            }

            override fun onServiceUpdated(updated: NsdServiceInfo) {
                acceptResolved(updated.serviceName, updated.hostAddresses, updated.port, targetMap)
            }

            override fun onServiceLost() {
                targetMap.remove(serviceInfo.serviceName)
                emitState()
            }

            override fun onServiceInfoCallbackUnregistered() {
                infoCallbacks.remove(key)
            }
        }
        infoCallbacks[key] = cb
        runCatching { manager.registerServiceInfoCallback(serviceInfo, executor, cb) }
            .onFailure { infoCallbacks.remove(key) }
    }

    private fun acceptResolved(
        serviceName: String,
        addresses: List<InetAddress>,
        port: Int,
        targetMap: ConcurrentHashMap<String, Endpoint>,
    ) {
        if (port <= 0 || addresses.isEmpty()) return
        val localAddrs = collectLocalAddresses()
        val matchingLocal = addresses.any { addr ->
            addr.isLoopbackAddress || localAddrs.any { it.hostAddress == addr.hostAddress }
        }
        if (!matchingLocal) return

        // Prefer 127.0.0.1 when listening on wildcard/loopback, else use resolved local IPv4/address.
        val preferredHost = when {
            isTcpReachable("127.0.0.1", port) -> "127.0.0.1"
            else -> addresses.firstOrNull { it is Inet4Address }?.hostAddress
                ?: addresses.first().hostAddress
                ?: "127.0.0.1"
        }
        if (preferredHost != "127.0.0.1" && !isTcpReachable(preferredHost, port)) {
            return
        }

        targetMap[serviceName] = Endpoint(
            host = preferredHost,
            port = port,
            serviceName = serviceName,
        )
        emitState()
    }

    companion object {
        const val PAIRING_SERVICE_TYPE = "_adb-tls-pairing._tcp"
        const val CONNECT_SERVICE_TYPE = "_adb-tls-connect._tcp"

        fun isTcpReachable(host: String, port: Int, timeoutMs: Int = 500): Boolean {
            if (port <= 0) return false
            return runCatching {
                Socket().use { sock ->
                    sock.connect(InetSocketAddress(host, port), timeoutMs)
                }
                true
            }.getOrDefault(false)
        }

        private fun collectLocalAddresses(): List<InetAddress> = runCatching {
            NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
                .flatMap { it.inetAddresses.toList() }
        }.getOrDefault(emptyList())
    }
}
