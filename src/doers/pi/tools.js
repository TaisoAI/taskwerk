import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { dirname } from 'path';
import { resolveInside } from '../workspace.js';
import { runShell, truncateOutput } from '../exec.js';

const MAX_READ_LINES = 2000;
const MAX_READ_CHARS = 50000;

/**
 * pi's minimal coding toolset: read, write, edit, bash.
 * Each tool's execute() returns { content: string, isError?: boolean, details?: object }.
 * These run in the doer. They contain no permission logic: the supervisor decides
 * before execute() is ever called.
 */
export function createPiTools({ cwd, bashTimeoutMs = 120000 }) {
  return {
    read: {
      description:
        'Read a text file. Output is line-numbered. For large files, use offset/limit to page.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to the workspace root' },
          offset: { type: 'integer', description: '1-based line to start from' },
          limit: { type: 'integer', description: 'Maximum number of lines to return' },
        },
        required: ['path'],
      },
      async execute({ path, offset = 1, limit = MAX_READ_LINES }) {
        const { abs, rel } = resolveInside(cwd, path);
        const text = await readFile(abs, 'utf-8');
        const lines = text.split('\n');
        const start = Math.max(1, offset);
        const end = Math.min(lines.length, start - 1 + Math.min(limit, MAX_READ_LINES));
        let out = '';
        for (let i = start; i <= end; i++) {
          const line = `${String(i).padStart(6)}\t${lines[i - 1]}\n`;
          if (out.length + line.length > MAX_READ_CHARS) {
            out += `[truncated at line ${i - 1}; continue with offset=${i}]\n`;
            return { content: out, details: { path: rel, lines: [start, i - 1] } };
          }
          out += line;
        }
        if (end < lines.length) {
          out += `[${lines.length - end} more lines; continue with offset=${end + 1}]\n`;
        }
        return { content: out || '(empty file)', details: { path: rel, lines: [start, end] } };
      },
    },

    write: {
      description:
        'Create or overwrite a file with the given content. Parent directories are created.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to the workspace root' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
      },
      async execute({ path, content }) {
        const { abs, rel } = resolveInside(cwd, path);
        const existed = existsSync(abs);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content, 'utf-8');
        return {
          content: `${existed ? 'Overwrote' : 'Created'} ${rel} (${content.length} bytes)`,
          details: { path: rel, bytes: content.length, created: !existed },
        };
      },
    },

    edit: {
      description:
        'Edit a file by exact text replacement. Each edits[].oldText must match the original ' +
        'file exactly and uniquely (including whitespace); edits must not overlap. All edits ' +
        'are matched against the original file, then applied together.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path relative to the workspace root' },
          edits: {
            type: 'array',
            description: 'Replacements to apply',
            items: {
              type: 'object',
              properties: {
                oldText: { type: 'string', description: 'Exact text to find' },
                newText: { type: 'string', description: 'Replacement text' },
              },
              required: ['oldText', 'newText'],
            },
          },
        },
        required: ['path', 'edits'],
      },
      async execute(args) {
        const { abs, rel } = resolveInside(cwd, args.path);
        const edits = normalizeEdits(args);
        if (edits.length === 0) {
          return { content: 'edits must contain at least one {oldText, newText}.', isError: true };
        }
        const text = (await readFile(abs, 'utf-8')).replace(/\r\n/g, '\n');
        const spans = [];
        for (const [i, { oldText, newText }] of edits.entries()) {
          const needle = String(oldText ?? '').replace(/\r\n/g, '\n');
          if (!needle) {
            return {
              content: `edits[${i}].oldText is empty; use write to create files.`,
              isError: true,
            };
          }
          const at = text.indexOf(needle);
          if (at === -1) {
            return {
              content: `edits[${i}].oldText not found in ${rel}. Re-read the file and copy the text exactly.`,
              isError: true,
            };
          }
          if (text.indexOf(needle, at + 1) !== -1) {
            return {
              content: `edits[${i}].oldText occurs more than once in ${rel}. Add surrounding context.`,
              isError: true,
            };
          }
          spans.push({ at, end: at + needle.length, newText: String(newText ?? '') });
        }
        spans.sort((a, b) => a.at - b.at);
        for (let i = 1; i < spans.length; i++) {
          if (spans[i].at < spans[i - 1].end) {
            return { content: `Edits overlap in ${rel}; merge them into one edit.`, isError: true };
          }
        }
        let updated = '';
        let cursor = 0;
        for (const span of spans) {
          updated += text.slice(cursor, span.at) + span.newText;
          cursor = span.end;
        }
        updated += text.slice(cursor);
        await writeFile(abs, updated, 'utf-8');
        const lines = spans.map(sp => text.slice(0, sp.at).split('\n').length);
        return {
          content: `Applied ${spans.length} edit(s) to ${rel} at line(s) ${lines.join(', ')}.`,
          details: { path: rel, edits: spans.length, lines },
        };
      },
    },

    bash: {
      description:
        'Run a shell command in the workspace root and return combined stdout/stderr. ' +
        'Each call is a fresh shell: cd and exported variables do not persist.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command to run' },
          timeout: { type: 'integer', description: 'Timeout in seconds (default 120)' },
        },
        required: ['command'],
      },
      async execute({ command, timeout }, { signal } = {}) {
        const timeoutMs = timeout ? Math.min(timeout * 1000, 600000) : bashTimeoutMs;
        const res = await runShell(command, { cwd, timeoutMs, signal });
        const status = res.timedOut
          ? `timed out after ${timeoutMs / 1000}s`
          : `exit ${res.exitCode}`;
        return {
          content: `${truncateOutput(res.output || '(no output)')}\n[${status}]`,
          isError: res.timedOut || res.exitCode !== 0,
          details: { exitCode: res.exitCode, timedOut: res.timedOut },
        };
      },
    },
  };
}

/** Accept pi's variants: edits array, edits as JSON string or single object, or flat oldText/newText. */
function normalizeEdits(args) {
  let edits = args.edits;
  if (typeof edits === 'string') {
    try {
      edits = JSON.parse(edits);
    } catch {
      edits = [];
    }
  }
  if (edits && !Array.isArray(edits)) {
    edits = [edits];
  }
  if (!edits && args.oldText !== undefined) {
    edits = [{ oldText: args.oldText, newText: args.newText }];
  }
  return edits || [];
}

/** Tool specs in the OpenAI function shape taskwerk providers accept. */
export function toolSpecs(tools) {
  return Object.entries(tools).map(([name, t]) => ({
    type: 'function',
    function: { name, description: t.description, parameters: t.parameters },
  }));
}
