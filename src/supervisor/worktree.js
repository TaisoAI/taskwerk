import { execFileSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
  lstatSync,
  writeFileSync,
  rmSync,
} from 'fs';
import { dirname, join } from 'path';

/**
 * A throwaway git worktree for one doer run.
 *
 * The doer works in a detached worktree under .git/taskwerk-worktrees/<task>, so the
 * user's checkout is untouched until a human (or verified auto-accept) applies the
 * result. Nothing is committed: the main tree's uncommitted changes are copied in and
 * staged in the worktree's own index as a baseline, and the doer's work is the diff
 * between that baseline and the worktree.
 */

// Dependency directories that are gitignored but needed to run tests. They are
// symlinked from the main checkout instead of copied, and kept out of the patch.
const LINKED_DIRS = ['node_modules', '.venv', 'venv'];

function git(cwd, args, { input, allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd,
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (allowFail) {
      return null;
    }
    const msg = (error.stderr || error.message || '').toString().trim();
    throw new Error(`git ${args[0]} failed: ${msg}`);
  }
}

export function gitRoot(cwd) {
  const out = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  return out ? out.trim() : null;
}

export class Worktree {
  constructor(root, path, linked) {
    this.root = root;
    this.path = path;
    this.linked = linked;
  }

  /**
   * @param {string} root main checkout (git toplevel)
   * @param {string} name usually the task id
   */
  static create(root, name) {
    const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
    const path = join(common, 'taskwerk-worktrees', name.replace(/[^\w.-]/g, '_'));
    if (existsSync(path)) {
      git(root, ['worktree', 'remove', '--force', path], { allowFail: true });
      rmSync(path, { recursive: true, force: true });
      git(root, ['worktree', 'prune']);
    }
    mkdirSync(dirname(path), { recursive: true });
    git(root, ['worktree', 'add', '--detach', '--quiet', path, 'HEAD']);

    // Carry over the user's uncommitted work so the doer starts from what they see.
    const tracked = git(root, ['diff', '--binary', 'HEAD']);
    if (tracked.trim()) {
      git(path, ['apply', '--binary', '--whitespace=nowarn'], { input: tracked });
    }
    const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
      .split('\0')
      .filter(f => f && !f.startsWith('.taskwerk/'));
    for (const rel of untracked) {
      const src = join(root, rel);
      if (lstatSync(src, { throwIfNoEntry: false })?.isFile()) {
        mkdirSync(dirname(join(path, rel)), { recursive: true });
        copyFileSync(src, join(path, rel));
      }
    }

    const linked = [];
    for (const dir of LINKED_DIRS) {
      if (existsSync(join(root, dir)) && !existsSync(join(path, dir))) {
        symlinkSync(join(root, dir), join(path, dir), 'dir');
        linked.push(dir);
      }
    }

    git(path, ['add', '-A', '--', '.', ...linked.map(excludeSpec)]);
    return new Worktree(root, path, linked);
  }

  pathspec() {
    return ['--', '.', ...this.linked.map(excludeSpec)];
  }

  /** The doer's changes as a binary patch (empty string when nothing changed). */
  diff() {
    const untracked = git(this.path, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      ...this.pathspec(),
    ])
      .split('\0')
      .filter(Boolean);
    if (untracked.length) {
      git(this.path, ['add', '--intent-to-add', '--', ...untracked]);
    }
    return git(this.path, ['diff', '--binary', ...this.pathspec()]);
  }

  /** Files touched by the patch, for display. */
  stat() {
    return git(this.path, ['diff', '--stat', ...this.pathspec()]).trim();
  }

  remove() {
    git(this.root, ['worktree', 'remove', '--force', this.path], { allowFail: true });
    rmSync(this.path, { recursive: true, force: true });
    git(this.root, ['worktree', 'prune'], { allowFail: true });
  }
}

/**
 * Apply a saved patch to the main checkout (no commit). Tries a plain apply first,
 * then a 3-way merge if the tree moved on since the run.
 */
export function applyPatch(root, patch, { check = false } = {}) {
  if (!patch.trim()) {
    return { ok: true, empty: true };
  }
  const base = ['apply', '--binary', '--whitespace=nowarn'];
  if (git(root, [...base, '--check'], { input: patch, allowFail: true }) !== null) {
    if (!check) {
      git(root, base, { input: patch });
    }
    return { ok: true };
  }
  if (check) {
    return { ok: false, reason: 'patch does not apply cleanly to the current tree' };
  }
  const merged = git(root, [...base, '--3way'], { input: patch, allowFail: true });
  if (merged !== null) {
    return { ok: true, threeWay: true };
  }
  return { ok: false, reason: 'patch conflicts with the current tree; apply it by hand' };
}

export function savePatch(file, patch) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, patch);
}

function excludeSpec(dir) {
  return `:(exclude)${dir}`;
}
