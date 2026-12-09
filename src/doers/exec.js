import { spawn } from 'child_process';

/**
 * Run one shell command in a fresh, stateless subprocess (mini-swe-agent style).
 * Never throws; failures come back as output + exit code so the doer can react.
 *
 * @param {string} command
 * @param {Object} opts
 * @param {string} opts.cwd
 * @param {number} [opts.timeoutMs=60000]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{output: string, exitCode: number|null, timedOut: boolean}>}
 */
export function runShell(command, { cwd, timeoutMs = 60000, signal } = {}) {
  return new Promise(resolve => {
    const child = spawn('bash', ['-c', command], {
      cwd,
      env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat', TERM: 'dumb' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let output = '';
    let timedOut = false;
    const onData = chunk => {
      // Hard cap memory use; observation truncation happens later.
      if (output.length < 2_000_000) {
        output += chunk.toString();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    const kill = () => {
      try {
        // Kill the whole process group so child processes die too.
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => kill();
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', err => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ output: `${output}${err.message}`, exitCode: null, timedOut });
    });
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ output, exitCode: code, timedOut });
    });
  });
}

/**
 * Keep the head and tail of long output, like mini-swe-agent's observation template.
 */
export function truncateOutput(text, maxChars = 10000) {
  if (text.length <= maxChars) {
    return text;
  }
  const half = Math.floor(maxChars / 2);
  const elided = text.length - 2 * half;
  return (
    `${text.slice(0, half)}\n\n[... ${elided} characters elided. ` +
    `Use head/tail/grep/sed -n to view a narrower range ...]\n\n${text.slice(-half)}`
  );
}
