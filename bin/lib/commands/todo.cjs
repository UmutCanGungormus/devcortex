'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { output, error, prefix } = require('../core.cjs');
const { readState, writeState } = require('../state.cjs');

/**
 * Scan project for TODO/FIXME/HACK annotations and track them.
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);
  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const projectDir = path.dirname(devcortexDir);
  const isAdd = args.includes('--add');
  const isList = args.includes('--list') || args.length === 0;
  const isScan = args.includes('--scan');
  const isClean = args.includes('--clean');

  if (isAdd) return handleAdd(args, devcortexDir, state);
  if (isScan) return handleScan(projectDir, devcortexDir, state);
  if (isClean) return handleClean(devcortexDir, state);
  return handleList(devcortexDir, state);
}

/**
 * Scan project files for TODO/FIXME/HACK annotations.
 */
function handleScan(projectDir, devcortexDir, state) {
  const patterns = ['TODO', 'FIXME', 'HACK', 'XXX', 'TEMP'];
  const todos = [];

  const INCLUDE_EXTS = ['js','cjs','mjs','ts','tsx','jsx','py','rb','go','rs','java','php','sh','md'];
  const includeArgs = INCLUDE_EXTS.map(e => `--include=*.${e}`);

  // Single grep call with all patterns to avoid duplicates
  const patternArgs = patterns.flatMap(p => ['-e', p]);
  try {
    const result = execFileSync('grep', [
      '-rn', ...includeArgs, ...patternArgs, projectDir
    ], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000 });

    const seen = new Set();
    for (const line of result.split('\n').filter(Boolean)) {
      const match = line.match(/^(.+?):(\d+):(.+)$/);
      if (!match) continue;
      const [, filePath, lineNum, content] = match;
      const rel = path.relative(projectDir, filePath);
      if (rel.startsWith('.git') || rel.startsWith('.devcortex') || rel.startsWith('node_modules')) continue;
      const key = `${rel}:${lineNum}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const type = patterns.find(p => content.includes(p)) || 'TODO';
      todos.push({ file: rel, line: parseInt(lineNum, 10), type, text: content.trim().slice(0, 200) });
    }
  } catch (e) {
    if (e.code === 'ENOENT') {
      error('grep not found — cannot scan project files.');
      return { action: 'error', error: 'grep-not-found', recovery: 'Install grep or ensure it is available in PATH' };
    }
    // grep exit 1 = no matches (expected), exit 2 = real error
    if (e.status === 2) {
      error(`Scan error: ${e.message || 'grep failed'}`);
      return { action: 'error', error: 'scan-failed', recovery: 'Check file permissions and try again' };
    }
  }

  // Write TODO.md
  const todoPath = path.join(devcortexDir, 'TODO.md');
  const lines = [
    '# Project TODOs',
    `Scanned: ${new Date().toISOString().slice(0, 10)}`,
    `Phase: ${state.phase?.current ?? 0}`,
    '',
    `Total: ${todos.length}`,
    '',
    '| Type | File | Line | Text |',
    '|------|------|------|------|',
    ...todos.map(t => `| ${t.type} | ${t.file} | ${t.line} | ${t.text.replace(/\|/g, '\\|').slice(0, 80)} |`),
    ''
  ];
  fs.writeFileSync(todoPath, lines.join('\n'));

  const byType = {};
  for (const t of todos) {
    byType[t.type] = (byType[t.type] || 0) + 1;
  }

  const result = { action: 'scan-complete', total: todos.length, byType, path: todoPath };
  output(result, [
    prefix(`Scan complete: ${todos.length} items found`),
    ...Object.entries(byType).map(([k, v]) => prefix(`  ${k}: ${v}`)),
    prefix(`Written to: .devcortex/TODO.md`)
  ].join('\n'));
  return result;
}

/**
 * Add a manual TODO item.
 */
function handleAdd(args, devcortexDir, state) {
  const addIdx = args.indexOf('--add');
  const description = args.slice(addIdx + 1).filter(a => !a.startsWith('--')).join(' ').trim();
  if (!description) {
    error('Usage: devcortex todo --add "description of the todo item"');
    return { action: 'error', error: 'no-description', recovery: 'Usage: devcortex todo --add "description of the todo item"' };
  }

  // Initialize todos in state if needed
  if (!state.todos) state.todos = [];
  // Use monotonic counter to avoid duplicate IDs after state resets
  const maxId = state.todos.reduce((max, t) => Math.max(max, t.id || 0), 0);
  const id = maxId + 1;
  state.todos.push({
    id,
    text: description,
    phase: state.phase?.current ?? 0,
    status: 'open',
    created: new Date().toISOString().slice(0, 10)
  });
  writeState(devcortexDir, state);

  const result = { action: 'todo-added', id, text: description };
  output(result, prefix(`TODO #${id} added: ${description}`));
  return result;
}

/**
 * List tracked TODOs.
 */
function handleList(devcortexDir, state) {
  const manualTodos = state.todos || [];
  const todoPath = path.join(devcortexDir, 'TODO.md');
  const hasScan = fs.existsSync(todoPath);

  const openTodos = manualTodos.filter(t => t.status === 'open');
  const doneTodos = manualTodos.filter(t => t.status === 'done');

  const lines = [prefix(`TODOs: ${openTodos.length} open, ${doneTodos.length} done`)];
  for (const t of openTodos) {
    lines.push(prefix(`  [${t.id}] ${t.text} (phase ${t.phase})`));
  }
  if (hasScan) {
    lines.push(prefix(`Code scan: .devcortex/TODO.md (run --scan to refresh)`));
  } else {
    lines.push(prefix(`Run devcortex todo --scan to scan code for TODO/FIXME annotations`));
  }

  const result = { action: 'todo-list', open: openTodos, done: doneTodos, hasScan };
  output(result, lines.join('\n'));
  return result;
}

/**
 * Mark TODOs as done.
 */
function handleClean(devcortexDir, state) {
  if (!state.todos || state.todos.length === 0) {
    output({ action: 'no-todos' }, prefix('No tracked TODOs to clean.'));
    return { action: 'no-todos' };
  }

  const open = state.todos.filter(t => t.status === 'open');
  for (const t of state.todos) {
    if (t.status === 'open') t.status = 'done';
  }
  writeState(devcortexDir, state);

  const result = { action: 'todos-cleaned', count: open.length };
  output(result, prefix(`Marked ${open.length} TODO(s) as done.`));
  return result;
}

module.exports = { run };
