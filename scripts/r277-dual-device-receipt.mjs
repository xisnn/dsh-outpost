import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const checks = ['U-8', 'U-9', 'U-10', 'ARM64', 'VOICE', 'GUARDS', 'STORAGE', 'BRAND', 'P99', 'SIDEBAR', 'BATTERY', 'CLEANUP'];
const vendors = ['vivo', '小米'];
const [command, file, apk] = process.argv.slice(2);

async function hashFile(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

async function checkEvidence(item, label) {
  if (item?.status !== 'pass') throw new Error(label + ' 待验或未通过');
  if (typeof item.observed !== 'string' || !item.observed.trim() || !Array.isArray(item.evidence) || !item.evidence.length)
    throw new Error(label + ' 缺少实测记录或证据');
  const dir = await realpath(dirname(resolve(file)));
  for (const entry of item.evidence) {
    if (typeof entry !== 'string' || !entry.trim() || isAbsolute(entry)) throw new Error(label + ' 证据路径无效');
    const target = await realpath(resolve(dir, entry));
    const rel = relative(dir, target);
    if (isAbsolute(rel) || rel.split(sep)[0] === '..') throw new Error(label + ' 证据应在归档目录内');
    const info = await stat(target);
    if (!info.isFile() || info.size === 0) throw new Error(label + ' 证据文件为空或不可读');
  }
}

try {
  if (!file || !apk || !['init', 'check'].includes(command)) throw new Error('node scripts/r277-dual-device-receipt.mjs init|check <receipt.json> <candidate.apk>');
  const sha = await hashFile(apk);
  if (command === 'init') {
    const pending = () => ({ status: 'pending', observed: '', evidence: [] });
    const receipt = { version: 1, candidateSha256: sha, devices: vendors.map(vendor => ({ vendor, model: '', system: '', abi: '', installedApkSha256: '',
      checks: Object.fromEntries(checks.map(id => [id, pending()])) })), providerCache: pending() };
    await writeFile(file, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    console.log('已生成待填回执 ' + file);
  } else {
    const result = JSON.parse(await readFile(file, 'utf8'));
    if (result.version !== 1 || result.candidateSha256 !== sha || result.devices?.length !== 2) throw new Error('候选包或设备记录不符');
    const pending = [];
    for (const vendor of vendors) {
      const d = result.devices.find(row => row.vendor === vendor);
      if (!d?.model?.trim() || !d.system?.trim() || d.abi !== 'arm64-v8a' || d.installedApkSha256 !== sha) pending.push(vendor + ' 身份或安装包未核实');
      for (const id of checks) {
        try { await checkEvidence(d?.checks?.[id], vendor + ' ' + id); } catch (err) { pending.push(err.message); }
      }
    }
    try { await checkEvidence(result.providerCache, '线上缓存'); } catch (err) { pending.push(err.message); }
    if (pending.length) throw new Error(pending.join('\n'));
    console.log('两台设备与线上缓存回执齐全。测量判据见发布清单。');
  }
} catch (err) { console.error(err.message); process.exitCode = 1; }
