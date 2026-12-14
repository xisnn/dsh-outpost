package com.dshpocket.agent.core

import java.net.InetAddress
import java.net.URI

fun interface HostResolver {
    fun resolveAll(host: String): List<InetAddress>
}

object DefaultHostResolver : HostResolver {
    override fun resolveAll(host: String): List<InetAddress> =
        InetAddress.getAllByName(host).toList()
}

data class ValidatedWebUrl(
    val allowed: Boolean,
    val normalizedUrl: String? = null,
    val origin: String? = null,
    val error: String? = null,
)

/**
 * Pure-JVM public-web URL & SSRF validator for web_search and web_fetch.
 *
 * Security boundaries:
 * - Blocks non-HTTP(S) schemes (file://, content://, intent://, javascript:, data:)
 *   and payment URI schemes via [LocalActionUrlPolicy].
 * - Requires HTTPS for public web access (plain HTTP rejected unless explicitly permitted
 *   for self-hosted SearXNG or loopback test harnesses).
 * - Blocks inline credentials (`user:pass@host`).
 * - Resolves DNS addresses via [HostResolver] and rejects loopback, RFC1918, CGNAT/Tailscale,
 *   cloud metadata (`169.254.169.254`), Android emulator host (`10.0.2.2`), IPv6 ULA/link-local,
 *   and IPv4-mapped private IPv6 addresses to mitigate DNS rebinding / SSRF.
 */
object WebUrlPolicy {
    private const val MAX_URL_LEN = 2048
    private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
    private val LOOPBACK_HOSTS = setOf("localhost", "127.0.0.1", "::1")
    private val SENSITIVE_HEADERS = setOf(
        "authorization",
        "proxy-authorization",
        "cookie",
        "x-api-key",
        "x-subscription-token",
    )

    fun validatePublicWebUrl(
        rawUrl: String?,
        allowLoopbackHttpForTest: Boolean = false,
        allowPrivateEndpoint: Boolean = false,
        resolver: HostResolver = DefaultHostResolver,
    ): ValidatedWebUrl {
        val clean = rawUrl?.trim().orEmpty()
        if (clean.isEmpty()) {
            return ValidatedWebUrl(allowed = false, error = "url cannot be empty")
        }
        if (clean.length > MAX_URL_LEN) {
            return ValidatedWebUrl(allowed = false, error = "url exceeds $MAX_URL_LEN characters")
        }
        if (SoulPersonaPolicy.reserved(clean)) return ValidatedWebUrl(allowed = false, error = SoulPersonaPolicy.RESERVED)
        if (LocalActionUrlPolicy.isPaymentScheme(clean) || BrowserSecurityPolicy.isFinancialUrl(clean)) {
            return ValidatedWebUrl(allowed = false, error = "payment URI scheme is hard-denied")
        }
        val uri = try {
            URI(clean)
        } catch (_: Exception) {
            return ValidatedWebUrl(allowed = false, error = "invalid URL syntax")
        }
        if (uri.isOpaque) {
            return ValidatedWebUrl(allowed = false, error = "opaque URI is not allowed")
        }
        if (uri.rawUserInfo != null) {
            return ValidatedWebUrl(allowed = false, error = "inline URL credentials are not allowed")
        }
        val scheme = uri.scheme?.trim()?.lowercase()
            ?: return ValidatedWebUrl(allowed = false, error = "URL scheme is required")
        val rawHost = uri.host?.trim()?.lowercase()?.removePrefix("[")?.removeSuffix("]")
            ?.takeIf { it.isNotEmpty() }
            ?: return ValidatedWebUrl(allowed = false, error = "URL host is required")
        if (uri.port != -1 && uri.port !in 1..65535) {
            return ValidatedWebUrl(allowed = false, error = "invalid port: ${uri.port}")
        }

        val isLoopbackName = rawHost in LOOPBACK_HOSTS || rawHost.endsWith(".localhost")
        val schemeAllowed = when (scheme) {
            "https" -> true
            "http" -> (allowLoopbackHttpForTest && isLoopbackName) || allowPrivateEndpoint
            else -> false
        }
        if (!schemeAllowed) {
            return ValidatedWebUrl(
                allowed = false,
                error = if (scheme == "http") {
                    "only HTTPS URLs are allowed on the public web"
                } else {
                    "unsupported URL scheme: $scheme"
                },
            )
        }

        if (!allowPrivateEndpoint && !(allowLoopbackHttpForTest && isLoopbackName)) {
            if (isDisallowedHostname(rawHost) || isLiteralDisallowedIp(rawHost)) {
                return ValidatedWebUrl(allowed = false, error = "private or internal host is blocked: $rawHost")
            }
            val addresses = try {
                resolver.resolveAll(rawHost)
            } catch (error: Exception) {
                return ValidatedWebUrl(allowed = false, error = "DNS lookup failed for $rawHost: ${error.message}")
            }
            if (addresses.isEmpty()) {
                return ValidatedWebUrl(allowed = false, error = "DNS returned no addresses for $rawHost")
            }
            for (addr in addresses) {
                if (isDisallowedAddress(addr, allowFakeIpRange = true)) {
                    return ValidatedWebUrl(
                        allowed = false,
                        error = "resolved address ${addr.hostAddress} is blocked for public web requests",
                    )
                }
            }
        }

        val originPort = if (uri.port > 0) uri.port else if (scheme == "https") 443 else 80
        return ValidatedWebUrl(
            allowed = true,
            normalizedUrl = clean,
            origin = "$scheme://$rawHost:$originPort",
        )
    }

    /**
     * Lightweight syntactic filter for search result snippets before any network call:
     * rejects non-HTTPS links, payment schemes, inline credentials, and private host literals.
     */
    fun isSafeResultUrlSyntax(
        rawUrl: String?,
        allowLoopbackHttpForTest: Boolean = false,
    ): Boolean {
        val clean = rawUrl?.trim().orEmpty()
        if (clean.isEmpty() || clean.length > MAX_URL_LEN) return false
        if (SoulPersonaPolicy.reserved(clean)) return false
        if (LocalActionUrlPolicy.isPaymentScheme(clean) || BrowserSecurityPolicy.isFinancialUrl(clean)) return false
        val uri = runCatching { URI(clean) }.getOrNull() ?: return false
        if (uri.isOpaque || uri.rawUserInfo != null) return false
        val scheme = uri.scheme?.trim()?.lowercase() ?: return false
        val host = uri.host?.trim()?.lowercase()?.removePrefix("[")?.removeSuffix("]")
            ?.takeIf { it.isNotEmpty() } ?: return false
        val isLoopbackName = host in LOOPBACK_HOSTS || host.endsWith(".localhost")
        if (scheme == "http" && !(allowLoopbackHttpForTest && isLoopbackName)) return false
        if (scheme != "https" && scheme != "http") return false
        if (allowLoopbackHttpForTest && isLoopbackName) return true
        return !isDisallowedHostname(host) && !isLiteralDisallowedIp(host)
    }

    /**
     * Executes GET while re-validating every redirect hop through [validatePublicWebUrl],
     * capping hops to [maxRedirects], and stripping sensitive headers on cross-origin hops.
     */
    fun executeSafeGetWithRedirects(
        transport: HttpTransport,
        initialUrl: String,
        headers: Map<String, String> = emptyMap(),
        maxBytes: Int = 512 * 1024,
        maxRedirects: Int = 3,
        allowLoopbackHttpForTest: Boolean = false,
        allowPrivateEndpoint: Boolean = false,
        resolver: HostResolver = DefaultHostResolver,
    ): Pair<String, HttpResponse> {
        var currentUrl = initialUrl
        var currentHeaders = headers
        var firstOrigin: String? = null
        var hops = 0

        while (true) {
            val validation = validatePublicWebUrl(
                rawUrl = currentUrl,
                allowLoopbackHttpForTest = allowLoopbackHttpForTest,
                allowPrivateEndpoint = allowPrivateEndpoint,
                resolver = resolver,
            )
            if (!validation.allowed || validation.normalizedUrl == null) {
                throw SecurityException(validation.error ?: "blocked URL")
            }
            val safeUrl = validation.normalizedUrl
            if (firstOrigin == null) {
                firstOrigin = validation.origin
            } else if (validation.origin != firstOrigin) {
                currentHeaders = currentHeaders.filterKeys { it.lowercase() !in SENSITIVE_HEADERS }
            }

            val response = transport.get(
                HttpGetRequest(
                    url = safeUrl,
                    headers = currentHeaders,
                    maxBytes = maxBytes,
                ),
            )
            if (response.status !in REDIRECT_CODES) {
                return safeUrl to response
            }

            hops += 1
            if (hops > maxRedirects) {
                throw IllegalStateException("too many redirects (max $maxRedirects)")
            }
            val location = response.header("location")?.trim()?.takeIf { it.isNotEmpty() }
                ?: throw IllegalStateException("redirect HTTP ${response.status} missing Location header")
            currentUrl = URI(safeUrl).resolve(location).toString()
        }
    }

    private fun isDisallowedHostname(host: String): Boolean {
        if (host in LOOPBACK_HOSTS) return true
        if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true
        if (host == "metadata.google.internal") return true
        return false
    }

    private fun isLiteralDisallowedIp(host: String): Boolean {
        val v4 = parseIpv4Bytes(host)
        if (v4 != null) return isDisallowedIpv4Bytes(v4)
        if (host.contains(':')) {
            val parsed = runCatching { InetAddress.getByName(host) }.getOrNull() ?: return true
            return isDisallowedAddress(parsed)
        }
        return false
    }

    private fun isDisallowedAddress(addr: InetAddress, allowFakeIpRange: Boolean = false): Boolean {
        if (addr.isAnyLocalAddress || addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isSiteLocalAddress || addr.isMulticastAddress) {
            return true
        }
        val bytes = addr.address
        if (bytes.size == 4) {
            return isDisallowedIpv4Bytes(bytes, allowFakeIpRange = allowFakeIpRange)
        }
        if (bytes.size == 16) {
            // Check IPv4-mapped IPv6 ::ffff:a.b.c.d
            val isV4Mapped = (0..9).all { bytes[it] == 0.toByte() } &&
                bytes[10] == 0xff.toByte() &&
                bytes[11] == 0xff.toByte()
            if (isV4Mapped) {
                return isDisallowedIpv4Bytes(bytes.copyOfRange(12, 16), allowFakeIpRange = allowFakeIpRange)
            }
            // All-zeros ::
            if (bytes.all { it == 0.toByte() }) return true
            // Loopback ::1
            if ((0..14).all { bytes[it] == 0.toByte() } && bytes[15] == 1.toByte()) return true
            val b0 = bytes[0].toInt() and 0xff
            val b1 = bytes[1].toInt() and 0xff
            // Unique local fc00::/7
            if ((b0 and 0xfe) == 0xfc) return true
            // Link local fe80::/10
            if (b0 == 0xfe && (b1 and 0xc0) == 0x80) return true
            // Multicast ff00::/8
            if (b0 == 0xff) return true
        }
        return false
    }

    private fun parseIpv4Bytes(host: String): ByteArray? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val out = ByteArray(4)
        for (i in 0..3) {
            val num = parts[i].toIntOrNull() ?: return null
            if (num !in 0..255) return null
            out[i] = num.toByte()
        }
        return out
    }

    private fun isDisallowedIpv4Bytes(bytes: ByteArray, allowFakeIpRange: Boolean = false): Boolean {
        if (bytes.size != 4) return true
        val b0 = bytes[0].toInt() and 0xff
        val b1 = bytes[1].toInt() and 0xff
        val b2 = bytes[2].toInt() and 0xff
        return when {
            b0 == 0 -> true // 0.0.0.0/8
            b0 == 10 -> true // 10.0.0.0/8 (includes 10.0.2.2 emulator host)
            b0 == 100 && b1 in 64..127 -> true // 100.64.0.0/10 CGNAT / Tailscale
            b0 == 127 -> true // 127.0.0.0/8 loopback
            b0 == 169 && b1 == 254 -> true // 169.254.0.0/16 link-local / cloud metadata
            b0 == 172 && b1 in 16..31 -> true // 172.16.0.0/12
            b0 == 192 && b1 == 0 && (b2 == 0 || b2 == 2) -> true // 192.0.0.0/24 & TEST-NET-1
            b0 == 192 && b1 == 168 -> true // 192.168.0.0/16
            b0 == 198 && (b1 == 18 || b1 == 19) -> !allowFakeIpRange // 198.18.0.0/15 allowed for DNS Fake-IP proxies only
            b0 >= 224 -> true // multicast & reserved
            else -> false
        }
    }
}
