/**
 * Heuristic classification of a shell command before it runs.
 *
 * This is advisory, not a sandbox: a determined command can hide what it does.
 * The supervisor backs it with a post-call workspace diff, which catches file
 * changes regardless of how they were made.
 *
 * kinds, from least to most risky:
 *   read      inspection only (ls, cat, grep, git status ...)
 *   write     changes files in the workspace (redirects, sed -i, mv, rm ...)
 *   exec      runs project code (tests, builds, node/python scripts)
 *   unknown   not recognised
 *   network   talks to the network or installs packages
 *   vcs       mutates git history or remotes (commit, push, reset --hard ...)
 *   dangerous never allowed (sudo, rm -rf /, curl | sh ...)
 */

export const KIND_RANK = {
  read: 0,
  write: 1,
  exec: 2,
  unknown: 3,
  network: 4,
  vcs: 5,
  dangerous: 6,
};

const READ_CMDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'wc',
  'pwd',
  'echo',
  'printf',
  'diff',
  'tree',
  'file',
  'stat',
  'which',
  'type',
  'nl',
  'sort',
  'uniq',
  'cut',
  'tr',
  'true',
  'false',
  'test',
  '[',
  'du',
  'df',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'xxd',
  'od',
  'hexdump',
  'jq',
  'yq',
  'column',
  'less',
  'more',
  'date',
  'env',
  'printenv',
  'whoami',
  'uname',
  'id',
  'cd',
  'sleep',
  'md5',
  'md5sum',
  'shasum',
  'sha256sum',
  'cmp',
  'comm',
  'expr',
  'seq',
  'awk',
  'ctags',
  'strings',
]);

const GIT_READ = new Set([
  'status',
  'log',
  'diff',
  'show',
  'ls-files',
  'blame',
  'grep',
  'rev-parse',
  'describe',
  'shortlog',
  'reflog',
  'cat-file',
  'ls-tree',
  'remote',
  'config',
  'branch',
  'tag',
  'stash',
]);
const GIT_WRITE = new Set(['add', 'rm', 'mv', 'restore', 'apply', 'checkout', 'switch', 'stash']);
const GIT_VCS = new Set([
  'commit',
  'push',
  'reset',
  'rebase',
  'merge',
  'cherry-pick',
  'revert',
  'tag',
  'am',
  'filter-branch',
  'gc',
  'prune',
  'update-ref',
  'clean',
  'init',
]);
const GIT_NETWORK = new Set(['clone', 'fetch', 'pull', 'submodule', 'ls-remote']);

const WRITE_CMDS = new Set([
  'mv',
  'cp',
  'rm',
  'rmdir',
  'mkdir',
  'touch',
  'chmod',
  'chown',
  'ln',
  'patch',
  'tee',
  'truncate',
  'install',
  'unzip',
  'tar',
  'gzip',
  'gunzip',
  'dd',
]);

const EXEC_CMDS = new Set([
  'npx',
  'node',
  'deno',
  'bun',
  'python',
  'python3',
  'pytest',
  'make',
  'cargo',
  'go',
  'tsc',
  'jest',
  'vitest',
  'mocha',
  'eslint',
  'prettier',
  'ruby',
  'rspec',
  'mvn',
  'gradle',
  'dotnet',
  'php',
  'composer',
  'bash',
  'sh',
  'zsh',
  'yarn',
  'pnpm',
  'npm',
  'uv',
  'ruff',
  'mypy',
  'black',
  'swift',
  'javac',
  'java',
  'gcc',
  'clang',
  'cmake',
]);

const NETWORK_CMDS = new Set([
  'curl',
  'wget',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'nc',
  'ncat',
  'telnet',
  'ftp',
  'pip',
  'pip3',
  'brew',
  'apt',
  'apt-get',
  'gh',
  'docker',
  'kubectl',
]);

const DANGEROUS_PATTERNS = [
  [/(^|[\s;&|(])sudo\b/, 'sudo'],
  [
    /\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-[a-zA-Z]+\s+)*(\/|~|\$HOME)(\s|$|\/\s|\/\*)/,
    'recursive delete of / or home',
  ],
  [/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, 'piping a download into a shell'],
  [/\bmkfs\b|\bdd\b[^\n]*\bof=\/dev\//, 'writing to a device'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork bomb'],
  [/\bchmod\s+-R\s+777\s+\//, 'chmod 777 on /'],
  [/>\s*\/dev\/(sd|disk|nvme)/, 'writing to a device'],
  [/\bsqlite3\b[^\n]*\.taskwerk/, 'direct access to the taskwerk database'],
];

/**
 * Split a command line into simple-command segments on ; && || | and newlines,
 * respecting single/double quotes. Heredoc bodies are dropped.
 */
export function splitSegments(command) {
  const segments = [];
  let current = '';
  let quote = null;
  const src = stripHeredocBodies(command);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < src.length) {
        current += src[++i];
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length) {
      current += ch + src[++i];
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      segments.push(current);
      current = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '\n' || (ch === '|' && src[i + 1] !== '&')) {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments.map(s => s.trim()).filter(Boolean);
}

function stripHeredocBodies(command) {
  const lines = command.split('\n');
  const out = [];
  let terminator = null;
  for (const line of lines) {
    if (terminator) {
      if (line.trim() === terminator) {
        terminator = null;
      }
      continue;
    }
    out.push(line);
    const m = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (m) {
      terminator = m[2];
    }
  }
  return out.join('\n');
}

/** Very small shell word splitter (quotes removed). */
export function words(segment) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  return out;
}

/** Paths written by output redirection: > file, >> file, &> file (not >&2, not /dev/null). */
function redirectTargets(segment) {
  const targets = [];
  const re = /(?:^|[^<>&0-9])(?:[0-9]|&)?>>?\s*(?!&)("[^"]+"|'[^']+'|[^\s;&|<>]+)/g;
  let m;
  while ((m = re.exec(segment)) !== null) {
    const t = m[1].replace(/^["']|["']$/g, '');
    if (!t.startsWith('/dev/null') && !/^&?\d$/.test(t)) {
      targets.push(t);
    }
  }
  return targets;
}

function classifySegment(segment) {
  const w = words(segment);
  // Skip leading VAR=value assignments.
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) {
    w.shift();
  }
  const cmd = (w[0] || '').replace(/^.*\//, '');
  const args = w.slice(1);
  const writes = redirectTargets(segment);
  const result = (kind, reason, extraWrites = []) => ({
    kind: writes.length && KIND_RANK[kind] < KIND_RANK.write ? 'write' : kind,
    reason:
      writes.length && KIND_RANK[kind] < KIND_RANK.write
        ? `redirects output to ${writes.join(', ')}`
        : reason,
    writes: [...writes, ...extraWrites],
    cmd,
  });

  if (!cmd) {
    return result('read', 'empty');
  }

  if (cmd === 'git') {
    const sub = args.find(a => !a.startsWith('-')) || '';
    if (sub === 'push') {
      return result('vcs', 'git push');
    }
    if (GIT_NETWORK.has(sub)) {
      return result('network', `git ${sub}`);
    }
    if (sub === 'branch' && args.some(a => /^-[dDmM]$/.test(a))) {
      return result('vcs', 'git branch delete/rename');
    }
    if (sub === 'tag' && args.length > 1) {
      return result('vcs', 'git tag');
    }
    if (sub === 'stash' && args.length > 1 && !['list', 'show'].includes(args[1])) {
      return result('write', 'git stash');
    }
    if (sub === 'config' && args.length > 2 && !args.includes('--get')) {
      return result('vcs', 'git config write');
    }
    if (GIT_READ.has(sub)) {
      return result('read', `git ${sub}`);
    }
    if (GIT_VCS.has(sub)) {
      return result('vcs', `git ${sub}`);
    }
    if (GIT_WRITE.has(sub)) {
      return result('write', `git ${sub}`);
    }
    return result('unknown', `git ${sub}`);
  }

  if (cmd === 'sed' || cmd === 'perl') {
    if (args.some(a => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
      return result('write', `${cmd} in-place edit`, args.filter(a => !a.startsWith('-')).slice(1));
    }
    return result(cmd === 'sed' ? 'read' : 'exec', cmd);
  }

  if (cmd === 'find' || cmd === 'fd') {
    if (args.some(a => ['-delete', '-exec', '-execdir', '-ok', '-x', '-X'].includes(a))) {
      return result('write', `${cmd} with -delete/-exec`);
    }
    return result('read', cmd);
  }

  if (cmd === 'npm' || cmd === 'yarn' || cmd === 'pnpm') {
    const sub = args[0] || '';
    if (
      [
        'install',
        'i',
        'add',
        'ci',
        'update',
        'upgrade',
        'publish',
        'login',
        'exec',
        'dlx',
      ].includes(sub)
    ) {
      return result('network', `${cmd} ${sub}`);
    }
    if (['ls', 'list', 'view', 'outdated', 'why', '--version', '-v'].includes(sub)) {
      return result('read', `${cmd} ${sub}`);
    }
    return result('exec', `${cmd} ${sub}`.trim());
  }

  if (cmd === 'npx' && args.some(a => a === '--yes' || a === '-y')) {
    return result('network', 'npx may download packages');
  }

  if (
    (cmd === 'node' || cmd.startsWith('python')) &&
    args.every(a => ['--version', '-v', '-V'].includes(a))
  ) {
    return result('read', `${cmd} version`);
  }

  if (WRITE_CMDS.has(cmd)) {
    const paths =
      cmd === 'tee' || cmd === 'touch' || cmd === 'mkdir' || cmd === 'rm' || cmd === 'rmdir'
        ? args.filter(a => !a.startsWith('-'))
        : cmd === 'mv' || cmd === 'cp' || cmd === 'ln'
          ? args.filter(a => !a.startsWith('-'))
          : [];
    return result('write', cmd, paths);
  }
  if (NETWORK_CMDS.has(cmd)) {
    return result('network', cmd);
  }
  if (EXEC_CMDS.has(cmd)) {
    return result('exec', cmd);
  }
  if (READ_CMDS.has(cmd)) {
    return result('read', cmd);
  }
  if (cmd.startsWith('./') || segment.trim().startsWith('./')) {
    return result('exec', 'local script');
  }
  return result('unknown', `unrecognised command "${cmd}"`);
}

/**
 * @returns {{kind: string, reason: string, writes: string[], segments: object[]}}
 */
export function classifyCommand(command) {
  for (const [re, why] of DANGEROUS_PATTERNS) {
    if (re.test(command)) {
      return { kind: 'dangerous', reason: why, writes: [], segments: [] };
    }
  }
  const segments = splitSegments(command).map(classifySegment);
  if (segments.length === 0) {
    return { kind: 'read', reason: 'empty command', writes: [], segments };
  }
  let worst = segments[0];
  for (const s of segments) {
    if (KIND_RANK[s.kind] > KIND_RANK[worst.kind]) {
      worst = s;
    }
  }
  const writes = segments.flatMap(s => s.writes);
  // After a cd, relative write targets no longer resolve against the workspace root.
  if (
    writes.length &&
    segments.some(s => s.cmd === 'cd') &&
    KIND_RANK[worst.kind] < KIND_RANK.unknown
  ) {
    return { kind: 'unknown', reason: 'writes after cd; target paths unclear', writes, segments };
  }
  return { kind: worst.kind, reason: worst.reason, writes, segments };
}
