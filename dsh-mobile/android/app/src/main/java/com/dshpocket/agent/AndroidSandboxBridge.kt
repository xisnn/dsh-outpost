package com.dshpocket.agent

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.Os
import android.system.OsConstants
import com.dshpocket.agent.core.SandboxBridgeGrant
import com.dshpocket.agent.core.SandboxRunBridge
import java.io.ByteArrayOutputStream
import java.io.FileDescriptor
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray

internal class AndroidSandboxBridge(private val grant: SandboxBridgeGrant) : SandboxRunBridge {
    override val environment get() = grant.environment
    override fun registeredFiles() = grant.registeredFiles()
    override fun publishChanged(relative: String) = grant.publishChanged(relative)
    private val listener = LocalServerSocket(grant.socketName)
    private val closed = AtomicBoolean(false)
    @Volatile private var client: LocalSocket? = null
    private val server = Thread({
        while (!closed.get()) {
            val peer = try { listener.accept() } catch (_: Exception) { break }
            peer.use {
                client = peer
                try {
                    if (closed.get() || peer.peerCredentials.uid != Process.myUid()) return@use
                    peer.soTimeout = 1200
                    val nonce = grant.challenge()
                    val output = peer.outputStream
                    output.write("$nonce\n".toByteArray())
                    val response = runCatching {
                        val frame = JSONArray(readFrame(peer.inputStream))
                        require(frame.length() == 3 && (0..2).all { frame.get(it) is String })
                        grant.request(nonce, frame.getString(0), frame.getString(1), frame.getString(2))
                    }.getOrDefault("DENIED")
                    output.write("$response\n".toByteArray())
                } catch (_: Exception) { /* A client may disconnect between frames. */ }
                finally { client = null }
            }
        }
    }, "sandbox-bridge").apply { isDaemon = true; start() }

    override fun finishGuest() {
        if (!closed.compareAndSet(false, true)) return
        // shutdown wakes accept/read even on implementations where close alone is deferred.
        runCatching { Os.shutdown(listener.fileDescriptor, OsConstants.SHUT_RDWR) }
        runCatching { listener.close() }
        client?.let { runCatching { it.shutdownInput() }; runCatching { it.close() } }
        grant.finishGuest()
        server.join()
    }

    override fun close() {
        try { finishGuest() } finally { grant.close() }
    }

    private fun readFrame(stream: InputStream): String {
        val bytes = ByteArrayOutputStream()
        val deadline = android.os.SystemClock.elapsedRealtime() + 1800
        while (bytes.size() < 4096 && android.os.SystemClock.elapsedRealtime() < deadline) {
            val next = stream.read()
            require(next >= 0)
            if (next == 10) return bytes.toString("UTF-8")
            bytes.write(next)
        }
        error("invalid frame")
    }
}

/** Pin each directory and the leaf before copying to storage outside the guest mount. */
internal fun snapshotSandboxFile(workspace: Path, relative: String, destination: Path, active: () -> Boolean) {
    val flags = OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC or OsConstants.O_NONBLOCK
    fun open(path: String, directory: Boolean): ParcelFileDescriptor {
        val fd: FileDescriptor = Os.open(path, flags, 0)
        return try {
            if (directory) require(OsConstants.S_ISDIR(Os.fstat(fd).st_mode))
            ParcelFileDescriptor.dup(fd)
        } finally { Os.close(fd) }
    }
    val parts = relative.split('/')
    var dir = open(workspace.toString(), true)
    try {
        for (name in parts.dropLast(1)) {
            val next = open("/proc/self/fd/${dir.fd}/$name", true)
            dir.close()
            dir = next
        }
        open("/proc/self/fd/${dir.fd}/${parts.last()}", false).use { source ->
            val stat = Os.fstat(source.fileDescriptor)
            require(OsConstants.S_ISREG(stat.st_mode) && stat.st_nlink == 1L && stat.st_size in 0..(64L shl 20))
            Files.createDirectories(destination.parent)
            val temp = Files.createTempFile(destination.parent, ".incoming-", null)
            try {
                ParcelFileDescriptor.AutoCloseInputStream(ParcelFileDescriptor.dup(source.fileDescriptor)).use { input ->
                    Files.newOutputStream(temp).use { out ->
                        val buffer = ByteArray(32768)
                        var count = 0L
                        while (true) {
                            check(active())
                            val n = input.read(buffer)
                            if (n < 0) break
                            count += n
                            require(count <= stat.st_size)
                            out.write(buffer, 0, n)
                        }
                        require(count == stat.st_size)
                    }
                }
                check(active())
                Files.move(temp, destination, StandardCopyOption.ATOMIC_MOVE)
            } finally { Files.deleteIfExists(temp) }
        }
    } finally { dir.close() }
}
