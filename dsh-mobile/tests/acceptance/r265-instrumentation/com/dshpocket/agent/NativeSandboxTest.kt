package com.dshpocket.agent

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.core.SandboxExecRequest
import com.dshpocket.agent.core.SandboxPackManifest
import com.dshpocket.agent.core.ToolStatus
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NativeSandboxTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.also {
        require(it.packageName == "com.dshoutpost.p1.r265")
    }
    private val host = AndroidLinuxSandbox.get(app)
    private fun receipt(name: String, result: Any) { Log.i("RureaSandboxTest", "$name $result") }

    @Test fun nativeRunner() {
        val runner = File(app.applicationInfo.nativeLibraryDir, "librurea_sandbox_runner.so")
        val p = ProcessBuilder(runner.absolutePath, "--self-test").redirectErrorStream(true).start()
        assertTrue(p.waitFor(10, TimeUnit.SECONDS))
        val output = p.inputStream.bufferedReader().readText()
        receipt("runner exit=${p.exitValue()}", output)
        assertEquals(output, 0, p.exitValue())
        assertTrue(output.contains("seccomp ok") && output.contains("runner ok"))
    }

    @Test fun alpine() {
        val pack = File(app.cacheDir, "r265.zip")
        val manifest = SandboxPackManifest.parse(File(app.cacheDir, "r265.json").readText())
        val first = host.executor("first")
        val query = SandboxExecRequest("pwd")
        val sentinel = File(app.filesDir, "r265-private")
        try {
            assertEquals("SANDBOX_NOT_INSTALLED", host.statusJson().getString("code"))
            assertEquals("SANDBOX_NOT_INSTALLED", first.execute(query).code)
            val bad = runCatching { host.manager.installFromZip(pack.toPath(), manifest.copy(sha256 = "0".repeat(64))) }.exceptionOrNull()
            receipt("empty and bad digest", bad?.message.orEmpty())
            assertEquals("PACK_SHA256_MISMATCH", bad?.message)
            pack.inputStream().use { host.manager.importSaf(it, manifest) }
            val root = File(host.manager.status().root!!, manifest.rootfs)
            for (file in listOf(File(root, "bin/sh").canonicalFile, File(root, "lib/ld-musl-x86_64.so.1"),
                File(app.applicationInfo.nativeLibraryDir, "libproot_loader.so"))) {
                receipt(file.name, "mode=" + Integer.toOctalString(Os.stat(file.path).st_mode) + " X_OK=" + file.canExecute())
            }
            val status = host.verifyInstalled()
            receipt("installed", status)
            if (!status.getBoolean("executionAvailable")) {
                val libs = File(app.applicationInfo.nativeLibraryDir)
                val work = File(app.cacheDir, "guest-check-work").apply { mkdirs() }
                val log = File(app.cacheDir, "guest-trace.txt")
                val check = ProcessBuilder(File(libs, "librurea_sandbox_runner.so").path, "--timeout", "5", "--", File(libs, "libproot.so").path,
                    "-v", "9", "--kill-on-exit", "-r", root.path, "-b", work.path + ":/workspace", "-w", "/workspace", "/bin/sh", "-c", "printf RUREA_GUEST_OK").apply {
                    environment().clear()
                    environment().putAll(mapOf("PROOT_LOADER" to File(libs, "libproot_loader.so").path, "PROOT_TMP_DIR" to work.path,
                        "PATH" to "/bin:/usr/bin", "HOME" to "/workspace", "LANG" to "C.UTF-8", "TZ" to "UTC", "TMPDIR" to "/tmp"))
                    redirectErrorStream(true)
                    redirectOutput(log)
                }.start()
                assertTrue(check.waitFor(10, TimeUnit.SECONDS))
                receipt("native diagnostic exit", check.exitValue())
            }
            assertTrue(status.toString(), status.getBoolean("executionAvailable"))
            val self = host.selfTest()
            receipt("guest", self)
            assertEquals(self.toString(), "SANDBOX_SELF_TEST_OK", self.getString("code"))
            val data = first.execute(SandboxExecRequest("awk 'BEGIN {print 2+3 > \"report.csv\"}'"))
            receipt("output", data)
            assertEquals(data.toString(), ToolStatus.OK, data.status)
            val relative = data.producedFiles.single { it.endsWith("/report.csv") }
            assertEquals("5", host.workspaceRoot.resolve(relative).toFile().readText().trim())
            val second = host.executor("second").execute(SandboxExecRequest("test ! -e report.csv"))
            assertEquals(ToolStatus.OK, second.status)
            val network = first.execute(SandboxExecRequest("/usr/bin/rurea-check net"))
            receipt("network", network)
            assertEquals(network.toString(), ToolStatus.OK, network.status)
            sentinel.writeText("private canary")
            AgentRuntime.get(app).soul.save(false, "R265 synthetic private fixture")
            assertTrue(File(app.noBackupFilesDir, "persona/SOUL.md").isFile)
            val private = first.execute(SandboxExecRequest("/usr/bin/rurea-check private"))
            receipt("private and descriptors", private)
            assertEquals(private.toString(), ToolStatus.OK, private.status)
            val tree = "/usr/bin/rurea-check tree"
            val dir = host.workspaceRoot.resolve(relative).parent.toFile()
            fun checkGone() {
                for (name in listOf("grand.pid", "child.pid")) {
                    val pid = File(dir, name).readText().trim().toInt()
                    val error = runCatching { Os.kill(pid, 0) }.exceptionOrNull() as? ErrnoException
                    assertEquals("survivor $pid", OsConstants.ESRCH, error?.errno)
                    receipt("reaped", pid)
                    assertTrue(File(dir, name).delete())
                }
            }
            val timeout = first.execute(SandboxExecRequest(tree, timeoutMs = 1200))
            receipt("timeout", timeout)
            assertEquals("SANDBOX_TIMEOUT", timeout.code)
            checkGone()
            val stop = AtomicBoolean(false)
            val thread = Thread {
                repeat(100) { if (!File(dir, "grand.pid").exists()) Thread.sleep(20) }
                stop.set(true)
            }.apply { start() }
            val paused = host.executor("first", stop::get).execute(SandboxExecRequest(tree, timeoutMs = 5000))
            thread.join()
            assertEquals("RUREA_PAUSED", paused.code)
            checkGone()
        } finally {
            sentinel.delete()
            val removed = host.uninstall()
            receipt("uninstalled", removed)
            assertEquals(0L, removed.getLong("usedBytes"))
            assertEquals("SANDBOX_NOT_INSTALLED", first.execute(query).code)
        }
    }
}
