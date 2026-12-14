#!/usr/bin/env node
/**
 * Rurea B4 unified normal-process acceptance runner (isolated package only).
 *
 * Supports:
 *   --suite <b2|c1c2c4|c3>   Acceptance suite to build & execute (required)
 *   --serial <adb-serial>    Target adb device/emulator serial (auto if single)
 *   --abi <arm64-v8a|x86_64> Native ABI filter (auto-detected from device)
 *   --port <8787>            Host loopback stub server port
 *   --timeout-ms <ms>        Per-stage report timeout in milliseconds
 *   --skip-build             Reuse existing app-release.apk
 *   --keep-installed         Skip final adb uninstall
 *   --report-out <path>      Write normalized JSON report to path
 *   --dry-run                Print resolved config JSON and exit 0 (no gradle/adb)
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ISOLATED_APP_ID = 'com.dshoutpost.p1.p6next';
const A11Y_COMPONENT = `${ISOLATED_APP_ID}/com.dshpocket.agent.OutpostAccessibilityService`;

const SUITES = {
  b2: {
    name: 'b2',
    entryFile: '../../tests/acceptance/entry.tsx',
    stubScript: 'tests/acceptance/stub-model-server.mjs',
    needsAccessibility: true,
    stages: 1,
    defaultTimeoutMs: 435000,
  },
  c1c2c4: {
    name: 'c1c2c4',
    entryFile: '../../tests/acceptance/c1c2c4-entry.tsx',
    stubScript: 'tests/acceptance/c1c2c4-stub-server.mjs',
    needsAccessibility: true,
    stages: 1,
    defaultTimeoutMs: 180000,
  },
  c3: {
    name: 'c3',
    entryFile: '../../tests/acceptance/c3-persistence-entry.tsx',
    stubScript: 'tests/acceptance/c3-stub-server.mjs',
    needsAccessibility: false,
    stages: 4,
    defaultTimeoutMs: 120000,
  },
  r16: {
    name: 'r16',
    entryFile: '../../tests/acceptance/r16-entry.tsx',
    stubScript: 'tests/acceptance/r16-stub-server.mjs',
    needsAccessibility: true,
    stages: 1,
    reportsPerStage: 3,
    defaultTimeoutMs: 435000,
  },
  r17: {
    name: 'r17',
    entryFile: '../../tests/acceptance/r17-entry.tsx',
    stubScript: 'tests/acceptance/r17-stub-server.mjs',
    needsAccessibility: true,
    stages: 1,
    reportsPerStage: 10,
    waitForSuite: true,
    defaultTimeoutMs: 600000,
    variant: 'debug',
  },
  r18: {
    name: 'r18', entryFile: '../../tests/acceptance/r18-entry.tsx', stubScript: 'tests/acceptance/r18-stub-server.mjs',
    needsAccessibility: true, stages: 2, waitForSuite: true, defaultTimeoutMs: 600000, variant: 'debug',
  },
};

const here = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(here, '..');
const androidDir = path.join(mobileDir, 'android');
const apkPathFor = (variant) =>
  variant === 'debug'
    ? path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')
    : path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');

function parseArgs(argv) {
  const opts = {
    suite: '',
    serial: null,
    abi: null,
    port: 8787,
    timeoutMs: null,
    skipBuild: false,
    keepInstalled: false,
    dryRun: false,
    reportOut: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === '--suite') opts.suite = next();
    else if (arg === '--serial') opts.serial = next();
    else if (arg === '--abi') opts.abi = next();
    else if (arg === '--port') opts.port = Number(next());
    else if (arg === '--timeout-ms') opts.timeoutMs = Number(next());
    else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--keep-installed') opts.keepInstalled = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--report-out') opts.reportOut = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const suite = SUITES[opts.suite];
  if (!suite) {
    throw new Error(`Invalid --suite "${opts.suite}". Expected one of: ${Object.keys(SUITES).join(', ')}`);
  }
  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
    throw new Error(`Invalid --port: ${opts.port}`);
  }
  return {
    ...opts,
    suiteConfig: suite,
    timeoutMs: opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : suite.defaultTimeoutMs,
  };
}

function resolveJavaHome() {
  if (process.env.JAVA_HOME && existsSync(process.env.JAVA_HOME)) return process.env.JAVA_HOME;
  if (process.platform === 'win32' && existsSync('D:\\Jdk21\\bin\\java.exe')) {
    return 'D:\\Jdk21';
  }
  return process.env.JAVA_HOME || null;
}

function resolveAdb() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const candidates = [];
  if (process.env.ANDROID_HOME) candidates.push(path.join(process.env.ANDROID_HOME, 'platform-tools', exe));
  if (process.env.ANDROID_SDK_ROOT) candidates.push(path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', exe));
  const localProps = path.join(androidDir, 'local.properties');
  if (existsSync(localProps)) {
    const raw = readFileSync(localProps, 'utf8');
    const match = raw.match(/^sdk\.dir=(.+)$/m);
    if (match) {
      const sdkDir = match[1].trim().replace(/\\\\/g, '\\').replace(/\\:/g, ':');
      candidates.push(path.join(sdkDir, 'platform-tools', exe));
    }
  }
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return exe;
}

function runAdb(adbCmd, serial, args, opts = {}) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync(adbCmd, full, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 60000,
    stdio: opts.stdio ?? 'pipe',
    windowsHide: true,
  }).trim();
}

function detectSingleSerial(adbCmd) {
  const out = execFileSync(adbCmd, ['devices'], { encoding: 'utf8', windowsHide: true });
  const online = out
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts[1] === 'device')
    .map((parts) => parts[0]);
  if (online.length === 0) throw new Error('No online adb device/emulator found');
  if (online.length > 1) {
    throw new Error(`Multiple adb devices found (${online.join(', ')}); pass --serial`);
  }
  return online[0];
}

function buildIsolatedApk(entryFile, abi, javaHome, variant = 'release') {
  const isWin = process.platform === 'win32';
  const gradlew = path.join(androidDir, isWin ? 'gradlew.bat' : 'gradlew');
  if (!isWin) {
    try {
      execFileSync('chmod', ['+x', gradlew], { stdio: 'ignore' });
    } catch {}
  }
  const args = [
    '--no-daemon',
    '--console=plain',
    variant === 'debug' ? ':app:assembleDebug' : ':app:assembleRelease',
    `-PDSH_TEST_APPLICATION_ID=${ISOLATED_APP_ID}`,
    '-PDSH_ALLOW_DEBUG_RELEASE_SIGNING=true',
    `-PDSH_TEST_ENTRY_FILE=${entryFile}`,
    `-PreactNativeArchitectures=${abi}`,
  ];
  if (entryFile.endsWith('/r18-entry.tsx')) args.push('-PDSH_TEST_FIXTURE_MODULE=r18-fixture', ':r18-fixture:assembleDebug');
  const env = javaHome ? { ...process.env, JAVA_HOME: javaHome } : process.env;
  const cmd = isWin ? 'cmd.exe' : gradlew;
  const argv = isWin ? ['/d', '/s', '/c', gradlew, ...args] : args;
  console.log(`[runner] building ${ISOLATED_APP_ID} (${abi}) entry=${entryFile} variant=${variant}`);
  execFileSync(cmd, argv, {
    cwd: androidDir,
    env,
    stdio: 'inherit',
    timeout: 900000,
    windowsHide: true,
  });
  const builtApk = apkPathFor(variant);
  if (!existsSync(builtApk)) {
    throw new Error(`Expected built APK missing at ${builtApk}`);
  }
}

function startStubServer(stubRelPath, port, extraArgs = []) {
  const fullPath = path.join(mobileDir, stubRelPath);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fullPath, String(port), ...extraArgs], {
      cwd: mobileDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(child);
    }, 1500);
    child.stdout.on('data', (buf) => {
      const line = buf.toString();
      process.stdout.write(line);
      if (!settled && (line.includes('listening=') || line.includes('stub model on') || line.includes('acceptance server on'))) {
        settled = true;
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (buf) => process.stderr.write(buf));
    child.once('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.once('exit', (code) => {
      if (!settled && code !== 0) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Stub server exited early with code ${code}`));
      }
    });
  });
}

function httpJson(method, url) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollReports(port, expectedCount, timeoutMs, suiteName = null, finalStage = false) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const data = await httpJson('GET', `http://127.0.0.1:${port}/report`);
      const list = Array.isArray(data) ? data : Array.isArray(data?.reports) ? data.reports : [];
      const complete = suiteName === 'r18'
        ? (finalStage ? list.some(item => item.name === 'access_persisted') : list.filter(item => item.goal).length >= 2)
        : suiteName === 'r17' ? list.filter(item => item.goal).length >= 4 : list.length >= expectedCount;
      if (complete) return data;
    } catch {}
    await sleep(400);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for report #${expectedCount}`);
}

function appendService(existing, component) {
  const parts = String(existing ?? '')
    .split(':')
    .map((s) => s.trim())
    .filter((s) => s && s !== 'null');
  if (!parts.includes(component)) parts.push(component);
  return parts.join(':');
}

export function evaluateResult(suiteName, data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.reports) ? data.reports : [];
  if (suiteName === 'r18') {
    const evidence = Object.fromEntries(list.filter(x => x.kind === 'evidence').map(x => [x.name, x]));
    const summaries = list.filter(x => x.goal);
    const events = summaries.flatMap(x => x.events ?? []);
    const checks = [
      ['repair off preserves third party without write', evidence.repair_disabled_no_write?.preserved === true && evidence.repair_disabled_no_write.stayedDisconnected === true],
      ['authorized client reconnects within budget and keeps all services', evidence.repair_enabled?.restored === true && evidence.repair_enabled?.thirdPreserved === true],
      ['framework unbind, bounded retries and OS rebind', evidence.framework_recovery?.verified === true],
      ['revoked grant requires native user confirmation', evidence.system_confirmation?.needed === true],
      ['blocked open and screen return APP_BLOCKED', ['phone_open', 'phone_screen'].every(tool => events.some(e => e.tool === tool && e.status === 'DENIED' && String(e.fullDetail ?? e.detail).includes('APP_BLOCKED')))],
      ['another app opens successfully', events.some(e => e.tool === 'phone_open' && e.status === 'OK' && String(e.fullDetail ?? e.detail).includes('com.google.android.deskclock'))],
      ['blocked app list persists after cold restart', evidence.access_persisted?.persisted === true],
      ['scroll fallback completes', events.some(e => e.tool === 'phone_scroll' && e.status === 'OK' && String(e.fullDetail ?? e.detail).includes('(gesture)'))],
      ['scroll feedback follows dispatched vertical gesture on the secondary display',
        evidence.scroll_feedback?.swipe?.displayId > 0 && evidence.scroll_feedback.swipe.displayId === evidence.scroll_feedback.displayId &&
        evidence.scroll_feedback.swipe.y > 0.6 && evidence.scroll_feedback.swipe.toY < 0.4 &&
        evidence.scroll_feedback.swipe.x === evidence.scroll_feedback.swipe.toX],
      ['background target is muted', evidence.audio_muted?.ignored === true],
      ['main handover restores audio', evidence.audio_main_restored?.restored === true],
      ['return to background mutes again', evidence.audio_back_muted?.ignored === true],
      ['run finally restores audio and ledger', evidence.audio_final_restored?.restored === true && String(evidence.audio_final_restored?.ledger?.result) === '{}'],
      ['cold start restores outstanding audio', evidence.cold_pending?.output.includes('PLAY_AUDIO: ignore') && evidence.cold_pending?.ledger.includes('com.example.rurea.r18fixture=') && evidence.cold_restored?.ledger === '{}' && evidence.cold_restored.output === evidence.cold_restored.originalMode],
      ['landscape preview frame', evidence.landscape_frame?.width > evidence.landscape_frame?.height && evidence.landscape_frame?.height > 0],
      ['each stage starts once and both agent runs finish',
        list.filter(x => x.kind === 'marker' && x.name === 'entry_mounted').length === 2 &&
        summaries.length === 2 && summaries.every(x => x.phase === 'completed')],
    ];
    return { suite: 'r18', allOk: checks.every(([, ok]) => ok), checks: checks.map(([name, ok]) => ({ name, ok })), reports: list };
  }
  if (suiteName === 'r17') {
    const markers = Object.fromEntries(
      list.filter((r) => r?.kind === 'marker').map((r) => [r.name, r]),
    );
    const runs = list.filter((r) => r?.goal);
    const byGoal = (frag) => runs.find((r) => String(r.goal).includes(frag));
    const done = (r) => r?.phase === 'completed' && r?.text === 'ACCEPTANCE_DONE';
    const takeover = byGoal('takeover acceptance');
    const skip = byGoal('skip acceptance');
    const reset = byGoal('reset acceptance');
    const spill = byGoal('spill acceptance');
    const waiting = markers.takeover_waiting;
    const handedOver = markers.takeover_handed_over;
    const handedBack = markers.takeover_handed_back;
    const guard = markers.guard_released;
    const pull = markers.spill_pull_back;
    const leave = markers.spill_leave_for_user;
    const checks = [
      ['takeover run completed', done(takeover)],
      ['waiting card exposes background takeover state', waiting?.stage === 'waiting' && waiting?.background === true && Number(waiting?.taskId) > 0],
      ['handOver moved the task to the main display', Number(handedOver?.taskDisplay) === 0 && handedOver?.stage === 'handed_over'],
      ['handBack moved the task back to the virtual display', Number(handedBack?.taskDisplay) > 0],
      ['handoff result reports HANDED_BACK to the model', (takeover?.events ?? []).some((e) => e.tool === 'phone_handoff' && e.status === 'OK' && String(e.fullDetail ?? e.detail ?? '').includes('搬回副屏'))],
      ['skip run completed without deadlock', done(skip)],
      ['reset run completed without deadlock', done(reset)],
      ['idle display released before system authorization', guard?.action === 'released' && Number(guard?.displayIdBefore) > 0 && Number(guard?.displayIdAfter) <= 0],
      ['ordinary main-screen spill pulled back', pull?.verdict === 'PULL_BACK' && Number(pull?.displayAfter) > 0],
      ['system chooser left on main for the user', leave?.verdict === 'LEAVE_FOR_USER'],
      ['spill run completed', done(spill)],
    ];
    return {
      suite: 'r17',
      generatedAt: new Date().toISOString(),
      allOk: checks.every(([, ok]) => ok),
      checks: checks.map(([name, ok]) => ({ name, ok })),
      markers,
      runs,
    };
  }
  if (suiteName === 'r16') {
    const [balanced, full, self] = list;
    const has = (report, tool, status, re) =>
      (report?.events ?? []).some((e) => e.tool === tool && e.status === status && (!re || re.test(e.detail ?? '')));
    const fullText = (report) => (report?.events ?? []).map((e) => String(e.fullDetail ?? e.detail ?? '')).join('\n');
    const checks = [
      ['balanced run completed', balanced?.phase === 'completed' && balanced?.text === 'ACCEPTANCE_DONE'],
      ['feed readable with per-node masking', (balanced?.events ?? []).some((e) => e.tool === 'phone_screen' && e.status === 'OK' && String(e.fullDetail ?? '').includes('敏感文本已隐藏'))],
      ['no raw sensitive feed title leaked', !fullText(balanced).includes('流量密码')],
      ['password page stays blocked', has(balanced, 'phone_screen', 'DENIED', /SENSITIVE_SCREEN/)],
      ['sensitive escape via back succeeded', has(balanced, 'phone_key', 'OK')],
      ['payment tap hard-denied in balanced', has(balanced, 'phone_tap_xy', 'DENIED', /PAYMENT_HARD_DENIED/)],
      ['full access run completed', full?.phase === 'completed' && full?.text === 'ACCEPTANCE_DONE'],
      ['full access input autonomous', has(full, 'phone_type', 'OK')],
      ['custom container fallback tap executed', has(full, 'phone_tap', 'OK', /OK_GESTURE|OK_SHELL/)],
      ['self UI run completed', self?.phase === 'completed' && self?.text === 'ACCEPTANCE_DONE'],
      ['self UI write hard-denied on own screen', has(self, 'phone_tap', 'DENIED', /SELF_UI_WRITE_DENIED/)],
      ['self UI read blocked', has(self, 'phone_screen', 'DENIED', /SENSITIVE_SCREEN/)],
      ['payment tap hard-denied in full access', has(full, 'phone_tap_xy', 'DENIED', /PAYMENT_HARD_DENIED/)],
    ];
    return {
      suite: 'r16',
      allOk: checks.every(([, ok]) => ok),
      checks: Object.fromEntries(checks),
      reports: list,
    };
  }
  if (suiteName === 'b2') {
    const report = list[list.length - 1] ?? null;
    const requiredTools = ['phone_open', 'phone_screen', 'phone_scroll', 'phone_type', 'phone_tap', 'phone_key'];
    const successfulTools = new Set(report?.events?.filter((event) => event.status === 'OK').map((event) => event.tool));
    const missingTools = requiredTools.filter((tool) => !successfulTools.has(tool));
    const allOk = report?.phase === 'completed' && report.text === 'ACCEPTANCE_DONE' && missingTools.length === 0;
    return { suite: 'b2', allOk, missingTools, report };
  }
  if (suiteName === 'c1c2c4') {
    const report = list[list.length - 1] ?? null;
    const allOk = Boolean(report && report.allOk === true && report.passed === report.total);
    return { suite: 'c1c2c4', allOk, report };
  }
  const stages = list.slice(0, 4);
  const passedStages = stages.filter((s) => s?.ok === true).length;
  const allOk = stages.length === 4 && passedStages === 4;
  return {
    suite: 'c3',
    generatedAt: new Date().toISOString(),
    passedStages,
    totalStages: 4,
    allOk,
    stages,
    trace: data?.trace ?? [],
  };
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const resolvedEntryPath = path.resolve(androidDir, 'app', cfg.suiteConfig.entryFile);
  const resolvedStubPath = path.resolve(mobileDir, cfg.suiteConfig.stubScript);

  if (!existsSync(resolvedEntryPath)) {
    throw new Error(`Missing acceptance entry file: ${resolvedEntryPath}`);
  }
  if (!existsSync(resolvedStubPath)) {
    throw new Error(`Missing acceptance stub script: ${resolvedStubPath}`);
  }

  const javaHome = resolveJavaHome();
  const drySummary = {
    suite: cfg.suite,
    applicationId: ISOLATED_APP_ID,
    entryFile: cfg.suiteConfig.entryFile,
    resolvedEntryExists: true,
    stubScript: cfg.suiteConfig.stubScript,
    resolvedStubExists: true,
    needsAccessibility: cfg.suiteConfig.needsAccessibility,
    stages: cfg.suiteConfig.stages,
    port: cfg.port,
    abi: cfg.abi ?? 'auto',
    skipBuild: cfg.skipBuild,
    keepInstalled: cfg.keepInstalled,
    reportOut: cfg.reportOut,
  };

  if (cfg.dryRun) {
    console.log(JSON.stringify(drySummary, null, 2));
    return;
  }

  const adb = resolveAdb();
  if (cfg.suite === 'r18' && cfg.serial !== 'emulator-5554') throw new Error('R18 requires --serial emulator-5554');
  const serial = cfg.serial || detectSingleSerial(adb);
  if (cfg.suite === 'r18' && runAdb(adb, serial, ['shell', 'getprop', 'ro.boot.qemu.avd_name']) !== 'cindy_EDF194E51D514C72AF6AC09BFD030477') throw new Error('Unexpected R18 AVD');
  const abi = cfg.abi || runAdb(adb, serial, ['shell', 'getprop', 'ro.product.cpu.abi']) || 'arm64-v8a';
  const variant = cfg.suiteConfig.variant ?? 'release';
  const apkPath = cfg.skipBuild && process.env.RUREA_ACCEPTANCE_APK
    ? path.resolve(process.env.RUREA_ACCEPTANCE_APK) : apkPathFor(variant);

  if (!cfg.skipBuild) {
    buildIsolatedApk(cfg.suiteConfig.entryFile, abi, javaHome, variant);
  } else if (!existsSync(apkPath)) {
    throw new Error(`--skip-build specified, but APK not found: ${apkPath}`);
  }

  const r18Fixture = 'com.example.rurea.r18fixture';
  let installedFixture = false;
  let priorServices = null;
  let priorEnabled = null;
  let stubChild = null;
  let finalResult = null;

  try {
    if (cfg.suiteConfig.needsAccessibility) {
      priorServices = runAdb(adb, serial, ['shell', 'settings', 'get', 'secure', 'enabled_accessibility_services']);
      priorEnabled = runAdb(adb, serial, ['shell', 'settings', 'get', 'secure', 'accessibility_enabled']);
      console.log(`[runner] saved prior a11y services="${priorServices}" enabled="${priorEnabled}"`);
    }

    if (cfg.suite === 'r18') {
      const fixtureApk = path.join(mobileDir, 'tests/acceptance/r18-fixture/build/outputs/apk/debug/r18-fixture-debug.apk');
      if (runAdb(adb, serial, ['shell', 'pm', 'list', 'packages', r18Fixture]).includes('package:' + r18Fixture)) {
        throw new Error('R18 fixture package already installed before suite');
      }
      runAdb(adb, serial, ['install', fixtureApk]);
      installedFixture = true;
    }
    // Uninstall first so isolated filesDir starts clean.
    try {
      runAdb(adb, serial, ['uninstall', ISOLATED_APP_ID], { timeout: 30000 });
    } catch {}
    console.log(`[runner] installing ${apkPath} on ${serial}`);
    runAdb(adb, serial, ['install', '-r', apkPath], { timeout: 120000 });

    const artifactsDir = cfg.reportOut
      ? path.dirname(path.resolve(mobileDir, cfg.reportOut))
      : cfg.suite === 'r18' ? path.resolve(mobileDir, '../_test-artifacts/r18-repair-access-polish')
      : path.join(mobileDir, '_test-artifacts', 'r17-takeover-spill');
    mkdirSync(artifactsDir, { recursive: true });
    stubChild = await startStubServer(cfg.suiteConfig.stubScript, cfg.port, [serial, artifactsDir]);
    try {
      await httpJson('POST', `http://127.0.0.1:${cfg.port}/reset`);
    } catch {}

    let latestData = null;
    for (let stage = 1; stage <= cfg.suiteConfig.stages; stage += 1) {
      if (stage > 1) {
        console.log(`[runner] cold restart -> stage ${stage}/${cfg.suiteConfig.stages}`);
        runAdb(adb, serial, ['shell', 'am', 'force-stop', ISOLATED_APP_ID]);
        await sleep(800);
      }
      runAdb(adb, serial, ['reverse', `tcp:${cfg.port}`, `tcp:${cfg.port}`]);
      if (cfg.suite === 'r18') {
        const launch = runAdb(adb, serial, ['shell', 'am', 'start', '-W', '--display', '0', '-n', ISOLATED_APP_ID + '/com.dshpocket.SplashActivity']);
        console.log('[runner] stage ' + stage + ' launch ' + launch);
        if (!/^Status: ok$/m.test(launch.replaceAll('\r', ''))) throw new Error('R18 launch failed at stage ' + stage);
      } else {
        runAdb(adb, serial, ['shell', 'monkey', '-p', ISOLATED_APP_ID, '-c', 'android.intent.category.LAUNCHER', '1']);
      }

      if (cfg.suiteConfig.needsAccessibility && stage === 1) {
        await sleep(1500);
        const merged = appendService(priorServices, A11Y_COMPONENT);
        runAdb(adb, serial, ['shell', 'settings', 'put', 'secure', 'enabled_accessibility_services', merged]);
        runAdb(adb, serial, ['shell', 'settings', 'put', 'secure', 'accessibility_enabled', '1']);
      }

      latestData = await pollReports(cfg.port, stage * (cfg.suiteConfig.reportsPerStage ?? 1), cfg.timeoutMs, cfg.suiteConfig.waitForSuite ? cfg.suite : null, stage > 1);
    }

    finalResult = evaluateResult(cfg.suite, latestData);
    if (cfg.reportOut) {
      const targetOut = path.resolve(mobileDir, cfg.reportOut);
      mkdirSync(path.dirname(targetOut), { recursive: true });
      writeFileSync(targetOut, `${JSON.stringify(finalResult, null, 2)}\n`, 'utf8');
      console.log(`[runner] wrote report to ${targetOut}`);
    }
    console.log(JSON.stringify(finalResult, null, 2));
    if (!finalResult.allOk) {
      process.exitCode = 1;
    }
  } finally {
    if (cfg.suiteConfig.needsAccessibility && priorServices !== null) {
      try {
        if (!priorServices || priorServices === 'null') {
          runAdb(adb, serial, ['shell', 'settings', 'delete', 'secure', 'enabled_accessibility_services']);
        } else {
          runAdb(adb, serial, ['shell', 'settings', 'put', 'secure', 'enabled_accessibility_services', priorServices]);
        }
        if (priorEnabled && priorEnabled !== 'null') {
          runAdb(adb, serial, ['shell', 'settings', 'put', 'secure', 'accessibility_enabled', priorEnabled]);
        }
      } catch (restoreErr) {
        console.error('[runner] warning: failed restoring accessibility settings:', restoreErr);
      }
    }
    try {
      runAdb(adb, serial, ['reverse', '--remove', `tcp:${cfg.port}`]);
    } catch {}
    try {
      runAdb(adb, serial, ['shell', 'am', 'force-stop', ISOLATED_APP_ID]);
    } catch {}
    if (!cfg.keepInstalled) {
      try {
        runAdb(adb, serial, ['uninstall', ISOLATED_APP_ID], { timeout: 30000 });
      } catch {}
    }
    if (installedFixture) runAdb(adb, serial, ['uninstall', r18Fixture]);
    if (stubChild && !stubChild.killed) {
      stubChild.kill();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[runner] FAILED:', err?.stack || err);
    process.exit(1);
  });
}
