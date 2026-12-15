import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { componentHarness } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

async function renderSandboxScreen(initialStatus, initialLogs = []) {
  const calls = [];
  const dialogs = [];
  let status = {
    installed: false,
    abi: 'x86_64',
    sizeBytes: 0,
    usedBytes: 0,
    networkAllowed: false,
    timeoutProfile: 'standard',
    ...initialStatus,
  };
  let logs = initialLogs;

  const native = {
    Platform: { OS: 'android' },
    DeviceEventEmitter: { addListener: () => ({ remove: () => {} }) },
    NativeModules: {
      RureaSandbox: {
        sandboxStatus: async () => JSON.stringify(status),
        sandboxLogs: async () => JSON.stringify(logs),
        sandboxConfigurePack: async (raw) => {
          calls.push(['configure', raw]);
          status = { ...status, manifestSource: raw };
          return JSON.stringify(status);
        },
        sandboxDownloadPack: async (raw) => {
          calls.push(['download', raw ?? null]);
          status = { ...status, installed: true, version: '3.21.0', sizeBytes: 4096, usedBytes: 4096 };
          return JSON.stringify(status);
        },
        sandboxImportPack: async (raw) => {
          calls.push(['import', raw ?? null]);
          status = { ...status, installed: true, version: '3.21.0', sizeBytes: 4096, usedBytes: 4096 };
          return JSON.stringify(status);
        },
        sandboxCancelDownload: async () => {
          calls.push(['cancel']);
          return true;
        },
        sandboxUninstallPack: async () => {
          calls.push(['uninstall']);
          status = { ...status, installed: false, version: null, sizeBytes: 0, usedBytes: 0 };
          logs = [];
          return JSON.stringify(status);
        },
        sandboxSetNetworkAllowed: async (enabled) => {
          calls.push(['network', enabled]);
          status = { ...status, networkAllowed: enabled };
          return JSON.stringify(status);
        },
        sandboxSetTimeoutProfile: async (profile) => {
          calls.push(['timeout', profile]);
          status = { ...status, timeoutProfile: profile };
          return JSON.stringify(status);
        },
        sandboxSelfTest: async () => {
          calls.push(['selfTest']);
          return JSON.stringify({
            ok: status.installed,
            code: status.installed ? 'SANDBOX_OK' : 'SANDBOX_NOT_INSTALLED',
            abi: status.abi,
            durationMs: 18,
          });
        },
      },
    },
    View: 'View',
    Text: 'Text',
    Pressable: 'Button',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Switch: 'Switch',
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
  };

  const screen = componentHarness('screens/AgentSandboxScreen.tsx', 'AgentSandboxScreen', { active: true }, {
    'react-native': native,
    '../components/MotionPressable': { MotionPressable: 'Button' },
    '../nav/NavHost': { useNav: () => ({ pop: () => calls.push(['pop']) }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '../components/RureaDialog': { useDialog: () => (...args) => dialogs.push(args) },
  });

  const stop = screen.effects[0]();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  screen.render();
  if (typeof stop === 'function') stop();
  return { screen, calls, dialogs };
}

test('AgentSandboxScreen renders uninstalled state and runs self-test without crashing', async () => {
  const { screen, calls } = await renderSandboxScreen({ installed: false, executionAvailable: false, abi: 'x86_64', usedBytes: 0 });
  const text = screen.text();
  assert.match(text, /尚未安装扩展包/);
  assert.match(text, /按需下载或导入 Linux 扩展包/);
  assert.doesNotMatch(text, /原生自检或扩展包检查未通过/);
  assert.match(text, /x86_64/);
  assert.match(text, /0 B/);
  screen.button('展开高级').props.onPress();
  screen.render();
  screen.button('一键自检').props.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ['selfTest']);
});

test('terminal entry explains missing packs and a paused sandbox', async () => {
  for (const [status, message] of [
    [{ installed: false }, /请先在下方下载或导入扩展包/],
    [{ installed: true, paused: true }, /恢复运行后即可打开终端/],
  ]) {
    const { screen } = await renderSandboxScreen({ abi: 'x86_64', usedBytes: 0, ...status });
    screen.button('打开沙箱终端').props.onPress();
    screen.render();
    assert.match(screen.text(), message);
  }
});

test('AgentSandboxScreen renders installed state, logs, and requires destructive RureaDialog confirmation to uninstall', async () => {
  const { screen, calls, dialogs } = await renderSandboxScreen(
    { installed: true, abi: 'arm64-v8a', version: '3.21.0', sizeBytes: 12582912, usedBytes: 12582912 },
    [{ id: '1', command: '沙箱任务', exitCode: 0, durationMs: 42, outputCount: 1 }],
  );
  screen.button('展开高级').props.onPress();
  screen.render();
  const text = screen.text();
  assert.match(text, /沙箱已就绪/);
  assert.match(text, /12\.00 MB/);
  assert.match(text, /沙箱任务/);
  assert.match(text, /产出\s*1\s*个文件/);

  screen.button('一键彻底卸载').props.onPress();
  assert.equal(dialogs.length, 1);
  const buttons = dialogs[0][2];
  assert.equal(buttons[0].style, 'cancel');
  assert.equal(buttons[1].style, 'destructive');
  assert.equal(calls.filter((c) => c[0] === 'uninstall').length, 0);

  buttons[1].onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ['uninstall']);
});

test('R25.6 registers native package, shared AndroidLinuxSandbox, model tools, pause & output library linkage', () => {
  const app = read('android/app/src/main/java/com/dshpocket/MainApplication.kt');
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const host = read('android/app/src/main/java/com/dshpocket/agent/AndroidLinuxSandbox.kt');
  const module = read('android/app/src/main/java/com/dshpocket/agent/LinuxSandboxModule.kt');
  const core = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/LinuxSandbox.kt');
  const safety = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ActionSafetyPolicy.kt');
  const schedules = read('android/app/src/main/java/com/dshpocket/agent/AgentScheduledTasks.kt');

  assert.match(app, /LinuxSandboxPackage\(\)/);
  assert.match(runtime, /AndroidLinuxSandbox\.get\(app\)/);
  assert.match(runtime, /SandboxStatusTool/);
  assert.match(runtime, /SandboxExecTool/);
  assert.match(runtime, /"sandbox_exec"/);
  assert.match(runtime, /outputs\.record\(relPath/);
  assert.match(host, /agent-workspace/);
  assert.match(host, /ProcessBuilder\(argv\)/);
  assert.match(host, /environment\(\)\.clear\(\)/);
  assert.doesNotMatch(host, /\/system\/bin\/sh/);
  assert.match(host, /put\("executionAvailable", available\)/);
  assert.match(module, /class LinuxSandboxPackage/);
  assert.match(module, /ACTION_OPEN_DOCUMENT/);
  assert.match(runtime, /setSchedulesPaused[\s\S]*?stopInternalLocked\("rurea-paused"\)/);
  assert.match(schedules, /@Synchronized fun finish/);

  for (const token of [
    'SANDBOX_NOT_INSTALLED',
    'SOUL_PATH_DENIED',
    'SANDBOX_POLICY_DENIED',
    'SANDBOX_NETWORK_DENIED',
    'UNATTENDED_NETWORK_DENIED',
    'SANDBOX_TIMEOUT',
    'RUREA_PAUSED',
    'PACK_SHA256_MISMATCH',
    'Zip-Slip',
  ]) {
    assert.ok(core.includes(token), `core missing ${token}`);
  }
  assert.match(safety, /sandbox_exec/);
  assert.match(safety, /SANDBOX_EXEC_APPROVAL/);
});

test('R25.6 keeps base APK free of bundled rootfs or interpreter payloads', () => {
  const assetsDir = path.join(root, 'android/app/src/main/assets');
  const assetFiles = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir, { recursive: true }) : [];
  assert.ok(
    assetFiles.every((entry) => !/(?:rootfs|alpine|minirootfs|proot|busybox|python.*[.]zip|[.]tar[.]gz|[.]img)$/i.test(String(entry))),
    `unexpected bundled payload in assets: ${assetFiles.join(', ')}`,
  );
});

test('R25.6 frontend follows themed UI rules, approval preview and uses the Rurea shell', () => {
  const screen = read('src/screens/AgentSandboxScreen.tsx');
  assert.match(screen, /useTheme/);
  assert.match(screen, /useDialog/);
  assert.match(screen, /ThemedTextInput/);
  assert.match(screen, /沙箱仅支持离线运行/);
  assert.doesNotMatch(screen, /sandboxClient[.]setNetworkAllowed/);
  assert.doesNotMatch(screen, /Alert\.alert/);

  const ui = read('src/core/agentUi.ts');
  assert.match(ui, /sandbox_status/);
  assert.match(ui, /sandbox_exec/);
  assert.match(ui, /args\.command/);

  const standalone = read('src/rurea/RureaApp.tsx');
  assert.doesNotMatch(standalone, /DshClient/);
  assert.match(standalone, /case 'AgentSandbox'/);
});
