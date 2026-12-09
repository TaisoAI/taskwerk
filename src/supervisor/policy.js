import { classifyCommand } from './bash-classifier.js';
import { resolveInside } from '../doers/workspace.js';

/**
 * Permission modes (what taskwerk lets a doer do without asking):
 *
 *   read-only  reads and read-only shell commands. Everything else is denied.
 *   ask        reads are allowed; every write, edit and non-read command asks.
 *   auto       (default) reads, in-scope file writes, and test/build commands are
 *              allowed; unknown or network commands ask; git history changes ask.
 *   yolo       everything is allowed except the hard-deny list. Still monitored.
 *
 * Always denied, in every mode: writes to protected paths (.git, .taskwerk, .env*),
 * and "dangerous" commands (sudo, rm -rf /, curl | sh, ...). git push asks even in yolo.
 */
export const MODES = ['read-only', 'ask', 'auto', 'yolo'];

export const DEFAULT_PROTECTED = [
  '.git/**',
  '.taskwerk/**',
  '.env',
  '.env.*',
  '**/.env',
  '**/.env.*',
];

const READ_TOOLS = new Set(['read', 'ls', 'grep', 'find']);
const WRITE_TOOLS = new Set(['write', 'edit']);

export class Policy {
  /**
   * @param {Object} opts
   * @param {string} opts.cwd workspace root
   * @param {string} [opts.mode='auto']
   * @param {string[]} [opts.allowPaths] globs the doer may write; default: whole workspace
   * @param {string[]} [opts.protectedPaths] globs the doer may never write
   */
  constructor({ cwd, mode = 'auto', allowPaths = [], protectedPaths = [] } = {}) {
    if (!MODES.includes(mode)) {
      throw new Error(`Unknown mode "${mode}". Use one of: ${MODES.join(', ')}`);
    }
    this.cwd = cwd;
    this.mode = mode;
    this.allow = allowPaths.length ? allowPaths.map(globToRegExp) : null;
    this.protected = [...DEFAULT_PROTECTED, ...protectedPaths].map(globToRegExp);
    // Grants added during the run ("allow for the rest of this run").
    this.sessionGrants = new Set();
  }

  /** Is a workspace-relative path one the doer may write? */
  canWrite(rel) {
    if (this.protected.some(re => re.test(rel))) {
      return { ok: false, reason: `${rel} is protected` };
    }
    if (this.allow && !this.allow.some(re => re.test(rel))) {
      return { ok: false, reason: `${rel} is outside the allowed write scope` };
    }
    return { ok: true };
  }

  grantKey(event) {
    if (event.tool === 'bash') {
      const c = classifyCommand(event.args?.command || '');
      return `bash:${c.segments[0]?.cmd || ''}:${c.kind}`;
    }
    return `${event.tool}:${event.args?.path || ''}`;
  }

  grant(event) {
    this.sessionGrants.add(this.grantKey(event));
  }

  /**
   * @returns {{decision: 'allow'|'deny'|'ask', reason: string, kind: string, paths?: string[]}}
   */
  evaluate(event) {
    const { tool, args = {} } = event;

    if (READ_TOOLS.has(tool)) {
      try {
        resolveInside(this.cwd, args.path || '.');
      } catch (e) {
        return { decision: 'deny', reason: e.message, kind: 'read' };
      }
      return { decision: 'allow', reason: 'read', kind: 'read' };
    }

    if (WRITE_TOOLS.has(tool)) {
      let rel;
      try {
        rel = resolveInside(this.cwd, args.path).rel;
      } catch (e) {
        return { decision: 'deny', reason: e.message, kind: 'write' };
      }
      const scope = this.canWrite(rel);
      if (!scope.ok) {
        return { decision: 'deny', reason: scope.reason, kind: 'write', paths: [rel] };
      }
      return this.byMode('write', `${tool} ${rel}`, event, [rel]);
    }

    if (tool === 'bash') {
      const c = classifyCommand(args.command || '');
      if (c.kind === 'dangerous') {
        return { decision: 'deny', reason: `dangerous command: ${c.reason}`, kind: c.kind };
      }
      const paths = [];
      for (const target of c.writes) {
        let rel;
        try {
          rel = resolveInside(this.cwd, target).rel;
        } catch {
          return {
            decision: 'deny',
            reason: `writes outside the workspace: ${target}`,
            kind: c.kind,
          };
        }
        const scope = this.canWrite(rel);
        if (!scope.ok) {
          return { decision: 'deny', reason: scope.reason, kind: c.kind, paths: [rel] };
        }
        paths.push(rel);
      }
      return this.byMode(c.kind, c.reason, event, paths);
    }

    return { decision: 'deny', reason: `unknown tool "${tool}"`, kind: 'unknown' };
  }

  byMode(kind, reason, event, paths = []) {
    const out = d => ({ decision: d, reason, kind, paths });
    if (kind === 'read') {
      return out('allow');
    }
    if (kind === 'vcs' && /push/.test(reason)) {
      return out(this.mode === 'read-only' ? 'deny' : 'ask');
    }
    if (this.mode === 'read-only') {
      return out('deny');
    }
    if (this.sessionGrants.has(this.grantKey(event))) {
      return { ...out('allow'), reason: `${reason} (granted for this run)` };
    }
    if (this.mode === 'yolo') {
      return out('allow');
    }
    if (this.mode === 'ask') {
      return out('ask');
    }
    // auto
    if (kind === 'write' || kind === 'exec') {
      return out('allow');
    }
    return out('ask');
  }
}

/** Minimal glob: ** matches across directories, * within a segment, ? one char. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$+.()|{}[]'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  // A bare directory glob like "src" or "src/" covers everything beneath it.
  if (!/[*?]/.test(glob)) {
    re = `${re.replace(/\/$/, '')}(?:/.*)?`;
  }
  return new RegExp(`^${re}$`);
}
