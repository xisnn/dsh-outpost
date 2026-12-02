import fs from 'node:fs';
import path from 'node:path';

export const MAX_READ_BYTES = 256 * 1024;
export const MAX_WRITE_BYTES = 256 * 1024;
export const MAX_LIST_ENTRIES = 200;
export const MAX_SEARCH_HITS = 50;
export const MAX_SEARCH_FILE_BYTES = 512 * 1024;
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.gradle', 'build', 'dist']);

function isInsideRoot(candidate, root) {
  if (process.platform === 'win32') {
    const c = candidate.toLowerCase();
    const r = root.toLowerCase();
    return c === r || c.startsWith(r + path.sep);
  }
  return candidate === root || candidate.startsWith(root + path.sep);
}

function splitSegments(relPath) {
  return String(relPath)
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeRelativeInput(rawPath, { allowDot = false } = {}) {
  if (typeof rawPath !== 'string') {
    throw new Error('path must be a string');
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    if (allowDot) return '.';
    throw new Error('path cannot be empty');
  }
  if (trimmed.includes('\u0000')) {
    throw new Error('path contains null byte');
  }
  if (path.isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('\\\\')) {
    throw new Error('absolute path is not allowed; use a workspace-relative path');
  }
  return trimmed;
}

export class WorkspaceGuard {
  constructor(rootDir) {
    if (!rootDir || typeof rootDir !== 'string') {
      throw new Error('workspaceRoot is required');
    }
    const resolved = path.resolve(rootDir);
    if (!fs.existsSync(resolved)) {
      throw new Error(`workspace directory does not exist: ${resolved}`);
    }
    const realRoot = fs.realpathSync(resolved);
    const stat = fs.statSync(realRoot);
    if (!stat.isDirectory()) {
      throw new Error(`workspace path is not a directory: ${realRoot}`);
    }
    this.root = realRoot;
  }

  resolveExisting(relPath = '.') {
    const normalized = normalizeRelativeInput(relPath, { allowDot: true });
    const lexical = path.resolve(this.root, normalized);
    if (!isInsideRoot(lexical, this.root)) {
      throw new Error(`path escapes workspace: ${relPath}`);
    }
    if (!fs.existsSync(lexical)) {
      throw new Error(`path does not exist: ${normalized}`);
    }
    const realTarget = fs.realpathSync(lexical);
    if (!isInsideRoot(realTarget, this.root)) {
      throw new Error(`symlink target escapes workspace: ${relPath}`);
    }
    return realTarget;
  }

  resolveWritable(relPath) {
    const normalized = normalizeRelativeInput(relPath, { allowDot: false });
    const segments = splitSegments(normalized);
    if (segments.length === 0 || (segments.length === 1 && segments[0] === '.')) {
      throw new Error('cannot overwrite workspace root directory');
    }
    if (segments.some((s) => s.replace(/[. ]+$/, '').toLowerCase() === 'soul.md')) throw new Error('SOUL_PATH_DENIED');
    if (segments.some((s) => s.toLowerCase() === '.git')) {
      throw new Error('writing inside .git is forbidden');
    }
    const lexical = path.resolve(this.root, normalized);
    if (!isInsideRoot(lexical, this.root) || lexical === this.root) {
      throw new Error(`path escapes workspace: ${relPath}`);
    }

    // Walk up to the nearest existing ancestor so creating nested dirs cannot follow an out-of-root symlink.
    let probe = path.dirname(lexical);
    while (probe && probe !== this.root && !fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (!fs.existsSync(probe)) {
      throw new Error('parent directory lookup failed');
    }
    const realAncestor = fs.realpathSync(probe);
    if (!isInsideRoot(realAncestor, this.root)) {
      throw new Error(`symlink ancestor escapes workspace: ${relPath}`);
    }

    if (fs.existsSync(lexical)) {
      const lstat = fs.lstatSync(lexical);
      if (lstat.isSymbolicLink()) {
        throw new Error(`refusing to overwrite symbolic link: ${relPath}`);
      }
      if (lstat.isDirectory()) {
        throw new Error(`target is a directory: ${relPath}`);
      }
      const realExisting = fs.realpathSync(lexical);
      if (!isInsideRoot(realExisting, this.root)) {
        throw new Error(`existing target escapes workspace: ${relPath}`);
      }
    }
    return lexical;
  }

  toRelative(absPath) {
    const rel = path.relative(this.root, absPath).replace(/\\/g, '/');
    return rel || '.';
  }
}
