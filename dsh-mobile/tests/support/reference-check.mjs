import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Store fingerprints so the reference check can also scan test sources and its own fixture.
// The first two UTF-16 units and length select candidates before hashing.
const fingerprints = [
  [6357109, 7, '291e5cd0fbce7952dd851552ac04b416b6f08600e8586f43575060221ea2dfdf', 'word'],
  [6488168, 12, 'b4c80bff0e52bae7a0f522b0c959b9bb108b533b27fcaa9eb4a58bfbe9befa6e'],
  [6488168, 7, '60965168ce762e949600281ba6d01fee136e5b6e8257b1f216f9025ed324474c'],
  [6488172, 10, '9b0945d898182d5473d4326c25beea69aee5d477ded321467ea5e1bfa40c96f9'],
  [6488172, 9, 'dff095ab225c4d38d7f5eead052854bfb2f96456eeda00cd02001a33b43a481b'],
  [6488175, 7, '3ea125d0bff386e6754b3782b300016fc79a9cf8f8669c0a5c3db64467ddb681'],
  [6750309, 10, 'c690ce53e73c82993a6bcb4cfd67245598a68bb657f67f90d93069abacd7811b', 'start'],
  [6750309, 9, '4110aa64e376975c7c6ee8dd367bf163f381ed9ba92efd976342b4a8002464cb', 'start'],
  [6815841, 7, '79d45281ef951ad0b52a5545029e081a1c168c9df8d754e984a7e12533a6c772'],
  [7143521, 5, '7cdbc9084feb6ac0aa4c3d310416ec3b95de1aa8454cae6ca6f228c233a5582c', 'word'],
  [7143529, 4, '1567e79a15758616ee6c7bccbbd6f2bafcf3de6c49e7dd31fe6cd8a63d944359', 'word'],
  [7143529, 4, '5a9e67380adf22a6d0766b17fd607c4be780a50333aebeb2471538b464148e90'],
  [7274608, 10, 'bd77b794276150b39b69dd501f05f3765ad79109016185371ba16dccd4e570cd'],
  [7274608, 9, '0f0c0c19fba990ef1dccdb76e8427499c6daab1aabe35bba5643d17b19740f85'],
  [7274608, 8, '96a4bc2602655473120fcc571ee3d8cfe5f8801f8038ccc06323d305e323331c', 'word'],
  [7471205, 7, 'ca20094d91b0a365e806ab176842d98dc65982534224af8d8cab976a5859feb7'],
  [1377671155, 2, '9a0c0e82ec946f09cc75be65be963b6acd7f1a9002ee11a759fea7b6ee1b8ed3'],
];

export function containsExternalReference(source) {
  const lower = source.toLowerCase();
  for (const [start, width, expected, boundary] of fingerprints) {
    const prefix = String.fromCharCode(start >>> 16, start & 65535);
    for (let i = lower.indexOf(prefix); i >= 0; i = lower.indexOf(prefix, i + 1)) {
      if (boundary && i > 0 && /\w/.test(lower[i - 1])) continue;
      if (boundary === 'word' && i + width < lower.length && /\w/.test(lower[i + width])) continue;
      const candidate = lower.slice(i, i + width);
      if (createHash('sha256').update(candidate).digest('hex') === expected) return true;
    }
  }
  return false;
}

// Run from any directory to audit tracked sources, untracked release inputs and this release's text receipts.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, maxBuffer: 32 * 1024 * 1024 })
    .toString('utf8').split('\0').filter(Boolean);
  const suffixes = new Set('.md .txt .html .htm .kt .kts .java .c .h .cpp .tsx .ts .js .jsx .mjs .cjs .py .xml .gradle .json .ps1 .sh .yml .yaml .patch .css .conf .properties .swift .m .mm .cs .toml .bat .log .aidl .pro .env .pbxproj .xcscheme .plist .storyboard .xcprivacy .svg'.split(' '));
  suffixes.add('');
  let checked = 0;
  let integrityFields = 0;
  const matches = [];
  for (const path of paths) {
    if (path.startsWith('_test-artifacts/') && !path.startsWith('_test-artifacts/r277-final-redteam-audit/')) continue;
    if (!existsSync(resolve(root, path))) continue;
    if (!suffixes.has(extname(path).toLowerCase())) {
      if (containsExternalReference(path)) matches.push(path);
      continue;
    }
    checked++;
    let source = readFileSync(resolve(root, path), 'utf8');
    if (basename(path) === 'package-lock.json') {
      // Integrity values are encoded digests. Keep names, paths, registry URLs and all other fields in scope.
      source = source.replace(/("integrity"\s*:\s*")sha(?:1|256|384|512)-[A-Za-z0-9+/]+=*(")/g, (_, start, end) => {
        integrityFields++;
        return start + end;
      });
    }
    if (containsExternalReference(path) || containsExternalReference(source)) matches.push(path);
  }
  console.log(JSON.stringify({ checkedTextFiles: checked, integrityFields, matches }, null, 2));
  if (matches.length) process.exitCode = 1;
}
