package com.dshpocket.agent

import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.SystemClock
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
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PracticalSandboxTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.also { require(it.packageName == "com.dshoutpost.p1.r266") }
    private val host = AndroidLinuxSandbox.get(app)
    private fun log(text: String) = Log.i("Rurea266", text)
    private fun install() {
        val manifest = SandboxPackManifest.parse(File(app.cacheDir, "manifest.json").readText())
        if (host.manager.installedManifest()?.sha256 != manifest.sha256) {
            File(app.cacheDir, "practical.zip").inputStream().use { host.manager.importSaf(it, manifest) }
        }
        val result = host.verifyInstalled()
        assertTrue(result.toString(), result.getBoolean("executionAvailable"))
    }
    private fun dir(id: String) = host.workspaceRoot.resolve("sandbox").resolve(UUID.nameUUIDFromBytes(id.toByteArray()).toString()).toFile().apply { mkdirs() }

    @Test fun shellLanguagesAndDenials() {
        val runner = File(app.applicationInfo.nativeLibraryDir, "librurea_sandbox_runner.so")
        val test = ProcessBuilder(runner.path, "--self-test").redirectErrorStream(true).start()
        assertTrue(test.waitFor(8, TimeUnit.SECONDS))
        val lines = test.inputStream.bufferedReader().readLines()
        assertEquals(lines.toString(), 0, test.exitValue()); assertTrue(lines.containsAll(listOf("runner ok", "seccomp ok", "pty ok"))); log("self-test $lines")
        install()
        val sess = "r266-checks"; val work = dir(sess)
        val messages = mutableListOf<String>(); val paths = mutableListOf<String>()
        val exec = host.executor(sess, onProgress = { messages.add(it) }, onArtifact = { paths.add(it) })
        fun run(command: String, expected: Int = 0): String {
            val result = exec.execute(SandboxExecRequest(command, 30000))
            log("exit=${result.exitCode} stdout=${result.stdout.take(600)} stderr=${result.stderr.take(1000)}")
            assertEquals(command + " " + result, expected, result.exitCode); return result.stdout.trim()
        }
        assertEquals("RED BLUE", run("printf 'red blue' | tr a-z A-Z"))
        assertEquals("two", run("( printf 'two\\n' >&2 ) > one.txt 2>&1 && cp one.txt two.txt && cat two.txt"))
        assertEquals("9", run("python3 -c 'import statistics; print(statistics.median([3,9,12]))'"))
        assertEquals("12", run("node -e 'console.log([3,4].reduce((a,b)=>a*b))'"))
        assertEquals("", run("rurea-bridge progress checking")); assertEquals(listOf("checking"), messages)
        run("rurea-bridge artifact /workspace/two.txt"); assertEquals("two", host.workspaceRoot.resolve(paths.single()).toFile().readText().trim())
        File(work, "link").delete(); Files.createSymbolicLink(File(work, "link").toPath(), File(work, "two.txt").toPath())
        run("rurea-bridge artifact /workspace/link", 1)
        val other = dir("r266-other"); File(other, "other.txt").writeText("other")
        File(work, "linkdir").delete(); Files.createSymbolicLink(File(work, "linkdir").toPath(), other.toPath())
        run("rurea-bridge artifact /workspace/linkdir/other.txt", 1)
        File(work, "negative.py").writeText("""
            import subprocess, os
            def deny(path):
                result = subprocess.run(['rurea-bridge', 'artifact', path], capture_output=True)
                assert result.returncode and b'DENIED' in result.stderr, result
            deny('/workspace/../another/other.txt')
            deny('/workspace/SOUL.md')
            os.environ['RUREA_BRIDGE_TOKEN'] = '00' * 32
            deny('/workspace/two.txt')
            print('wrong token, sibling and reserved paths denied')
        """.trimIndent())
        run("python3 negative.py")
        val oldSocket = run("printenv RUREA_BRIDGE_SOCKET > socket.txt").let { File(work, "socket.txt").readText().trim() }
        assertTrue(runCatching { LocalSocket().use { it.connect(LocalSocketAddress(oldSocket)) } }.isFailure)
        // A credential retained by a preceding command cannot authorize a fresh socket.
        File(work, "retired.py").writeText("""
            import os, pathlib, subprocess, sys
            old = pathlib.Path('.retired-test-key')
            if sys.argv[1] == 'remember': old.write_text(os.environ['RUREA_BRIDGE_TOKEN'])
            else:
                os.environ['RUREA_BRIDGE_TOKEN'] = old.read_text(); old.unlink()
                r = subprocess.run(['rurea-bridge','artifact','/workspace/two.txt'],capture_output=True)
                assert r.returncode and b'DENIED' in r.stderr
                print('expired token denied')
        """.trimIndent())
        run("python3 retired.py remember"); run("python3 retired.py check")
        val probe = File(work, "probe"); File(app.cacheDir, "probe").copyTo(probe, true); check(probe.setExecutable(true))
        File(app.filesDir, "r265-private").writeText("synthetic canary"); AgentRuntime.get(app).soul.save(false, "R266 synthetic private fixture")
        assertTrue(File(app.noBackupFilesDir, "persona/SOUL.md").isFile)
        run("./probe net"); run("./probe private")
        fun gone() {
            val name = File(work,"lifetime.txt").readText().trim()
            assertTrue(runCatching { LocalSocket().use { it.connect(LocalSocketAddress(name)) } }.isFailure)
            for (name in listOf("child.pid", "grand.pid")) {
                val file = File(work,name); val pid = file.readText().trim().toInt()
                assertEquals(OsConstants.ESRCH, (runCatching { Os.kill(pid,0) }.exceptionOrNull() as? ErrnoException)?.errno)
                log("reaped $name $pid ESRCH"); file.delete()
            }
        }
        val tree = "printenv RUREA_BRIDGE_SOCKET > lifetime.txt && exec ./probe tree"
        val timeout = exec.execute(SandboxExecRequest(tree, 1500)); assertEquals("SANDBOX_TIMEOUT", timeout.code); gone()
        val stop = AtomicBoolean(); val trigger = Thread { repeat(150) { if (!File(work,"grand.pid").exists()) Thread.sleep(20) }; stop.set(true) }.also { it.start() }
        val cancelled = host.executor(sess, stop::get).execute(SandboxExecRequest(tree, 6000)); trigger.join()
        assertEquals("RUREA_PAUSED", cancelled.code); gone()
    }

    @Test fun terminalLifecycle() {
        install()
        val work = dir("r266-pty")
        File(app.cacheDir,"probe").copyTo(File(work,"probe"),true).setExecutable(true)
        val output = StringBuffer(); val close = AtomicBoolean()
        val process = java.util.concurrent.CompletableFuture<Pair<Process,File>>()
        val result = java.util.concurrent.CompletableFuture<Int>()
        val worker = Thread {
            runCatching { host.terminal("r266-pty", 65, 18, close::get,
                { p, size -> process.complete(Pair(p, size)) }, { output.append(it) }, {}) }
                .onSuccess(result::complete).onFailure(result::completeExceptionally)
        }.also { it.start() }
        fun awaitEvidence(predicate: () -> Boolean) {
            val end = SystemClock.elapsedRealtime() + 10000
            while (!predicate() && SystemClock.elapsedRealtime() < end) Thread.sleep(50)
            assertTrue(output.toString().takeLast(2000), predicate())
        }
        try {
            val (p,size) = process.get(10,TimeUnit.SECONDS)
            fun send(text:String) { p.outputStream.write(text.toByteArray()); p.outputStream.flush() }
            send("stty size\n"); awaitEvidence { "18 65" in output }
            size.writeText("77 23\n"); Thread.sleep(450); send("stty size\n"); awaitEvidence { "23 77" in output }
            send("sleep 90\n"); Thread.sleep(450); send("\u0003"); send("printf 'after%s\\n' interrupt\n")
            awaitEvidence { "afterinterrupt" in output }
            send("./probe tree\n"); awaitEvidence { File(work,"grand.pid").exists() }
            close.set(true); result.get(12,TimeUnit.SECONDS)
            assertFalse(p.isAlive)
            for (name in listOf("child.pid", "grand.pid")) {
                val pid = File(work,name).readText().trim().toInt()
                assertEquals(OsConstants.ESRCH,(runCatching { Os.kill(pid,0) }.exceptionOrNull() as? ErrnoException)?.errno)
                File(work,name).delete(); log("terminal exit reaped $name $pid ESRCH")
            }
            log("terminal interrupt and resize: $output")
        } finally { close.set(true); worker.join(10000) }
    }

    @Test fun conversation() {
        install()
        val settings = AgentSettingsStore(app)
        settings.save("openai_compat", "http://127.0.0.1:29666/v1", "rurea-local", "local-fixture")
        settings.setApprovalMode("balanced")
        val id = AgentRuntime.get(app).createSession("月度统计").getString("activeSessionId")
        val runtime = AgentRuntime.get(app,id); val work = dir(id)
        File(work,"sales.csv").writeText("品类,金额\n茶,12\n茶,18\n纸,10\n纸,无效\n")
        File(app.cacheDir,"analysis.py").copyTo(File(work,"analysis.py"),true).appendText("\nimport time\ntime.sleep(2)\n")
        runtime.startCloudWithAttachments("清洗工作区里的销售 CSV，生成中文图表和表格", null)
        val deadline = SystemClock.elapsedRealtime() + 90000
        val approved = mutableSetOf<String>(); var live = false
        while (SystemClock.elapsedRealtime() < deadline) {
            val snap = runtime.snapshot(); val pending = snap.optJSONObject("pendingApproval")
            if (pending != null && approved.add(pending.getString("callId"))) {
                assertEquals("sandbox_exec", pending.getString("toolName")); runtime.decide(pending.getString("callId"),pending.getString("digest"),true)
            }
            val docs = snap.optJSONArray("deliverables")?.toString().orEmpty()
            if (snap.optBoolean("active") && docs.contains("summary.xlsx") && snap.getJSONArray("events").toString().contains("sandbox_progress")) live = true
            val messages = runtime.thread().toString().replace("\\/","/")
            if (messages.contains("summary.xlsx") && messages.contains("chart.png") && !snap.optBoolean("active")) {
                assertTrue("missing live progress or output", live); assertEquals(1, approved.size)
                val prefix = "sandbox-outputs/" + UUID.nameUUIDFromBytes(id.toByteArray()) + "/"
                val rows = runtime.outputs.list().filter { it.relativePath.startsWith(prefix) }
                assertTrue(rows.any { it.name == "summary.xlsx" && it.kind == "xlsx" }); assertTrue(rows.any { it.name == "chart.png" })
                for (row in rows) {
                    assertTrue(messages.contains(row.relativePath))
                    runtime.outputs.resolve(row.relativePath).toFile().copyTo(File(app.cacheDir,row.name),true)
                }
                File(app.cacheDir,"conversation-proof.json").writeText(messages)
                log("live progress and 2 published outputs before finish; approval count=1"); return
            }
            Thread.sleep(100)
        }
        fail("conversation incomplete: " + runtime.snapshot())
    }

    @Test fun pauseAndRemove() {
        install()
        fun tryOpen() = runCatching { host.terminal("r266-blocked", 80, 24, { false }, { _, _ -> error("unexpected terminal") }, {}, {}) }.exceptionOrNull()?.message
        val settings = AgentSettingsStore(app)
        val previous = settings.paused()
        try { settings.setPaused(true); assertEquals("RUREA_PAUSED", tryOpen()) } finally { settings.setPaused(previous) }
        assertEquals(0L, host.uninstall().getLong("usedBytes"))
        assertEquals("SANDBOX_NOT_INSTALLED", tryOpen())
        log("paused and missing-pack terminal opens rejected; pack usedBytes=0")
    }
}
