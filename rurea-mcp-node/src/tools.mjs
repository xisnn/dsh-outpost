import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  MAX_LIST_ENTRIES,
  MAX_READ_BYTES,
  MAX_SEARCH_FILE_BYTES,
  MAX_SEARCH_HITS,
  MAX_WRITE_BYTES,
  SKIP_DIRS,
  WorkspaceGuard,
} from './workspace.mjs';

const MAX_COMMAND_OUTPUT_CHARS = 16_000;
const COMMAND_TIMEOUT_MS = 30_000;

function redact(text, secret) {
  const s = String(text ?? '');
  if (!secret || !secret.trim()) return s;
  return s.split(secret.trim()).join('[redacted]');
}

function redactPreview(text, secret) {
  return redact(text, secret)
    .replace(/(\bauthorization\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|(?:client[_-]?)?secret|pass(?:word|wd)|authorization)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]');
}

function clipOutput(text, max = MAX_COMMAND_OUTPUT_CHARS) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]`;
}

function isLikelyBinary(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

const TOOL_DEFS = [
  {
    name: 'pc_system_info',
    description: 'Inspect basic host info (OS, architecture, Node version, and confined workspace root).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pc_list_files',
    description: 'List files and directories inside the confined PC workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative subdirectory path inside workspace (default ".").',
        },
        recursive: {
          type: 'boolean',
          description: 'Walk up to 3 directory levels deep (skips .git, node_modules, build).',
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pc_read_file',
    description: 'Read a UTF-8 text file (optionally bounded by 1-based line range) inside the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the workspace.' },
        startLine: { type: 'integer', description: 'Optional 1-based start line (inclusive).' },
        endLine: { type: 'integer', description: 'Optional 1-based end line (inclusive).' },
      },
      required: ['path'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pc_search_text',
    description: 'Search workspace UTF-8 files for a case-insensitive substring match.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring to search for.' },
        path: { type: 'string', description: 'Optional relative root subdirectory (default ".").' },
        maxHits: { type: 'integer', description: 'Maximum matching lines to return (default 30, max 50).' },
      },
      required: ['query'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pc_git_status',
    description: 'Inspect git working tree status (and optional recent commits) for the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        includeLog: { type: 'boolean', description: 'Include latest 5 git log --oneline commits.' },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pc_write_file',
    description: 'Atomically write UTF-8 text to a file inside the confined PC workspace (requires approval).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the workspace (cannot target .git).' },
        content: { type: 'string', description: 'Complete UTF-8 file content to write.' },
      },
      required: ['path', 'content'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pc_run_command',
    description: 'Execute a shell command inside the confined PC workspace with a 30s timeout (destructive; requires approval).',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command line to run.' },
        cwd: { type: 'string', description: 'Optional workspace-relative working directory (default ".").' },
      },
      required: ['command'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
];

export function createWorkspaceTools({ workspaceRoot, readOnly = false, redactSecret = null }) {
  const guard = new WorkspaceGuard(workspaceRoot);
  const mutatingNames = new Set(['pc_write_file', 'pc_run_command']);

  function listTools() {
    if (!readOnly) return TOOL_DEFS.map((t) => ({ ...t }));
    return TOOL_DEFS.filter((t) => !mutatingNames.has(t.name)).map((t) => ({ ...t }));
  }

  function formatErr(msg) {
    return { isError: true, text: redact(msg, redactSecret) };
  }

  // Internal read-only request used by the approval UI. Legacy nodes reject the
  // distinct method before they can execute a write.
  function writeBase(target, previewContent) {
    if (previewContent !== undefined && Buffer.byteLength(previewContent) > MAX_WRITE_BYTES) throw new Error('content exceeds write limit');
    const binary = previewContent?.includes('\0');
    if (binary && !fs.existsSync(target)) return { version: 'missing', exists: false, note: '非文本文件，无法显示行级预览' };
    if (!fs.existsSync(target)) return { version: 'missing', exists: false, before: '' };
    const fd = fs.openSync(target, 'r');
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error('not a regular file');
      const hash = crypto.createHash('sha256');
      const buffer = Buffer.alloc(65536);
      let count;
      const chunks = [];
      let size = 0;
      while ((count = fs.readSync(fd, buffer)) > 0) {
        size += count;
        const data = buffer.subarray(0, count);
        hash.update(data);
        if (previewContent !== undefined && size <= MAX_WRITE_BYTES) chunks.push(Buffer.from(data));
      }
      const snapshot = { version: hash.digest('hex'), exists: true };
      if (previewContent === undefined) return snapshot;
      if (size > MAX_WRITE_BYTES) return { ...snapshot, note: '原文件较大，已省略行级预览' };
      const bytes = Buffer.concat(chunks);
      try {
        if (!binary && !bytes.includes(0)) {
          const before = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
          if (size <= 4096 && redactPreview(before, redactSecret) === before) return { ...snapshot, before };
          const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
          const a = lines(before), b = lines(previewContent);
          let start = 0, end = 0;
          while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
          while (end < Math.min(a.length, b.length) - start && a[a.length-1-end] === b[b.length-1-end]) end++;
          const old = a.slice(start, a.length - end), next = b.slice(start, b.length - end);
          const bounded = old.length <= 1000 && next.length <= 1000 && old.length * next.length <= 160000;
          const lcs = bounded ? Array.from({length: old.length + 1}, () => new Uint16Array(next.length + 1)) : null;
          if (lcs) for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--) {
            lcs[i][j] = old[i] === next[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
          }
          const rows = [];
          let added = 0, removed = 0, clipped = false;
          function row(kind, line) {
            if (kind === 'add') added++;
            if (kind === 'del') removed++;
            if (rows.length === 12) { clipped = true; return; }
            const display = line.replace(/\n$/, '').replaceAll('\r', '␍') + (line.endsWith('\n') ? '' : ' ↵缺失');
            const text = redactPreview(display, redactSecret);
            if (display.length > 240) clipped = true;
            rows.push({kind, text: text.slice(0, 240)});
          }
          a.slice(Math.max(0, start - 2), start).forEach(line => row('ctx', line));
          let i = 0, j = 0;
          while (i < old.length || j < next.length) {
            if (i < old.length && j < next.length && old[i] === next[j]) { row('ctx', old[i++]); j++; }
            else if (i < old.length && (j === next.length || !lcs || lcs[i + 1][j] >= lcs[i][j + 1])) row('del', old[i++]);
            else row('add', next[j++]);
          }
          a.slice(a.length - end, a.length - end + 2).forEach(line => row('ctx', line));
          return { ...snapshot, removed, added, lines: rows, note: clipped ? '预览已截断' : '' };
        }
      } catch { /* Invalid UTF-8 is shown as a binary replacement. */ }
      return { ...snapshot, note: '非文本文件，无法显示行级预览' };
    } finally { fs.closeSync(fd); }
  }

  function callTool(name, rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    try {
      if (readOnly && mutatingNames.has(name)) {
        return formatErr(`tool ${name} is disabled because rurea-mcp-node is running in --read-only mode`);
      }

      switch (name) {
        case 'pc_system_info': {
          return {
            isError: false,
            text: JSON.stringify(
              {
                hostname: os.hostname(),
                platform: process.platform,
                arch: process.arch,
                nodeVersion: process.version,
                workspaceName: path.basename(guard.root),
                workspaceRoot: guard.root,
                mode: readOnly ? 'read-only' : 'read-write',
              },
              null,
              2,
            ),
          };
        }

        case 'pc_list_files': {
          const startDir = guard.resolveExisting(typeof args.path === 'string' ? args.path : '.');
          const stat = fs.statSync(startDir);
          if (!stat.isDirectory()) {
            return formatErr(`not a directory: ${args.path ?? '.'}`);
          }
          const recursive = Boolean(args.recursive);
          const entries = [];
          let truncated = false;

          const walk = (dir, depth) => {
            const dirents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
              a.name.localeCompare(b.name),
            );
            for (const entry of dirents) {
              if (entries.length >= MAX_LIST_ENTRIES) {
                truncated = true;
                return;
              }
              if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
              const abs = path.join(dir, entry.name);
              const rel = guard.toRelative(abs);
              entries.push(entry.isDirectory() ? `${rel}/` : rel);
              if (recursive && depth < 3 && entry.isDirectory() && !entry.isSymbolicLink()) {
                walk(abs, depth + 1);
              }
            }
          };
          walk(startDir, 1);
          const body =
            entries.length === 0
              ? '(empty directory)'
              : entries.join('\n') + (truncated ? `\n…[truncated at ${MAX_LIST_ENTRIES} entries]` : '');
          return { isError: false, text: redact(body, redactSecret) };
        }

        case 'pc_read_file': {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            return formatErr('argument "path" must be a non-empty string');
          }
          const target = guard.resolveExisting(args.path);
          const stat = fs.statSync(target);
          if (!stat.isFile()) {
            return formatErr(`not a regular file: ${args.path}`);
          }
          if (stat.size > MAX_READ_BYTES) {
            return formatErr(`file exceeds ${MAX_READ_BYTES} bytes limit (${stat.size} bytes)`);
          }
          const buf = fs.readFileSync(target);
          if (isLikelyBinary(buf)) {
            return formatErr(`file appears to be binary: ${args.path}`);
          }
          const fullText = buf.toString('utf8');
          const hasStart = Number.isInteger(args.startLine) && args.startLine > 0;
          const hasEnd = Number.isInteger(args.endLine) && args.endLine > 0;
          if (!hasStart && !hasEnd) {
            return { isError: false, text: redact(fullText, redactSecret) };
          }
          const lines = fullText.split(/\r?\n/);
          const start = hasStart ? Math.max(1, args.startLine) : 1;
          const end = hasEnd ? Math.min(lines.length, Math.max(start, args.endLine)) : lines.length;
          const sliced = lines
            .slice(start - 1, end)
            .map((line, idx) => `${start + idx}: ${line}`)
            .join('\n');
          return { isError: false, text: redact(sliced || '(empty line range)', redactSecret) };
        }

        case 'pc_search_text': {
          if (typeof args.query !== 'string' || !args.query.trim()) {
            return formatErr('argument "query" must be a non-empty string');
          }
          const needle = args.query.trim().toLowerCase();
          const searchRoot = guard.resolveExisting(typeof args.path === 'string' ? args.path : '.');
          const limit = Number.isInteger(args.maxHits)
            ? Math.max(1, Math.min(MAX_SEARCH_HITS, args.maxHits))
            : 30;
          const hits = [];

          const scanFile = (filePath) => {
            const stat = fs.statSync(filePath);
            if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) return;
            const buf = fs.readFileSync(filePath);
            if (isLikelyBinary(buf)) return;
            const lines = buf.toString('utf8').split(/\r?\n/);
            const rel = guard.toRelative(filePath);
            for (let i = 0; i < lines.length; i += 1) {
              if (lines[i].toLowerCase().includes(needle)) {
                hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 220)}`);
                if (hits.length >= limit) return;
              }
            }
          };

          const rootStat = fs.statSync(searchRoot);
          if (rootStat.isFile()) {
            scanFile(searchRoot);
          } else {
            const walk = (dir) => {
              if (hits.length >= limit) return;
              const dirents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
                a.name.localeCompare(b.name),
              );
              for (const entry of dirents) {
                if (hits.length >= limit) return;
                if (entry.isSymbolicLink()) continue;
                const abs = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                  if (SKIP_DIRS.has(entry.name)) continue;
                  walk(abs);
                } else if (entry.isFile()) {
                  scanFile(abs);
                }
              }
            };
            walk(searchRoot);
          }

          return {
            isError: false,
            text: redact(hits.length > 0 ? hits.join('\n') : '(no matches found)', redactSecret),
          };
        }

        case 'pc_git_status': {
          const status = execFileSync('git', ['status', '--short', '--branch'], {
            cwd: guard.root,
            timeout: 10_000,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }).trim();
          let combined = status || '(clean)';
          if (args.includeLog) {
            const log = execFileSync('git', ['log', '-n', '5', '--oneline'], {
              cwd: guard.root,
              timeout: 10_000,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            }).trim();
            if (log) combined += `\n\nRecent commits:\n${log}`;
          }
          return { isError: false, text: redact(clipOutput(combined), redactSecret) };
        }

        case 'rurea_file_approval_base': {
          if (readOnly) return formatErr('write disabled');
          if (args.content !== undefined && typeof args.content !== 'string') return formatErr('argument content must be text');
          const target = guard.resolveWritable(args.path);
          return { isError: false, text: JSON.stringify(writeBase(target, args.content ?? '')) };
        }
        case 'pc_write_file': {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            return formatErr('argument "path" must be a non-empty string');
          }
          if (typeof args.content !== 'string') {
            return formatErr('argument "content" must be a string');
          }
          const bytes = Buffer.from(args.content, 'utf8');
          if (bytes.length > MAX_WRITE_BYTES) {
            return formatErr(`content exceeds ${MAX_WRITE_BYTES} bytes limit`);
          }
          const target = guard.resolveWritable(args.path);
          if ('expectedVersion' in args && writeBase(target).version !== args.expectedVersion) {
            return formatErr('STALE_FILE_APPROVAL: file changed; request a new preview');
          }
          const dir = path.dirname(target);
          fs.mkdirSync(dir, { recursive: true });
          const tmp = path.join(
            dir,
            `.rurea-write-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`,
          );
          try {
            fs.writeFileSync(tmp, bytes);
            if (guard.resolveWritable(args.path) !== target || ('expectedVersion' in args && writeBase(target).version !== args.expectedVersion)) {
              return formatErr('STALE_FILE_APPROVAL: file changed; request a new preview');
            }
            fs.renameSync(tmp, target);
          } finally {
            try {
              if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
            } catch {
              /* ignore cleanup errors */
            }
          }
          return {
            isError: false,
            text: `wrote ${bytes.length} bytes to ${guard.toRelative(target)}`,
          };
        }

        case 'pc_run_command': {
          if (typeof args.command !== 'string' || !args.command.trim()) {
            return formatErr('argument "command" must be a non-empty string');
          }
          const cwd = guard.resolveExisting(typeof args.cwd === 'string' ? args.cwd : '.');
          if (!fs.statSync(cwd).isDirectory()) {
            return formatErr(`cwd is not a directory: ${args.cwd ?? '.'}`);
          }
          try {
            const stdout = execSync(args.command, {
              cwd,
              windowsHide: true,
              timeout: COMMAND_TIMEOUT_MS,
              maxBuffer: MAX_WRITE_BYTES,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            const body = clipOutput(redact(stdout.trim() || '(no output)', redactSecret));
            return { isError: false, text: `exitCode=0\n${body}` };
          } catch (err) {
            const code = typeof err.status === 'number' ? err.status : 1;
            const stdout = typeof err.stdout === 'string' ? err.stdout : String(err.stdout || '');
            const stderr = typeof err.stderr === 'string' ? err.stderr : String(err.stderr || err.message || '');
            const combined = [
              `exitCode=${code}`,
              stdout.trim() ? `stdout:\n${stdout.trim()}` : '',
              stderr.trim() ? `stderr:\n${stderr.trim()}` : '',
            ]
              .filter(Boolean)
              .join('\n\n');
            return { isError: true, text: clipOutput(redact(combined, redactSecret)) };
          }
        }

        default:
          return formatErr(`unknown tool: ${name}`);
      }
    } catch (error) {
      return formatErr(error instanceof Error ? error.message : String(error));
    }
  }

  return { listTools, callTool };
}
