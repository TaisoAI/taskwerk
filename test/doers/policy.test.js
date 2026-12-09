import { describe, it, expect } from 'vitest';
import { Policy, globToRegExp } from '../../src/supervisor/policy.js';

const cwd = '/work/repo';
const bash = command => ({ tool: 'bash', args: { command } });
const write = path => ({ tool: 'write', args: { path, content: 'x' } });

describe('globToRegExp', () => {
  it('matches ** across directories and bare directories', () => {
    expect(globToRegExp('src/**').test('src/a/b.js')).toBe(true);
    expect(globToRegExp('src/*.js').test('src/a/b.js')).toBe(false);
    expect(globToRegExp('src').test('src/a.js')).toBe(true);
    expect(globToRegExp('**/.env').test('pkg/.env')).toBe(true);
    expect(globToRegExp('**/.env').test('.env')).toBe(true);
  });
});

describe('Policy', () => {
  it('always allows reads inside the workspace and denies escapes', () => {
    const p = new Policy({ cwd, mode: 'read-only' });
    expect(p.evaluate({ tool: 'read', args: { path: 'src/a.js' } }).decision).toBe('allow');
    expect(p.evaluate({ tool: 'read', args: { path: '../other/x' } }).decision).toBe('deny');
    expect(p.evaluate(bash('grep -rn foo src')).decision).toBe('allow');
  });

  it('read-only denies writes and exec', () => {
    const p = new Policy({ cwd, mode: 'read-only' });
    expect(p.evaluate(write('src/a.js')).decision).toBe('deny');
    expect(p.evaluate(bash('npm test')).decision).toBe('deny');
  });

  it('auto allows in-scope writes and tests, asks for unknown and network', () => {
    const p = new Policy({ cwd, mode: 'auto' });
    expect(p.evaluate(write('src/a.js')).decision).toBe('allow');
    expect(p.evaluate(bash('npm test')).decision).toBe('allow');
    expect(p.evaluate(bash('echo x > notes.txt')).decision).toBe('allow');
    expect(p.evaluate(bash('curl https://x')).decision).toBe('ask');
    expect(p.evaluate(bash('frobnicate')).decision).toBe('ask');
    expect(p.evaluate(bash('git commit -m x')).decision).toBe('ask');
  });

  it('protects .git, .taskwerk and .env in every mode', () => {
    const p = new Policy({ cwd, mode: 'yolo' });
    expect(p.evaluate(write('.git/config')).decision).toBe('deny');
    expect(p.evaluate(write('.taskwerk/taskwerk.db')).decision).toBe('deny');
    expect(p.evaluate(write('.env')).decision).toBe('deny');
    expect(p.evaluate(bash('echo KEY=1 >> .env')).decision).toBe('deny');
    expect(p.evaluate(bash('sudo ls')).decision).toBe('deny');
    expect(p.evaluate(bash('git push')).decision).toBe('ask');
  });

  it('enforces --allow-path scope for tool writes and bash redirects', () => {
    const p = new Policy({ cwd, mode: 'yolo', allowPaths: ['src/**'] });
    expect(p.evaluate(write('src/a.js')).decision).toBe('allow');
    expect(p.evaluate(write('README.md')).decision).toBe('deny');
    expect(p.evaluate(bash('echo x > README.md')).decision).toBe('deny');
    expect(p.evaluate(bash('echo x > /tmp/out')).decision).toBe('deny');
  });

  it('ask mode asks for writes; grants persist for the run', () => {
    const p = new Policy({ cwd, mode: 'ask' });
    const ev = bash('npm test');
    expect(p.evaluate(ev).decision).toBe('ask');
    p.grant(ev);
    expect(p.evaluate(bash('npm test -- --watch=false')).decision).toBe('allow');
    expect(p.evaluate(bash('node x.js')).decision).toBe('ask');
  });
});
