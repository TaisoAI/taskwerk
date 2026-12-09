import { readdirSync, statSync } from 'fs';
import { isAbsolute, join, relative, resolve, sep } from 'path';

/** Directories never walked when snapshotting. Changes inside them are not tracked. */
export const SNAPSHOT_IGNORE = new Set([
  '.git',
  'node_modules',
  '.taskwerk',
  'dist',
  'coverage',
  '.venv',
  '__pycache__',
]);

const MAX_FILES = 20000;

/**
 * Resolve a doer-supplied path against the workspace root and refuse escapes.
 * @returns {{abs: string, rel: string}}
 */
export function resolveInside(root, p) {
  if (typeof p !== 'string' || p.length === 0) {
    throw new Error('path is required');
  }
  const abs = resolve(root, p);
  const rel = relative(root, abs);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Path is outside the workspace: ${p}`);
  }
  return { abs, rel: rel.split(sep).join('/') };
}

/**
 * Cheap workspace fingerprint: relative path -> "mtimeMs:size".
 * Used by the supervisor to see what a tool call actually changed on disk,
 * regardless of what the doer claimed it would do.
 */
export function snapshotWorkspace(root) {
  const files = new Map();
  let truncated = false;
  const walk = dir => {
    if (files.size >= MAX_FILES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SNAPSHOT_IGNORE.has(entry.name)) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          const st = statSync(full);
          files.set(relative(root, full).split(sep).join('/'), `${st.mtimeMs}:${st.size}`);
        } catch {
          // File vanished mid-walk; ignore.
        }
        if (files.size >= MAX_FILES) {
          truncated = true;
          return;
        }
      }
    }
  };
  walk(root);
  return { files, truncated };
}

/**
 * @returns {{created: string[], modified: string[], deleted: string[]}}
 */
export function diffSnapshots(before, after) {
  const created = [];
  const modified = [];
  const deleted = [];
  for (const [path, sig] of after.files) {
    if (!before.files.has(path)) {
      created.push(path);
    } else if (before.files.get(path) !== sig) {
      modified.push(path);
    }
  }
  for (const path of before.files.keys()) {
    if (!after.files.has(path)) {
      deleted.push(path);
    }
  }
  return { created, modified, deleted };
}
