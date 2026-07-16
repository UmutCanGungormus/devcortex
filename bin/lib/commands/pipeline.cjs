'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const {
  listRecipes, loadRecipe, validateRecipe,
  readState, writeState, readItems, writeItems,
  effectiveGuardrails, pendingItems
} = require('../pipeline-recipes.cjs');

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
  const recipe = loadRecipe(name);
  if (!recipe) {
    error(`Unknown recipe: '${name}'. Run 'devcortex pipeline list'.`);
    return { action: 'error', error: 'unknown-recipe' };
  }

  switch (sub) {
    case 'run': return doRun(recipe, values, opts);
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
  const rows = listRecipes().map(n => {
    const r = loadRecipe(n);
    const s = readState(n);
    return { name: n, description: r.description, enabled: s.enabled, source: r.source.type,
      processed: (s.processed || []).length, lastRun: s.lastRun };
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
  for (const step of recipe.perItem) {
    const cmd = step.startsWith('ship') && g.draft_pr && !/--draft/.test(step) ? `${step} --draft` : step;
    L.push(`   - \`devcortex ${cmd}\``);
  }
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
  const cron = values.cron || '0 */6 * * *'; // every 6 hours
  const routinePrompt = [
    `Run \`devcortex pipeline run ${recipe.name}\` and follow the emitted runbook EXACTLY.`,
    'Respect every guardrail: never exceed the per-run item cap, open DRAFT PRs only,',
    'never merge/squash/force-push, and stop if the runbook says stop or the budget',
    'ceiling is hit. At the end, report a short summary (processed / quarantined / PRs).'
  ].join(' ');

  const guide = [
    `Recipe '${recipe.name}' is ${readState(recipe.name).enabled ? 'enabled' : 'DISABLED — run `devcortex pipeline enable ' + recipe.name + '` first'}.`,
    '',
    'To schedule it, create a Claude Code routine (via the /schedule skill) with:',
    '',
    `  cron:   ${cron}`,
    `  prompt: ${routinePrompt}`,
    '',
    'The routine runs headless on that cadence; its session holds the MCP',
    'connections (Sentry/Jira/Atlassian) and git, and follows the runbook.',
    'Kill-switch: `devcortex pipeline disable ' + recipe.name + '` (or config pipelines.enabled=false).'
  ].join('\n');

  const result = { action: 'pipeline-install', recipe: recipe.name, cron, routinePrompt };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  output(result, prefix(guide.split('\n').join('\n[devcortex] ')));
  return result;
}

module.exports = { run, buildRunbook };
