#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';

import { renderTerminalQr } from './qr.mjs';
import {
  buildPairingUri,
  createMcpNodeServer,
  detectLanAddresses,
} from './server.mjs';

function parseArgs(argv) {
  const opts = {
    workspace: process.cwd(),
    host: '0.0.0.0',
    port: 3098,
    name: os.hostname() || 'My-PC',
    token: undefined,
    readOnly: false,
    qr: true,
    usbPreferred: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--workspace' && argv[i + 1]) {
      opts.workspace = path.resolve(argv[++i]);
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === '--port' && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (!Number.isInteger(p) || p < 0 || p > 65535) {
        throw new Error(`Invalid port: ${argv[i]}`);
      }
      opts.port = p;
    } else if (arg === '--name' && argv[i + 1]) {
      opts.name = argv[++i];
    } else if (arg === '--token' && argv[i + 1]) {
      opts.token = argv[++i];
    } else if (arg === '--read-only') {
      opts.readOnly = true;
    } else if (arg === '--no-qr') {
      opts.qr = false;
    } else if (arg === '--usb') {
      opts.usbPreferred = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node src/cli.mjs [options]',
          '  --workspace <dir>   Workspace root directory (default: cwd)',
          '  --host <ip>         Bind host (default: 0.0.0.0)',
          '  --port <num>        Bind port (default: 3098)',
          '  --name <label>      Node display name (default: hostname)',
          '  --token <secret>    Bearer token (default: random 24B base64url)',
          '  --read-only         Disable pc_write_file and pc_run_command',
          '  --usb               Prefer http://127.0.0.1:<port>/mcp in primary pairing URI',
          '  --no-qr             Do not print QR code to terminal',
        ].join('\n'),
      );
      process.exit(0);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const node = createMcpNodeServer({
  workspaceRoot: opts.workspace,
  host: opts.host,
  port: opts.port,
  name: opts.name,
  ...(opts.token ? { authToken: opts.token } : {}),
  readOnly: opts.readOnly,
});
const info = await node.start();
const lanIps = detectLanAddresses();
const usbUrl = `http://127.0.0.1:${info.port}/mcp`;
const primaryLanIp = lanIps[0];
const primaryUrl =
  opts.usbPreferred || !primaryLanIp
    ? usbUrl
    : `http://${primaryLanIp}:${info.port}/mcp`;
const pairingUri = buildPairingUri({
  name: info.name,
  url: primaryUrl,
  token: info.authToken,
  allowLanHttp: true,
});

console.log('');
console.log('==============================================================');
console.log(` Rurea PC MCP Node 已启动 (${info.mode || (info.readOnly ? 'read-only' : 'read-write')})`);
console.log('==============================================================');
console.log(` 节点名称 : ${info.name}`);
console.log(` 工作目录 : ${path.resolve(opts.workspace)}`);
console.log(` 挂载工具 : ${info.toolCount} 个 (${info.readOnly ? '只读模式' : '读写+命令模式'})`);
if (primaryLanIp) {
  for (const ip of lanIps) {
    console.log(` 局域网地址: http://${ip}:${info.port}/mcp`);
  }
}
console.log(` USB 地址 : ${usbUrl} (配合 adb reverse tcp:${info.port} tcp:${info.port})`);
console.log(` Bearer Token : ${info.authToken}`);
console.log('');
console.log(' 一键导入链接 (手机 Rurea → 电脑节点 → 粘贴或扫码):');
console.log(` ${pairingUri}`);
if (opts.qr) {
  const rendered = renderTerminalQr(pairingUri);
  if (rendered) {
    console.log('');
    console.log(rendered);
  }
}
console.log(' 按 Ctrl+C 停止服务');
console.log('==============================================================');

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  await node.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
