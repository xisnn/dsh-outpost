package com.dshpocket.agent.core

import com.sun.net.httpserver.HttpServer
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinuxSandboxTest {
    @Test
    fun bundledAlpinePackContainsPythonAndNoHeavyOptionalPackages() {
        for (abi in listOf("arm64-v8a", "x86_64")) {
            val candidates = listOf(
                Path.of("../app/src/main/sandbox-packs/$abi"),
                Path.of("rurea-mobile/android/app/src/main/sandbox-packs/$abi"),
            )
            val source = candidates.firstOrNull { Files.isDirectory(it) }
                ?: return // The lightweight core module can still run standalone.
            val manifest = SandboxPackManifest.parse(Files.readString(source.resolve("manifest.json")))
            val packZip = source.resolve("pack.zip")
            assertEquals("alpine-python3", manifest.id)
            assertEquals(abi, manifest.abi)
            assertTrue(manifest.sizeBytes > 1_000_000L)
            assertEquals(manifest.sizeBytes, Files.size(packZip))
            assertEquals(manifest.sha256, sha256(Files.readAllBytes(packZip)))
            ZipFile(packZip.toFile()).use { zip ->
                val names = zip.entries().asSequence().map { it.name }.toList()
                assertTrue(zip.getEntry("rootfs/bin/busybox") != null)
                assertTrue(zip.getEntry("rootfs/usr/bin/python3.12") != null)
                assertTrue(zip.getEntry("rootfs/usr/lib/libpython3.12.so.1.0") != null)
                assertTrue(zip.getEntry("rootfs/usr/bin/node") == null)
                assertTrue(
                    names.none {
                        it.startsWith("rootfs/usr/lib/python3.12/site-packages/") &&
                            it != "rootfs/usr/lib/python3.12/site-packages/" &&
                            it != "rootfs/usr/lib/python3.12/site-packages/README.txt"
                    },
                )
                val linksEntry = zip.getEntry("rootfs-links.json")
                val execsEntry = zip.getEntry("rootfs-executables.json")
                assertNotNull(linksEntry)
                assertNotNull(execsEntry)
                val linksText = zip.getInputStream(linksEntry).bufferedReader().use { it.readText() }
                val execsText = zip.getInputStream(execsEntry).bufferedReader().use { it.readText() }
                assertTrue(linksText.contains("\"usr/bin/python3\":\"python3.12\""))
                assertTrue(execsText.contains("\"bin/busybox\""))
                assertTrue(execsText.contains("\"usr/bin/python3.12\""))
                assertTrue(execsText.contains("lib/ld-musl-"))
            }
        }
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun buildPackZip(entries: Map<String, ByteArray?>): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            entries.forEach { (name, content) ->
                zip.putNextEntry(ZipEntry(name))
                if (content != null && !name.endsWith("/")) zip.write(content)
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private fun validPackZip(): ByteArray = buildPackZip(
        mapOf(
            "rootfs/" to null,
            "rootfs/etc/" to null,
            "rootfs/etc/os-release" to "NAME=\"Alpine Linux\"\nVERSION_ID=3.21.0\n".toByteArray(),
            "rootfs/bin/" to null,
            "rootfs/bin/sh" to "#!/bin/sh\necho ok\n".toByteArray(),
        ),
    )

    private fun manifestFor(
        bytes: ByteArray,
        abi: String = "x86_64",
        downloadUrl: String? = null,
        shaOverride: String? = null,
    ) = SandboxPackManifest(
        id = "alpine-mini-$abi",
        version = "3.21.0",
        abi = abi,
        sha256 = shaOverride ?: sha256(bytes),
        sizeBytes = bytes.size.toLong(),
        downloadUrl = downloadUrl,
    )

    @Test fun installedPackNeedsAnIsolatedBackendAndSurvivesInterruptedReplacement() {
        val base = Files.createTempDirectory("sandbox-recovery-")
        val packs = base.resolve("packs")
        val bytes = validPackZip()
        val manifest = manifestFor(bytes)
        LinuxSandboxPackManager(packs, "x86_64").importSaf(ByteArrayInputStream(bytes), manifest)
        Files.move(packs.resolve(manifest.id), packs.resolve("." + manifest.id + ".previous-abc123"))
        val recovered = LinuxSandboxPackManager(packs, "x86_64")
        assertEquals(manifest.id, recovered.status().id)
        val workspace = base.resolve("untouched")
        val result = LinuxSandboxExecutor(recovered, workspace).execute(SandboxExecRequest("pwd"))
        assertEquals(ToolStatus.DENIED, result.status)
        assertEquals(SandboxPackPolicy.ISOLATION_UNAVAILABLE, result.code)
        assertFalse(Files.exists(workspace))
    }

    @Test
    fun resolvesAbiCatalogAndRejectsUnsupportedAbi() {
        val arm = SandboxPackManifest("alpine-arm", "3.21", "arm64-v8a", "a".repeat(64), 1024)
        val x86 = SandboxPackManifest("alpine-x86", "3.21", "x86_64", "b".repeat(64), 2048)
        val catalogJson = "{\"packs\":[${arm.toJsonString()},${x86.toJsonString()}]}"
        val parsed = SandboxPackManifest.parseCatalog(catalogJson)
        assertEquals(2, parsed.size)
        assertEquals("alpine-arm", SandboxPackPolicy.resolveManifest(parsed, "arm64-v8a")?.id)
        assertEquals("alpine-x86", SandboxPackPolicy.resolveManifest(parsed, "x86_64")?.id)
        val rejected = runCatching { SandboxPackPolicy.requireSupportedAbi("armeabi-v7a") }
        assertTrue(rejected.isFailure)
    }

    @Test
    fun rejectsCorruptSha256AndLeavesZeroTemporaryFiles() {
        val base = Files.createTempDirectory("rurea-sandbox-sha-")
        val installRoot = base.resolve("packs")
        val manager = LinuxSandboxPackManager(installRoot, "x86_64")
        val zipBytes = validPackZip()
        val badManifest = manifestFor(zipBytes, shaOverride = "0".repeat(64))

        val error = runCatching {
            manager.importSaf(ByteArrayInputStream(zipBytes), badManifest)
        }.exceptionOrNull()
        assertNotNull(error)
        assertTrue(error!!.message.orEmpty().contains("PACK_SHA256_MISMATCH"))
        assertFalse(manager.status().installed)
        assertEquals(0L, manager.status().usedBytes)
        val leftovers = Files.list(base).use { it.toList() }.filter { it != installRoot }
        assertTrue("expected no leftover temp files, found $leftovers", leftovers.isEmpty())
        assertTrue(Files.list(installRoot).use { it.toList() }.isEmpty())
    }

    @Test
    fun rejectsZipSlipEntriesAndAllowsNormalDirectoryEntries() {
        assertEquals("rootfs/etc", SandboxPackPolicy.checkArchivePath("rootfs/etc/", isDirectory = true))
        for (bad in listOf("../escape.sh", "/etc/passwd", "rootfs/../../evil", "C:\\Windows\\evil", "a//b", "a/./b")) {
            assertTrue("expected rejection for $bad", runCatching { SandboxPackPolicy.checkArchivePath(bad) }.isFailure)
        }
        val base = Files.createTempDirectory("rurea-sandbox-zipslip-")
        val installRoot = base.resolve("packs")
        val manager = LinuxSandboxPackManager(installRoot, "x86_64")
        val evilZip = buildPackZip(mapOf("../escape.txt" to "nope".toByteArray(), "rootfs/ok.txt" to "ok".toByteArray()))
        val err = runCatching {
            manager.importSaf(ByteArrayInputStream(evilZip), manifestFor(evilZip))
        }.exceptionOrNull()
        assertNotNull(err)
        assertTrue(err!!.message.orEmpty().contains("Zip-Slip"))
        assertFalse(Files.exists(base.resolve("escape.txt")))
        assertFalse(manager.status().installed)
    }

    @Test
    fun downloadsOverHttpWithProgressAndSupportsCancellation() {
        val zipBytes = validPackZip()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/pack.zip") { exchange ->
            exchange.sendResponseHeaders(200, zipBytes.size.toLong())
            exchange.responseBody.use { it.write(zipBytes) }
        }
        server.start()
        try {
            val url = "http://127.0.0.1:${server.address.port}/pack.zip"
            val base = Files.createTempDirectory("rurea-sandbox-http-")
            val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
            val manifest = manifestFor(zipBytes, downloadUrl = url)

            val cancelErr = runCatching {
                manager.download(URI(url), manifest, cancelled = { true })
            }.exceptionOrNull()
            assertNotNull(cancelErr)
            assertTrue(cancelErr!!.message.orEmpty().contains("PACK_DOWNLOAD_CANCELLED"))
            assertFalse(manager.status().installed)

            var maxProgress = 0L
            val installed = manager.download(URI(url), manifest, onProgress = { done, _ ->
                maxProgress = maxOf(maxProgress, done)
            })
            assertTrue(installed.installed)
            assertEquals("SANDBOX_READY", installed.code)
            assertTrue(installed.usedBytes > 0L)
            assertTrue(maxProgress >= zipBytes.size.toLong())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun importsViaSafAndUninstallsCleanlyToZeroBytes() {
        val base = Files.createTempDirectory("rurea-sandbox-saf-")
        val installRoot = base.resolve("packs")
        val manager = LinuxSandboxPackManager(installRoot, "arm64-v8a")
        val zipBytes = validPackZip()
        val status = manager.importSaf(ByteArrayInputStream(zipBytes), manifestFor(zipBytes, abi = "arm64-v8a"))
        assertTrue(status.installed)
        assertEquals("arm64-v8a", status.abi)
        assertTrue(status.usedBytes > 0L)

        // Persists across restart.
        val reloaded = LinuxSandboxPackManager(installRoot, "arm64-v8a")
        assertTrue(reloaded.status().installed)
        assertEquals(status.id, reloaded.status().id)

        val freed = reloaded.uninstall()
        assertTrue(freed > 0L)
        val after = reloaded.status()
        assertFalse(after.installed)
        assertEquals("SANDBOX_NOT_INSTALLED", after.code)
        assertEquals(0L, after.usedBytes)
    }

    @Test
    fun buildsStandardProotAlpineLaunchSpecWithOfflineIsolation() {
        val base = Files.createTempDirectory("rurea-sandbox-spec-")
        val installRoot = base.resolve("packs")
        val workspace = base.resolve("workspace").also { Files.createDirectories(it) }
        val manager = LinuxSandboxPackManager(installRoot, "x86_64")
        val zipBytes = validPackZip()
        val installed = manager.importSaf(ByteArrayInputStream(zipBytes), manifestFor(zipBytes))
        val manifest = requireNotNull(manager.installedManifest())

        val offline = SandboxPackPolicy.launchSpec(
            manifest = manifest,
            root = Path.of(installed.root!!),
            workspace = workspace,
            command = listOf("/bin/sh", "-c", "echo hi"),
            networkAllowed = false,
        )
        assertFalse(offline.argv.contains(manifest.entrypoint))
        assertTrue(offline.argv.contains("-w") && offline.argv.contains("/workspace"))
        assertTrue(offline.mounts.any { it.endsWith(":/workspace") })
        assertTrue(offline.mounts.any { it.endsWith(":/tmp") })
        assertFalse(offline.mounts.any { it.endsWith(":/etc/resolv.conf") || it.endsWith(":/dev") })
        assertEquals(false, offline.networkAllowed)
        assertNull(offline.env["RES_OPTIONS"])
        assertNull(offline.env["http_proxy"])

        val optIn = runCatching { SandboxPackPolicy.launchSpec(manifest, Path.of(installed.root!!), workspace,
            listOf("/bin/sh", "-c", "echo hi"), networkAllowed = true) }
        assertEquals(SandboxPackPolicy.SANDBOX_NETWORK_DENIED, optIn.exceptionOrNull()?.message)
    }

    @Test
    fun returnsStructuredNotInstalledGuidanceWhenPackIsMissing() {
        val base = Files.createTempDirectory("rurea-sandbox-missing-")
        val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
        val workspace = base.resolve("workspace").also { Files.createDirectories(it) }
        val statusOut = SandboxStatusTool(manager).execute(ToolCall("c1", "sandbox_status"))
        assertEquals(ToolStatus.OK, statusOut.status)
        assertTrue(statusOut.content.contains("SANDBOX_NOT_INSTALLED"))
        assertTrue(statusOut.content.contains("guidance"))

        val execOut = SandboxExecTool(LinuxSandboxExecutor(manager, workspace))
            .execute(ToolCall("c2", "sandbox_exec", mapOf("command" to "echo hello")))
        assertEquals(ToolStatus.ERROR, execOut.status)
        assertTrue(execOut.content.contains("SANDBOX_NOT_INSTALLED"))
    }

    @Test
    fun blocksSoulMdPrivatePathsTraversalAndPrivilegeEscalation() {
        assertEquals(SandboxPackPolicy.SOUL_PATH_DENIED, SandboxPackPolicy.validateCommand("cat SOUL.md", false, false))
        assertEquals(SandboxPackPolicy.SOUL_PATH_DENIED, SandboxPackPolicy.validateCommand("head -n 5 ../persona/soul.md", false, false))
        assertEquals(SandboxPackPolicy.SOUL_PATH_DENIED, SandboxPackPolicy.validateCommand("grep x \"SOUL.md\"", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_POLICY_DENIED, SandboxPackPolicy.validateCommand("ls shared_prefs", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_POLICY_DENIED, SandboxPackPolicy.validateCommand("cat /data/data/com.dshpocket/files/secret", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_POLICY_DENIED, SandboxPackPolicy.validateCommand("ls ../agent-runs", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_POLICY_DENIED, SandboxPackPolicy.validateCommand("cat /proc/self/environ", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_POLICY_DENIED, SandboxPackPolicy.validateCommand("sudo id", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_POLICY_DENIED, SandboxPackPolicy.validateCommand("unshare -r sh", false, false))
        assertNull(SandboxPackPolicy.validateCommand("echo ok 2>/dev/null > out.txt", false, false))
    }

    @Test
    fun enforcesDefaultOfflinePolicyAndForbidsUnattendedNetworking() {
        assertEquals(SandboxPackPolicy.SANDBOX_NETWORK_DENIED, SandboxPackPolicy.validateCommand("curl https://example.com", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_NETWORK_DENIED, SandboxPackPolicy.validateCommand("wget http://example.com", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_NETWORK_DENIED, SandboxPackPolicy.validateCommand("ping -c 1 1.1.1.1", false, false))
        assertEquals(SandboxPackPolicy.SANDBOX_NETWORK_DENIED, SandboxPackPolicy.validateCommand("echo ok", networkAllowed = true, unattended = false))
        assertEquals(SandboxPackPolicy.UNATTENDED_NETWORK_DENIED, SandboxPackPolicy.validateCommand("curl https://example.com", networkAllowed = true, unattended = true))
    }

    @Test
    fun integratesWithActionSafetyPolicyAcrossStrictBalancedFullAccessAndUnattended() {
        val statusVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext("sandbox_status", ToolRisk.READ, approvalMode = ActionSafetyPolicy.ApprovalMode.STRICT),
        )
        assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, statusVerdict.tier)

        val strictExec = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext("sandbox_exec", ToolRisk.WRITE, mapOf("command" to "echo hi > a.txt"), approvalMode = ActionSafetyPolicy.ApprovalMode.STRICT),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, strictExec.tier)
        assertEquals("SANDBOX_EXEC_APPROVAL", strictExec.code)

        val balancedExec = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext("sandbox_exec", ToolRisk.WRITE, mapOf("command" to "echo hi > a.txt"), approvalMode = ActionSafetyPolicy.ApprovalMode.BALANCED),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, balancedExec.tier)

        val soulInFullAccess = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext("sandbox_exec", ToolRisk.WRITE, mapOf("command" to "cat SOUL.md"), approvalMode = ActionSafetyPolicy.ApprovalMode.FULL_ACCESS),
        )
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, soulInFullAccess.tier)
        assertEquals(SandboxPackPolicy.SOUL_PATH_DENIED, soulInFullAccess.code)

        val unattendedNet = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext("sandbox_exec", ToolRisk.WRITE, mapOf("command" to "curl https://example.com", "networkAllowed" to true), unattended = true),
        )
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, unattendedNet.tier)
        assertEquals(SandboxPackPolicy.UNATTENDED_NETWORK_DENIED, unattendedNet.code)

        val unattendedNormal = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext("sandbox_exec", ToolRisk.WRITE, mapOf("command" to "echo hi"), unattended = true),
        )
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, unattendedNormal.tier)
        assertEquals(ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE, unattendedNormal.code)
    }

    @Test
    fun terminatesTimedOutProcessAndDestroysTreeWithoutLeaks() {
        val base = Files.createTempDirectory("rurea-sandbox-timeout-")
        val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
        val workspace = base.resolve("workspace").also { Files.createDirectories(it) }
        val zipBytes = validPackZip()
        manager.importSaf(ByteArrayInputStream(zipBytes), manifestFor(zipBytes))

        val destroyed = AtomicBoolean(false)
        val latch = CountDownLatch(1)
        val fakeProcess = object : Process() {
            override fun getOutputStream(): OutputStream = OutputStream.nullOutputStream()
            override fun getInputStream(): InputStream = ByteArrayInputStream("partial".toByteArray())
            override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))
            override fun waitFor(): Int {
                latch.await()
                return 137
            }
            override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = latch.await(timeout, unit)
            override fun exitValue(): Int = 137
            override fun destroy() {
                destroyed.set(true)
                latch.countDown()
            }
            override fun destroyForcibly(): Process {
                destroyed.set(true)
                latch.countDown()
                return this
            }
        }
        val executor = LinuxSandboxExecutor(manager, workspace, processFactory = { _, _, _ -> fakeProcess })
        val result = executor.execute(SandboxExecRequest("sleep 60", timeoutMs = 150L))
        assertEquals(ToolStatus.ERROR, result.status)
        assertEquals(SandboxPackPolicy.SANDBOX_TIMEOUT, result.code)
        assertTrue(destroyed.get())
    }

    @Test
    fun truncatesOversizedStdoutToProtectMemory() {
        val base = Files.createTempDirectory("rurea-sandbox-trunc-")
        val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
        val workspace = base.resolve("workspace").also { Files.createDirectories(it) }
        val zipBytes = validPackZip()
        manager.importSaf(ByteArrayInputStream(zipBytes), manifestFor(zipBytes))

        val huge = ByteArray(SandboxPackPolicy.MAX_OUTPUT_BYTES + 40_000) { 'A'.code.toByte() }
        val fakeProcess = object : Process() {
            override fun getOutputStream(): OutputStream = OutputStream.nullOutputStream()
            override fun getInputStream(): InputStream = ByteArrayInputStream(huge)
            override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))
            override fun waitFor(): Int = 0
            override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = true
            override fun exitValue(): Int = 0
            override fun destroy() {}
        }
        val executor = LinuxSandboxExecutor(manager, workspace, processFactory = { _, _, _ -> fakeProcess })
        val result = executor.execute(SandboxExecRequest("yes A"))
        assertEquals(ToolStatus.OK, result.status)
        assertTrue(result.truncated)
        assertEquals(SandboxPackPolicy.MAX_OUTPUT_BYTES, result.stdout.toByteArray(Charsets.UTF_8).size)
    }

    @Test
    fun keepsTheVerifiedPackInstalledUntilExecutionReleasesIt() {
        val base = Files.createTempDirectory("rurea-sandbox-verify-")
        val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
        val zip = validPackZip()
        manager.importSaf(ByteArrayInputStream(zip), manifestFor(zip))
        val executor = LinuxSandboxExecutor(manager, base.resolve("workspace"), backendReady = {
            assertEquals("SANDBOX_BUSY", runCatching { manager.uninstall() }.exceptionOrNull()?.message)
            false
        }, processFactory = { _, _, _ -> error("unverified pack executed") })
        assertEquals(SandboxPackPolicy.ISOLATION_UNAVAILABLE, executor.execute(SandboxExecRequest("pwd")).code)
        assertTrue(manager.uninstall() > 0)
    }

    @Test
    fun stopsImmediatelyWhenRureaIsPaused() {
        val base = Files.createTempDirectory("rurea-sandbox-pause-")
        val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
        val workspace = base.resolve("workspace").also { Files.createDirectories(it) }
        val zipBytes = validPackZip()
        manager.importSaf(ByteArrayInputStream(zipBytes), manifestFor(zipBytes))

        val paused = AtomicBoolean(true)
        val executor = LinuxSandboxExecutor(manager, workspace, paused = { paused.get() })
        val res = executor.execute(SandboxExecRequest("echo hi"))
        assertEquals(ToolStatus.DENIED, res.status)
        assertEquals(SandboxPackPolicy.RUREA_PAUSED, res.code)
    }

    @Test
    fun tracksNewWorkspaceDeliverablesAndExcludesHiddenFiles() {
        val base = Files.createTempDirectory("rurea-sandbox-outputs-")
        val manager = LinuxSandboxPackManager(base.resolve("packs"), "x86_64")
        val workspace = base.resolve("workspace").also { Files.createDirectories(it) }
        val zipBytes = validPackZip()
        manager.importSaf(ByteArrayInputStream(zipBytes), manifestFor(zipBytes))
        Files.writeString(workspace.resolve("existing.txt"), "old")

        val reported = mutableListOf<String>()
        val executor = LinuxSandboxExecutor(
            manager = manager,
            workspace = workspace,
            onOutputs = { reported.addAll(it) },
            processFactory = { _, _, _ ->
                Files.writeString(workspace.resolve("report.csv"), "k,v\n1,2\n")
                Files.createDirectories(workspace.resolve("charts"))
                Files.writeString(workspace.resolve("charts/plot.svg"), "<svg/>")
                Files.writeString(workspace.resolve(".hidden"), "skip")
                object : Process() {
                    override fun getOutputStream(): OutputStream = OutputStream.nullOutputStream()
                    override fun getInputStream(): InputStream = ByteArrayInputStream("done\n".toByteArray())
                    override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))
                    override fun waitFor(): Int = 0
                    override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = true
                    override fun exitValue(): Int = 0
                    override fun destroy() {}
                }
            },
        )
        val res = executor.execute(SandboxExecRequest("generate_report"))
        assertEquals(ToolStatus.OK, res.status)
        assertEquals(listOf("charts/plot.svg", "report.csv"), res.producedFiles)
        assertEquals(listOf("charts/plot.svg", "report.csv"), reported)
    }
}
