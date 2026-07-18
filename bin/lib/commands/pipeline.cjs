'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { output, error, prefix, success } = require('../core.cjs');
const {
  listRecipes, loadRecipe, validateRecipe,
  readState, writeState, readItems, writeItems,
  effectiveGuardrails, pendingItems
} = require('../pipeline-recipes.cjs');
const { toGraph, compileForItem, applyProfile } = require('../pipeline-graph.cjs');
const {
  saveRecipe, listSavedRecipes, loadSavedRecipe, deleteSavedRecipe, slugify
} = require('../recipe-store.cjs');
const { PROFILES } = require('../config.cjs');
const { findAvailablePort } = require('../ws-utils.cjs');

// `devcortex pipeline` — autonomous, scheduled cross-repo pipelines. Devcortex
// is the recipe engine + state + guardrails + runbook generator; a Claude Code
// routine is the clock; the routine's session is the hands (MCP + git). See
// pipeline-recipes.cjs for the network-free design rationale.

const STALE_RUN_MIN = 60; // an unfinished run older than this no longer blocks a new one

const USAGE = [
  'Usage: devcortex pipeline <subcommand> [options]',
  '',
  'Subcommands:',
  '  list                       List built-in recipes + their state',
  '  run <name> [--dry-run]     Emit the runbook a routine session follows',
  '  compile <name> [--item <json>] [--json]  Resolve this item\'s step sequence via the graph',
  '  visualize <name> [--serve] [--port N]    Render the recipe graph (Mermaid + tree)',
  '  sync <name> --items <json> Store items the session pulled from the source',
  '  next <name> [--json]       Return the next unprocessed (routed) item',
  '  record <name> [...]        Persist processed ids / cursor / outcome',
  '  state <name>               Show cursor / processed / last run',
  '  enable|disable <name>      Toggle the recipe on/off (off by default)',
  '  set <name> [--max-items N] [--draft-pr true|false] [--route <json>]',
  '  install <name> [--cron <expr>]  Print the /schedule routine spec'
].join('\n');

function nowIso() { return new Date().toISOString(); }
function minutesSince(iso) {
  if (!iso) return Infinity;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Infinity : (Date.now() - t) / 60000;
}

async function run(args = [], opts = {}) {
  const sub = args[0];
  if (!sub || sub === '--help' || sub === 'help') {
    output({ action: 'pipeline-help', usage: USAGE }, prefix(USAGE));
    return { action: 'pipeline-help' };
  }

  const rest = args.slice(1);
  const name = rest.find(a => !a.startsWith('-'));

  const { values } = parseArgs({
    args: rest,
    options: {
      'dry-run': { type: 'boolean', default: false },
      items: { type: 'string' },
      query: { type: 'string' },
      processed: { type: 'string' },
      cursor: { type: 'string' },
      outcome: { type: 'string' },
      'max-items': { type: 'string' },
      'draft-pr': { type: 'string' },
      route: { type: 'string' },
      cron: { type: 'string' },
      item: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  if (sub === 'list') return doList(values);

  if (!name) {
    error(`'${sub}' requires a recipe name. Run 'devcortex pipeline list'.`);
    return { action: 'error', error: 'no-recipe' };
  }
  // Built-in recipes win; otherwise fall back to a user-saved recipe (jobs and
  // editor-authored pipelines live in the recipe store, not the built-in catalog).
  const recipe = loadRecipe(name) || loadSavedRecipe(name);
  if (!recipe) {
    error(`Unknown recipe: '${name}'. Run 'devcortex pipeline list'.`);
    return { action: 'error', error: 'unknown-recipe' };
  }

  switch (sub) {
    case 'run': return doRun(recipe, values, opts);
    case 'compile': return doCompile(recipe, values);
    case 'visualize': return doVisualize(recipe, values);
    case 'sync': return doSync(recipe, values);
    case 'next': return doNext(recipe, values, opts);
    case 'record': return doRecord(recipe, values);
    case 'state': return doState(recipe, values);
    case 'enable': return doToggle(recipe, true);
    case 'disable': return doToggle(recipe, false);
    case 'set': return doSet(recipe, values);
    case 'install': return doInstall(recipe, values);
    default:
      error(`Unknown pipeline subcommand: '${sub}'`);
      output({ action: 'pipeline-help', usage: USAGE }, prefix(USAGE));
      return { action: 'error', error: 'unknown-subcommand' };
  }
}

function doList() {
  const builtin = listRecipes();
  const savedNames = listSavedRecipes().map(r => r.name).filter(n => n && !builtin.includes(n));
  const rows = [...builtin, ...savedNames].map(n => {
    const r = loadRecipe(n) || loadSavedRecipe(n) || {};
    const s = readState(n);
    return {
      name: n, description: r.description || '', enabled: s.enabled,
      source: (r.source && r.source.type) || '—',
      processed: (s.processed || []).length, lastRun: s.lastRun,
      user: !builtin.includes(n)
    };
  });
  const human = rows.map(r =>
    prefix(`${r.enabled ? '●' : '○'} ${r.name}  [${r.source}]  ${r.processed} processed${r.lastRun ? ' · last ' + r.lastRun.slice(0, 16) : ''}\n    ${r.description}`)
  ).join('\n');
  output({ action: 'pipeline-list', recipes: rows }, human);
  return { action: 'pipeline-list', recipes: rows };
}

function doRun(recipe, values, opts) {
  const state = readState(recipe.name);
  const g = effectiveGuardrails(recipe, state);
  const dryRun = !!values['dry-run'];

  // Global kill-switch (config pipelines.enabled, default true).
  try {
    const { getConfig } = require('../config.cjs');
    const dcDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
    if (getConfig(dcDir, 'pipelines.enabled', { global: true }) === false ||
        getConfig(dcDir, 'pipelines.enabled') === false) {
      error('All pipelines are disabled (pipelines.enabled=false). Re-enable with: devcortex config set pipelines.enabled true');
      return { action: 'error', error: 'pipelines-disabled' };
    }
  } catch { /* config optional */ }

  if (!state.enabled) {
    error(`Recipe '${recipe.name}' is disabled. Enable it first: devcortex pipeline enable ${recipe.name}`);
    return { action: 'error', error: 'disabled', recipe: recipe.name };
  }

  const v = validateRecipe(recipe);
  if (!v.valid) {
    error(`Recipe '${recipe.name}' is invalid: ${v.errors.join(', ')}`);
    return { action: 'error', error: 'invalid-recipe', errors: v.errors };
  }

  // Overlap guard: refuse if a run started recently and never finished.
  if (!dryRun && state.runStartedAt && minutesSince(state.runStartedAt) < STALE_RUN_MIN) {
    error(`A '${recipe.name}' run started ${state.runStartedAt} appears still in progress. ` +
      `Wait, or clear it: devcortex pipeline record ${recipe.name} --cursor now`);
    return { action: 'error', error: 'run-in-progress', since: state.runStartedAt };
  }

  const runbook = buildRunbook(recipe, g);

  if (!dryRun) {
    state.runStartedAt = nowIso();
    writeState(recipe.name, state);
  }

  const result = { action: 'pipeline-run', recipe: recipe.name, dryRun, guardrails: g, runbook };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  output(result, prefix(`Pipeline '${recipe.name}' runbook${dryRun ? ' (dry-run)' : ''}:`) + '\n\n' + runbook);
  return result;
}

/**
 * The runbook is a PROCEDURE (not a per-item unrolled list): the session runs
 * ingest, then loops `pipeline next` / do-work / `pipeline record` until dry.
 * @param {object} recipe
 * @param {{max_items:number, draft_pr:boolean}} g
 * @returns {string}
 */
function buildRunbook(recipe, g) {
  if ((recipe.kind || 'pipeline') === 'job') return buildJobRunbook(recipe);
  const L = [];
  L.push(`## Pipeline: ${recipe.name}`);
  L.push(recipe.description);
  L.push(`Guardrails: max ${g.max_items} item(s)/run · ${g.draft_pr ? 'DRAFT PR only' : 'PR'} · never merge/force-push.`);
  L.push('');
  L.push('### 1. Ingest');
  L.push(`Call the ${recipe.source.type} source over MCP with query:`);
  L.push('```');
  L.push(recipe.source.query || '(none)');
  L.push('```');
  L.push('Normalize the results to an array of items (each with a stable ' +
    `\`${recipe.dedup.key}\` and a \`${recipe.route.by}\` for routing), then store them:`);
  L.push('```');
  L.push(`devcortex pipeline sync ${recipe.name} --items '<json-array>' --query '<query>'`);
  L.push('```');
  L.push('');
  L.push(`### 2. Process up to ${g.max_items} new item(s)`);
  L.push(`Repeat at most ${g.max_items} time(s):`);
  L.push(`a. \`devcortex pipeline next ${recipe.name} --json\` → returns \`{ item, repo }\` or \`{ done: true }\`. If \`done\`, go to step 3.`);
  L.push(`b. If \`repo\` is null → the item couldn't be routed to a known repo. Record it quarantined and continue:`);
  L.push(`   \`devcortex pipeline record ${recipe.name} --processed <${recipe.dedup.key}> --outcome '{"status":"quarantined"}'\``);
  L.push('c. Otherwise `cd` into `repo` and run the fix sequence there:');
  for (const line of buildStepLines(recipe, g)) L.push(line);
  L.push('d. Open a PR **only if `verify` passed**. Draft only. Never merge, never force-push.');
  if (/^jira/.test(recipe.source.type)) {
    L.push('   (optional) Over the Atlassian MCP: transition the issue to "In Progress" and comment the PR link.');
  }
  L.push(`e. Record the outcome:`);
  L.push(`   \`devcortex pipeline record ${recipe.name} --processed <${recipe.dedup.key}> --outcome '{"status":"pr-opened","pr":"<url>","repo":"<path>"}'\``);
  L.push('');
  L.push('### 3. Finish');
  L.push(`Advance the run marker: \`devcortex pipeline record ${recipe.name} --cursor now\``);
  L.push('Report a summary: items processed, quarantined, PRs opened.');
  L.push('');
  L.push('### STOP conditions (guardrails)');
  L.push(`- Never process more than ${g.max_items} item(s) this run.`);
  L.push('- Never merge, squash, or force-push. Draft PRs only.');
  L.push('- If a repo fix fails verification twice, quarantine the item and move on.');
  L.push('- Check `devcortex progress --cost` between items; stop if the budget ceiling is hit.');
  return L.join('\n');
}

/** Draft-PR guardrail: force --draft onto `ship` cmds when draft_pr is on. */
function applyDraft(cmd, g) {
  return cmd.startsWith('ship') && g.draft_pr && !/--draft/.test(cmd) ? `${cmd} --draft` : cmd;
}

/**
 * The indented fix-sequence lines for the runbook. Legacy `perItem` recipes
 * list their cmds inline exactly as before; graph recipes instead point the
 * session at `pipeline compile` (so item-field branches resolve per item) and
 * preview the graph's step nodes.
 * @returns {string[]}
 */
function buildStepLines(recipe, g) {
  const isGraph = Array.isArray(recipe.nodes) && recipe.nodes.length > 0;
  if (!isGraph) {
    return (recipe.perItem || []).map(step => `   - \`devcortex ${applyDraft(step, g)}\``);
  }
  const graph = toGraph(recipe);
  const steps = graph.nodes.filter(n => n.type === 'step');
  const lines = [];
  lines.push('   This is a GRAPH recipe — compute THIS item\'s exact step sequence first.');
  lines.push('   Pass the CURRENT item you are processing as JSON (with --item) so its');
  lines.push('   branches/filters resolve for THIS item — WITHOUT --item, compile falls back');
  lines.push('   to the first pending item, which is wrong once you are past item #1:');
  lines.push(`   \`devcortex pipeline compile ${recipe.name} --item '<this item as JSON>' --json\``);
  lines.push('   Then run each returned `cmds[]` entry in order. Step nodes in the graph:');
  for (const s of steps) lines.push(`   - \`devcortex ${applyDraft(applyProfile(s.cmd, s.profile), g)}\` (node ${s.id})`);
  lines.push('   Any `conditional[]` entries depend on a prior step\'s runtime outcome (e.g. on-failure/on-success) — run those only when that step\'s outcome matches.');
  return lines;
}

/** `pipeline compile` — resolve the per-item step sequence from the graph. */
function doCompile(recipe, values) {
  const state = readState(recipe.name);
  const g = effectiveGuardrails(recipe, state);
  let item;
  if (values.item) {
    try { item = JSON.parse(values.item); }
    catch { error('--item must be valid JSON'); return { action: 'error', error: 'bad-json' }; }
  } else {
    const store = readItems(recipe.name);
    const pending = pendingItems(recipe, state, store.items);
    if (pending.length === 0) {
      const res = { action: 'pipeline-compile', recipe: recipe.name, done: true };
      output(res, values.json ? JSON.stringify(res) : prefix('No unprocessed items to compile.'));
      return res;
    }
    item = pending[0];
  }

  let graph, compiled;
  try {
    graph = toGraph(recipe);
    compiled = compileForItem(graph, item);
  } catch (e) {
    error(`Cannot compile '${recipe.name}': ${e.message}`);
    return { action: 'error', error: 'compile-failed', message: e.message };
  }

  const cmds = compiled.cmds.map(c => applyDraft(c, g));
  const conditional = compiled.conditional.map(c => ({ ...c, cmds: c.cmds.map(x => applyDraft(x, g)) }));
  const res = {
    action: 'pipeline-compile', recipe: recipe.name,
    item: item[recipe.dedup.key] != null ? item[recipe.dedup.key] : null,
    cmds, conditional, filtered: compiled.filtered, notes: compiled.notes
  };
  if (values.json) { output(res, JSON.stringify(res, null, 2)); return res; }

  const L = [prefix(`Compiled steps for '${recipe.name}' item ${res.item}:`)];
  if (compiled.filtered) L.push('  (item is FILTERED OUT — no steps)');
  cmds.forEach((c, i) => L.push(`  ${i + 1}. devcortex ${c}`));
  for (const c of conditional) {
    L.push(`  [${c.when} after ${c.after}] → ${c.cmds.map(x => 'devcortex ' + x).join(' → ') || '(none)'}`);
  }
  for (const n of compiled.notes) L.push(`  note: ${n}`);
  output(res, L.join('\n'));
  return res;
}

/**
 * Render a recipe graph as a Mermaid `flowchart TD` string.
 * @param {{nodes:object[], edges:object[]}} graph
 * @param {string} name
 * @returns {string}
 */
function renderMermaid(graph, name) {
  const clean = (s) => String(s == null ? '' : s).replace(/"/g, "'").replace(/\r?\n/g, ' ');
  const safeId = (id) => 'n_' + String(id).replace(/[^A-Za-z0-9_]/g, '_');
  const L = [`flowchart TD`, `  %% pipeline: ${clean(name)}`];
  for (const node of graph.nodes) {
    const id = safeId(node.id);
    let label = `${node.type}: ${node.id}`;
    if (node.type === 'step' && node.cmd) label += `\\n${clean(node.cmd)}${node.profile ? ` @${clean(node.profile)}` : ''}`;
    if ((node.type === 'branch' || node.type === 'filter') && node.expr) label += `\\n${clean(node.expr)}`;
    if (node.type === 'loop') {
      if (typeof node.times === 'number') label += `\\ntimes ${node.times}`;
      else if (node.whileExpr) label += `\\nwhile ${clean(node.whileExpr)}`;
      if (node.max != null) label += ` (max ${node.max})`;
    }
    if (node.type === 'source') label += `\\n${clean(node.sourceType || '')}${node.query ? ': ' + clean(node.query) : ''}`;
    label = clean(label).replace(/\\n/g, '<br/>');
    if (node.type === 'branch') L.push(`  ${id}{"${label}"}`);
    else if (node.type === 'filter') L.push(`  ${id}[/"${label}"/]`);
    else if (node.type === 'loop') L.push(`  ${id}{{"${label}"}}`);
    else if (node.type === 'route' || node.type === 'fanout' || node.type === 'join' || node.type === 'source') L.push(`  ${id}(["${label}"])`);
    else L.push(`  ${id}["${label}"]`);
  }
  for (const edge of (graph.edges || [])) {
    const from = safeId(edge.from);
    const to = safeId(edge.to);
    let lbl = null;
    if (edge.when === true || edge.when === 'true') lbl = 'yes';
    else if (edge.when === false || edge.when === 'false') lbl = 'no';
    else if (typeof edge.when === 'string') lbl = clean(edge.when);
    L.push(lbl ? `  ${from} -->|${lbl}| ${to}` : `  ${from} --> ${to}`);
  }
  return L.join('\n');
}

/**
 * Render a readable indented ASCII tree of the graph from its entry node.
 * @param {{nodes:object[], edges:object[]}} graph
 * @returns {string}
 */
function renderAsciiTree(graph) {
  const { findEntry } = require('../pipeline-graph.cjs');
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const outByNode = new Map(graph.nodes.map(n => [n.id, []]));
  for (const e of (graph.edges || [])) if (outByNode.has(e.from)) outByNode.get(e.from).push(e);

  const lines = [];
  const label = (node) => {
    if (!node) return '(?)';
    if (node.type === 'step') return `[step ${node.id}] ${node.cmd}${node.profile ? ` (--profile ${node.profile})` : ''}`;
    if (node.type === 'branch') return `<branch ${node.id}> if (${node.expr})`;
    if (node.type === 'filter') return `<filter ${node.id}> keep if (${node.expr})`;
    if (node.type === 'loop') {
      const spec = typeof node.times === 'number' ? `times ${node.times}` : `while (${node.whileExpr})`;
      return `{loop ${node.id}} ${spec}${node.max != null ? ` max ${node.max}` : ''}`;
    }
    if (node.type === 'source') return `(source ${node.id}) ${node.sourceType || ''}${node.query ? ': ' + node.query : ''}`;
    return `(${node.type} ${node.id})`;
  };
  const whenLabel = (w) => {
    if (w === true || w === 'true') return 'yes: ';
    if (w === false || w === 'false') return 'no: ';
    if (typeof w === 'string') return `${w}: `;
    return '';
  };

  const seen = new Set();
  function walk(id, depth) {
    const node = byId.get(id);
    const indent = '  '.repeat(depth);
    if (seen.has(id)) { lines.push(`${indent}↺ ${label(node)} (already shown)`); return; }
    seen.add(id);
    lines.push(`${indent}${label(node)}`);
    for (const e of (outByNode.get(id) || [])) {
      const w = whenLabel(e.when);
      if (w) lines.push(`${'  '.repeat(depth + 1)}${w}`);
      walk(e.to, depth + 1);
    }
  }
  const entry = findEntry(graph.nodes, graph.edges || []);
  if (entry) walk(entry.id, 0);
  return lines.join('\n');
}

/** `pipeline visualize` — render the recipe graph; optionally serve a page. */
function doVisualize(recipe, values) {
  let graph;
  try { graph = toGraph(recipe); }
  catch (e) { error(`Cannot visualize '${recipe.name}': ${e.message}`); return { action: 'error', error: 'graph-invalid', message: e.message }; }

  const mermaid = renderMermaid(graph, recipe.name);
  const tree = renderAsciiTree(graph);
  const res = { action: 'pipeline-visualize', recipe: recipe.name, mermaid, tree, nodes: graph.nodes.length, edges: (graph.edges || []).length };

  if (values.json) { output(res, JSON.stringify(res, null, 2)); return res; }

  // Always print (headless-friendly) so the Mermaid source is copy-pasteable.
  const text = [
    prefix(`Pipeline graph: ${recipe.name}  (${res.nodes} nodes, ${res.edges} edges)`),
    '',
    'Tree:',
    tree,
    '',
    'Mermaid (paste into any Mermaid viewer):',
    '```mermaid',
    mermaid,
    '```'
  ].join('\n');
  output(res, text);

  if (values.serve) { startVisualizeServer(recipe, graph, mermaid, tree, values); }
  return res;
}

// ─── Editor server helpers ──────────────────────────────────────────────────

/** Build the { builtin, saved } recipe catalog for GET /api/recipes. */
function recipeCatalog() {
  const builtin = listRecipes().map((n) => {
    const r = loadRecipe(n);
    return { name: n, title: n, description: r.description || '', builtin: true };
  });
  const saved = listSavedRecipes().map((r) => ({
    name: r.name, title: r.title || r.name, description: r.description || '',
    builtin: false, saved_at: r.saved_at || null
  }));
  return { builtin, saved };
}

/**
 * Resolve a recipe by name for the editor. Saved user recipes win over built-ins
 * of the same slug. Returns a payload the editor can load directly: the raw
 * recipe fields PLUS a normalized { nodes, edges } graph (synthesized from legacy
 * perItem when needed). @returns {object|null}
 */
function recipeForEditor(name) {
  const saved = loadSavedRecipe(name);
  const recipe = saved || loadRecipe(name);
  if (!recipe) return null;
  let nodes = Array.isArray(recipe.nodes) ? recipe.nodes : [];
  let edges = Array.isArray(recipe.edges) ? recipe.edges : [];
  if (nodes.length === 0) {
    try { const g = toGraph(recipe); nodes = g.nodes; edges = g.edges; } catch { /* leave empty */ }
  }
  return {
    name: recipe.name || name,
    title: recipe.title || recipe.name || name,
    description: recipe.description || '',
    source: recipe.source || { type: 'manual', query: '' },
    route: recipe.route || { by: 'project' },
    dedup: recipe.dedup || { key: 'id' },
    guardrails: recipe.guardrails || { max_items: 3, draft_pr: true },
    nodes, edges,
    builtin: !saved
  };
}

/** Read + JSON-parse a request body (size-capped). @returns {Promise<object>} */
function readJsonBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let data = ''; let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('request body too large')); req.destroy(); return; }
      data += chunk;
    });
    req.on('end', () => {
      if (!data.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

/**
 * Serve the visual pipeline EDITOR as a zero-dependency single page. The page
 * loads/edits/saves recipes over same-origin JSON endpoints (no framework, no
 * CDN, no network beyond this local server). Built-ins are read-only (clone to
 * edit); user recipes persist to <pipelinesDir>/<slug>.recipe.json via
 * recipe-store. A Mermaid library is still NOT vendored — the drawer shows the
 * raw Mermaid source in a copyable <pre>.
 */
function startVisualizeServer(recipe, graph, mermaid, tree, values) {
  const templatePath = path.join(__dirname, '..', '..', 'templates', 'pipeline-view.html');
  const esc = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');

  // JSON embedded in <script> must never break out of the tag: escape `<`.
  const embedJson = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');
  const profileKeys = Object.keys(PROFILES);

  const render = () => {
    let html;
    try { html = fs.readFileSync(templatePath, 'utf8'); }
    catch { return null; }
    return html
      .replace(/\{\{name\}\}/g, esc(recipe.name))
      .replace(/\{\{description\}\}/g, esc(recipe.description || ''))
      .replace(/\{\{tree\}\}/g, esc(tree))
      .replace(/\{\{mermaid\}\}/g, esc(mermaid))
      .replace(/\{\{graph_json\}\}/g, () => embedJson({ nodes: graph.nodes, edges: graph.edges || [] }))
      .replace(/\{\{profiles_json\}\}/g, () => embedJson(profileKeys))
      .replace(/\{\{recipe_name\}\}/g, () => embedJson(recipe.name));
  };

  const sendJson = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  // Same-origin only: reject cross-site requests carrying an Origin header.
  const sameOrigin = (req) => {
    const o = req.headers.origin;
    if (!o) return true;
    try { return new URL(o).host === (req.headers.host || ''); } catch { return false; }
  };

  const startPort = values.port ? parseInt(values.port, 10) : 4477;
  findAvailablePort(startPort).then((port) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = decodeURIComponent(url.pathname);

      try {
        // Editor page.
        if (req.method === 'GET' && (pathname === '/' || pathname === '')) {
          const html = render();
          if (html == null) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('pipeline-view.html template not found'); return; }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
          return;
        }

        // Recipe catalog.
        if (req.method === 'GET' && pathname === '/api/recipes') {
          sendJson(res, 200, recipeCatalog());
          return;
        }

        // Single recipe (saved wins over built-in).
        if (req.method === 'GET' && pathname.startsWith('/api/recipe/')) {
          const name = pathname.slice('/api/recipe/'.length);
          const payload = recipeForEditor(name);
          if (!payload) { sendJson(res, 404, { ok: false, error: 'unknown-recipe' }); return; }
          sendJson(res, 200, payload);
          return;
        }

        // Save (create/update) a user recipe.
        if (req.method === 'POST' && pathname === '/api/recipe') {
          if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'cross-origin' }); return; }
          let body;
          try { body = await readJsonBody(req); }
          catch (e) { sendJson(res, 400, { ok: false, errors: [`bad JSON: ${e.message}`] }); return; }
          try {
            const saved = saveRecipe(body);
            sendJson(res, 200, { ok: true, name: saved.name, recipe: saved });
          } catch (e) {
            sendJson(res, 400, { ok: false, errors: e.errors || [e.message] });
          }
          return;
        }

        // Delete a user recipe.
        if (req.method === 'DELETE' && pathname.startsWith('/api/recipe/')) {
          if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'cross-origin' }); return; }
          const name = pathname.slice('/api/recipe/'.length);
          const removed = deleteSavedRecipe(name);
          sendJson(res, 200, { ok: true, deleted: removed, name: slugify(name) });
          return;
        }

        // Synced-item preview.
        if (req.method === 'GET' && pathname.startsWith('/api/items/')) {
          const name = pathname.slice('/api/items/'.length);
          const store = readItems(slugify(name));
          sendJson(res, 200, { items: store.items || [], synced_at: store.synced_at || null, query: store.query || null });
          return;
        }

        // Compile a recipe against a sample item.
        if (req.method === 'POST' && pathname === '/api/compile') {
          if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'cross-origin' }); return; }
          let body;
          try { body = await readJsonBody(req); }
          catch (e) { sendJson(res, 400, { ok: false, error: `bad JSON: ${e.message}` }); return; }
          // Accept either a full recipe (body.recipe) or a saved/built-in name.
          let src = null;
          if (body.recipe && typeof body.recipe === 'object') src = body.recipe;
          else if (body.name) src = loadSavedRecipe(body.name) || loadRecipe(body.name);
          if (!src) { sendJson(res, 404, { ok: false, error: 'unknown-recipe' }); return; }
          try {
            const g = toGraph(src);
            const compiled = compileForItem(g, body.item || {});
            sendJson(res, 200, { ok: true, cmds: compiled.cmds, conditional: compiled.conditional, filtered: compiled.filtered, notes: compiled.notes });
          } catch (e) {
            sendJson(res, 400, { ok: false, error: e.message });
          }
          return;
        }

        if (req.method === 'POST' && pathname === '/shutdown') {
          res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('bye');
          server.close(() => process.exit(0));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
      } catch (e) {
        sendJson(res, 500, { ok: false, error: e.message });
      }
    });
    server.on('error', (e) => error(`Visualize server error: ${e.message}`));
    server.listen(port, '127.0.0.1', () => {
      success(`Pipeline editor at http://127.0.0.1:${port}  (Ctrl+C to stop)`);
    });
    process.on('SIGINT', () => { try { server.close(); } catch { /* ignore */ } process.exit(0); });
    process.on('SIGTERM', () => { try { server.close(); } catch { /* ignore */ } process.exit(0); });
  }).catch((e) => error(`Could not start visualizer: ${e.message}`));
}

function doSync(recipe, values) {
  let items = [];
  if (values.items) {
    try { items = JSON.parse(values.items); } catch { error('--items must be valid JSON array'); return { action: 'error', error: 'bad-json' }; }
  }
  if (!Array.isArray(items)) { error('--items must be a JSON array'); return { action: 'error', error: 'not-array' }; }
  // Normalize raw MCP items so the dedup id + routing field are reliable.
  const { normalize } = require('../pipeline-sources.cjs');
  items = items.map(raw => normalize(recipe.source.type, raw)).filter(Boolean);
  const rec = writeItems(recipe.name, { items, query: values.query });
  output({ action: 'pipeline-sync', recipe: recipe.name, count: rec.count },
    prefix(`Synced ${rec.count} item(s) for '${recipe.name}'.`));
  return { action: 'pipeline-sync', recipe: recipe.name, count: rec.count };
}

function doNext(recipe, values, opts) {
  const state = readState(recipe.name);
  const store = readItems(recipe.name);
  const pending = pendingItems(recipe, state, store.items);

  if (pending.length === 0) {
    const res = { action: 'pipeline-next', recipe: recipe.name, done: true };
    output(res, values.json ? JSON.stringify(res) : prefix('No unprocessed items remain.'));
    return res;
  }

  const item = pending[0];
  // Resolve which local repo this item belongs to. An explicit routing map
  // (set via `pipeline set <name> --route`) wins over ledger auto-match.
  let repo = null;
  try {
    const { resolveRepo } = require('../pipeline-router.cjs');
    repo = resolveRepo(item, recipe.route, { routing: (state.overrides && state.overrides.routing) || {} }) || null;
  } catch { repo = null; }

  const res = { action: 'pipeline-next', recipe: recipe.name, item, repo, remaining: pending.length };
  output(res, values.json ? JSON.stringify(res) : prefix(`Next: ${item[recipe.dedup.key]} → ${repo || '(unrouted)'}`));
  return res;
}

function doRecord(recipe, values) {
  const state = readState(recipe.name);
  if (values.processed) {
    const ids = values.processed.split(',').map(s => s.trim()).filter(Boolean);
    const set = new Set(state.processed || []);
    for (const id of ids) set.add(id);
    state.processed = [...set];
  }
  if (values.outcome) {
    try {
      const outcome = JSON.parse(values.outcome);
      state.runs = state.runs || [];
      state.runs.push({ at: nowIso(), ...outcome });
      if (state.runs.length > 200) state.runs = state.runs.slice(-200);
    } catch { /* ignore malformed outcome */ }
  }
  if (values.cursor != null) {
    state.cursor = values.cursor === 'now' ? nowIso() : values.cursor;
    state.lastRun = nowIso();
    delete state.runStartedAt; // a cursor advance ends the in-progress run
  }
  writeState(recipe.name, state);
  output({ action: 'pipeline-record', recipe: recipe.name, processed: state.processed.length },
    prefix(`Recorded. ${state.processed.length} item(s) processed total.`));
  return { action: 'pipeline-record', recipe: recipe.name, processed: state.processed.length };
}

function doState(recipe, values) {
  const state = readState(recipe.name);
  const store = readItems(recipe.name);
  const g = effectiveGuardrails(recipe, state);
  const info = {
    action: 'pipeline-state', recipe: recipe.name, enabled: state.enabled,
    cursor: state.cursor, lastRun: state.lastRun, processed: (state.processed || []).length,
    pending: pendingItems(recipe, state, store.items).length, guardrails: g,
    runInProgress: !!state.runStartedAt
  };
  if (values.json) { output(info, JSON.stringify(info, null, 2)); return info; }
  output(info, prefix(
    `${recipe.name}: ${state.enabled ? 'enabled' : 'disabled'} · ${info.processed} processed · ` +
    `${info.pending} pending · max ${g.max_items}/run · ${g.draft_pr ? 'draft PR' : 'PR'}` +
    `${state.lastRun ? ' · last run ' + state.lastRun.slice(0, 16) : ''}`));
  return info;
}

function doToggle(recipe, enabled) {
  const state = readState(recipe.name);
  state.enabled = enabled;
  writeState(recipe.name, state);
  output({ action: 'pipeline-toggle', recipe: recipe.name, enabled },
    prefix(`Recipe '${recipe.name}' ${enabled ? 'enabled' : 'disabled'}.`));
  return { action: 'pipeline-toggle', recipe: recipe.name, enabled };
}

function doSet(recipe, values) {
  const state = readState(recipe.name);
  state.overrides = state.overrides || {};
  if (values['max-items'] != null) state.overrides.max_items = parseInt(values['max-items'], 10);
  if (values['draft-pr'] != null) state.overrides.draft_pr = values['draft-pr'] !== 'false';
  if (values.route != null) {
    try { state.overrides.routing = JSON.parse(values.route); }
    catch { error('--route must be a JSON object mapping route values to repo paths'); return { action: 'error', error: 'bad-route-json' }; }
  }
  writeState(recipe.name, state);
  const g = effectiveGuardrails(recipe, state);
  output({ action: 'pipeline-set', recipe: recipe.name, guardrails: g },
    prefix(`'${recipe.name}' guardrails: max ${g.max_items}/run · ${g.draft_pr ? 'draft PR' : 'PR'}.`));
  return { action: 'pipeline-set', recipe: recipe.name, guardrails: g };
}

/**
 * Emit the Claude Code routine spec (cron + prompt) to paste into /schedule.
 * Devcortex can't create routines itself — the routine is the clock, devcortex
 * is the engine it drives.
 */
function doInstall(recipe, values) {
  const cron = values.cron || (recipe.schedule && recipe.schedule.cron) || '0 */6 * * *';
  const routinePrompt = [
      `Run \`devcortex pipeline run ${recipe.name}\` and follow the emitted runbook EXACTLY.`,
      'Respect every guardrail: never exceed the per-run item cap, open DRAFT PRs only,',
      'never merge/squash/force-push, and stop if the runbook says stop or the budget',
      'ceiling is hit. At the end, report a short summary (processed / quarantined / PRs).'
    ].join(' ');

  const sessionNote = 'The routine runs headless on that cadence; its session holds the MCP\nconnections (Sentry/Jira/Atlassian) and git, and follows the runbook.';

  const guide = [
    `Recipe '${recipe.name}' is ${readState(recipe.name).enabled ? 'enabled' : 'DISABLED — run `devcortex pipeline enable ' + recipe.name + '` first'}.`,
    '',
    'To schedule it, create a Claude Code routine (via the /schedule skill) with:',
    '',
    `  cron:   ${cron}`,
    `  prompt: ${routinePrompt}`,
    '',
    sessionNote,
    'Kill-switch: `devcortex pipeline disable ' + recipe.name + '` (or config pipelines.enabled=false).'
  ].join('\n');

  const result = { action: 'pipeline-install', recipe: recipe.name, cron, routinePrompt };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  output(result, prefix(guide.split('\n').join('\n[devcortex] ')));
  return result;
}

/**
 * Runbook for a personal JOB: optional fetch (MCP) -> steps -> notify -> finish.
 * No routing, no repo, no PR.
 */
function buildJobRunbook(recipe) {
  const L = [];
  const name = recipe.name;
  L.push(`## Job: ${name}`);
  if (recipe.description) L.push(recipe.description);
  L.push('This is a personal recurring JOB - no repo, no PR. Do the steps, then finish.');
  L.push('');
  const src = recipe.source && recipe.source.type;
  let n = 1;
  if (src && src !== 'none' && src !== 'manual') {
    L.push(`### ${n}. Fetch`);
    L.push(`Pull inputs from the \`${src}\` source over MCP. Authenticate first if needed; if you`);
    L.push('cannot authenticate headless, record the failure (final step) and stop cleanly. Query:');
    L.push('```');
    L.push(recipe.source.query || '(no query)');
    L.push('```');
    L.push('Hold the results in this session - a job does not route or dedup items.');
    L.push('');
    n++;
  }
  L.push(`### ${n}. Steps`);
  for (const line of buildJobStepLines(recipe)) L.push(line);
  n++;
  L.push('');
  L.push(`### ${n}. Finish`);
  L.push(`Mark the run complete: \`devcortex pipeline record ${name} --cursor now\`, then report a one-line summary.`);
  L.push('');
  L.push('### Guardrails');
  L.push('- Personal automation: never open PRs, never push code, never modify repositories.');
  L.push('- If a required MCP connector is not authenticated, record the failure and stop.');
  return L.join('\n');
}

function buildJobStepLines(recipe) {
  const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
  if (!steps.length) return ['   (no steps defined)'];
  const name = recipe.name;
  return steps.map((raw, i) => {
    const s = String(raw).trim();
    const num = `   ${i + 1}.`;
    const m = s.match(/^(fetch|prompt|notify|mcp):\s*(.*)$/i);
    if (!m) return `${num} \`devcortex ${s}\``;
    const verb = m[1].toLowerCase();
    const body = m[2];
    if (verb === 'fetch') return `${num} Fetch: ${body} (call the relevant MCP connector; hold results in-session).`;
    if (verb === 'prompt') return `${num} ${body}`;
    if (verb === 'mcp') return `${num} Over MCP: ${body}`;
    return `${num} Notify: run \`devcortex alert --title "${name}" "${body.replace(/"/g, '\\"')}"\` (or send via the appropriate MCP).`;
  });
}

module.exports = {
  run, buildRunbook, buildStepLines, buildJobRunbook, buildJobStepLines,
  renderMermaid, renderAsciiTree, recipeCatalog, recipeForEditor
};
