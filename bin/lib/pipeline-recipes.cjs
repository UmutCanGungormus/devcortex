'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { atomicWriteSync } = require('./state.cjs');

// Autonomous pipeline recipes + cross-repo state.
//
// A pipeline pulls work items from a source (Sentry errors, Jira-assigned
// issues, ...), routes each item to the local repo it belongs to, then runs a
// fix→PR sequence there. Because a pipeline spans MANY repos, its state lives
// GLOBALLY (next to the ledger under ~/.devcortex/), not inside any one
// project's .devcortex/. Devcortex never touches the network: `pipeline run`
// emits a runbook that a Claude Code routine's session executes (the session
// holds the MCP connections + git), piping results back via `pipeline sync`
// and `pipeline record`.

/**
 * Built-in recipe catalog. Each recipe is source-agnostic data:
 *   source    : { type, query }   — what to ingest (session calls MCP with this)
 *   route     : { by }            — item field used to resolve the target repo
 *   perItem   : [commands]        — devcortex sequence run inside the routed repo
 *   guardrails: { max_items, draft_pr } — defaults (overridable per-recipe state)
 *   dedup     : { key }           — item field that is the stable dedup id
 */
const RECIPES = {
  'sentry-triage': {
    description: 'Pull unresolved Sentry errors, route each to its repo, fix and open a draft PR',
    source: { type: 'sentry', query: 'is:unresolved' },
    route: { by: 'project' },
    perItem: ['new-task --light --parallel', 'auto', 'ship --pr'],
    guardrails: { max_items: 3, draft_pr: true },
    dedup: { key: 'id' }
  },
  'jira-assigned': {
    description: 'Pull Jira issues assigned to me, route each to its repo, fix and open a draft PR',
    source: { type: 'jira-assigned', query: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC' },
    route: { by: 'projectKey' },
    perItem: ['new-task --light --parallel', 'auto', 'ship --pr'],
    guardrails: { max_items: 3, draft_pr: true },
    dedup: { key: 'key' }
  },
  // A graph-form recipe: high-severity Sentry errors get the full fix pipeline;
  // lower-severity ones are triaged only. `level` is an item field (STATIC
  // branch, resolved per item at compile time). The verify→ship edge is a
  // RUNTIME edge (only ship a PR when verify succeeded inside the session).
  'sentry-triage-graph': {
    description: 'Sentry errors: fix high-severity, triage the rest — branch on item severity',
    source: { type: 'sentry', query: 'is:unresolved' },
    route: { by: 'project' },
    guardrails: { max_items: 3, draft_pr: true },
    dedup: { key: 'id' },
    nodes: [
      { id: 'route', type: 'route' },
      { id: 'sev', type: 'branch', expr: "level == 'error' || level == 'fatal'" },
      { id: 'fix', type: 'step', cmd: 'new-task --light --parallel' },
      { id: 'auto', type: 'step', cmd: 'auto' },
      { id: 'verify', type: 'step', cmd: 'verify' },
      { id: 'ship', type: 'step', cmd: 'ship --pr' },
      { id: 'triage', type: 'step', cmd: 'quick "triage low-severity Sentry issue"' },
      { id: 'done', type: 'join' }
    ],
    edges: [
      { from: 'route', to: 'sev' },
      { from: 'sev', to: 'fix', when: true },
      { from: 'sev', to: 'triage', when: false },
      { from: 'fix', to: 'auto' },
      { from: 'auto', to: 'verify' },
      { from: 'verify', to: 'ship', when: 'on-success' },
      { from: 'ship', to: 'done' },
      { from: 'triage', to: 'done' }
    ]
  },

  'standup-plan': {
    kind: 'job',
    description: 'Pull overnight email + today calendar and draft a standup plan',
    schedule: { cron: '0 9 * * 1-5' },
    source: { type: 'email', query: 'unread mail since 17:00 yesterday, plus today calendar events' },
    steps: [
      'fetch: over the Microsoft 365 MCP, get unread mail since 17:00 yesterday and today calendar events',
      'prompt: summarize into a 3-bullet standup plan - Yesterday / Today / Blockers',
      'notify: your standup plan is ready - see the summary above'
    ]
  },
  'standup-alert': {
    kind: 'job',
    description: 'Alert me that daily standup is starting',
    schedule: { cron: '0 10 * * 1-5' },
    source: { type: 'none' },
    steps: ['notify: Daily standup is starting now']
  }
};

/** Global home for cross-repo pipeline state — mirrors ledger's ~/.devcortex. */
function pipelinesDir() {
  const base = process.env.DEVCORTEX_LEDGER_DIR || path.join(os.homedir(), '.devcortex');
  return path.join(base, 'pipelines');
}

function stateFile(name) { return path.join(pipelinesDir(), `${name}.json`); }
function itemsFile(name) { return path.join(pipelinesDir(), `${name}.items.json`); }

/** @returns {string[]} names of built-in recipes */
function listRecipes() { return Object.keys(RECIPES); }

/** @returns {object|null} recipe by name, or null if unknown */
function loadRecipe(name) {
  return RECIPES[name] ? { name, ...RECIPES[name] } : null;
}

/** Append graph-validation errors (if a node graph is present) into `errors`. */
function validateGraphInto(errors, recipe) {
  try {
    const { validateGraph } = require('./pipeline-graph.cjs');
    const gv = validateGraph({ nodes: recipe.nodes, edges: recipe.edges || [] });
    if (!gv.valid) for (const e of gv.errors) errors.push(`graph: ${e}`);
  } catch (e) { errors.push(`graph: ${e.message}`); }
}

/**
 * Validate a recipe object. @returns {{valid:boolean, errors:string[]}}
 */
function validateRecipe(recipe) {
  const errors = [];
  if (!recipe || typeof recipe !== 'object') return { valid: false, errors: ['recipe missing'] };

  if ((recipe.kind || 'pipeline') === 'job') {
    const hasSteps = Array.isArray(recipe.steps) && recipe.steps.length > 0;
    const hasNodes = Array.isArray(recipe.nodes) && recipe.nodes.length > 0;
    if (!hasSteps && !hasNodes) errors.push('a job needs a non-empty steps[] (or a node graph)');
    if (hasSteps && !recipe.steps.every(s => typeof s === 'string')) errors.push('job steps[] must be strings');
    if (hasNodes) {
      try {
        const { validateGraph } = require('./pipeline-graph.cjs');
        const gv = validateGraph({ nodes: recipe.nodes, edges: recipe.edges || [] });
        if (!gv.valid) for (const e of gv.errors) errors.push('graph: ' + e);
      } catch (e) { errors.push('graph: ' + e.message); }
    }
    return { valid: errors.length === 0, errors };
  }

  if (!recipe.source || !recipe.source.type) errors.push('source.type required');
  if (!recipe.route || !recipe.route.by) errors.push('route.by required');
  const hasPerItem = Array.isArray(recipe.perItem) && recipe.perItem.length > 0;
  const hasNodes = Array.isArray(recipe.nodes) && recipe.nodes.length > 0;
  if (!hasPerItem && !hasNodes) errors.push('perItem must be a non-empty array (or provide a node graph)');
  if (hasNodes) validateGraphInto(errors, recipe);
  if (!recipe.dedup || !recipe.dedup.key) errors.push('dedup.key required');
  return { valid: errors.length === 0, errors };
}

const DEFAULT_STATE = () => ({ enabled: false, cursor: null, processed: [], overrides: {}, lastRun: null, runs: [] });

/** Read a recipe's global state; returns a fresh default when absent/corrupt. */
function readState(name) {
  try {
    const data = JSON.parse(fs.readFileSync(stateFile(name), 'utf8'));
    return { ...DEFAULT_STATE(), ...data };
  } catch {
    return DEFAULT_STATE();
  }
}

/** Write a recipe's global state atomically. */
function writeState(name, state) {
  fs.mkdirSync(pipelinesDir(), { recursive: true });
  atomicWriteSync(stateFile(name), JSON.stringify(state, null, 2));
}

/** Read the ingested item store for a recipe. */
function readItems(name) {
  try {
    return JSON.parse(fs.readFileSync(itemsFile(name), 'utf8'));
  } catch {
    return { items: [], synced_at: null, query: null };
  }
}

/** Write the ingested item store (what the session pulled from the source). */
function writeItems(name, payload = {}) {
  fs.mkdirSync(pipelinesDir(), { recursive: true });
  const record = {
    synced_at: new Date().toISOString(),
    query: payload.query || null,
    count: Array.isArray(payload.items) ? payload.items.length : 0,
    items: Array.isArray(payload.items) ? payload.items.slice(0, 200) : []
  };
  atomicWriteSync(itemsFile(name), JSON.stringify(record, null, 2));
  return record;
}

/**
 * The effective guardrails = recipe defaults overlaid with per-recipe overrides.
 * @param {object} recipe
 * @param {object} state
 * @returns {{max_items:number, draft_pr:boolean}}
 */
function effectiveGuardrails(recipe, state) {
  const g = { max_items: 3, draft_pr: true, ...(recipe.guardrails || {}) };
  const o = (state && state.overrides) || {};
  if (typeof o.max_items === 'number') g.max_items = o.max_items;
  if (typeof o.draft_pr === 'boolean') g.draft_pr = o.draft_pr;
  return g;
}

/**
 * Compute the not-yet-processed items for a recipe, in ingest order.
 * Dedup is by the recipe's dedup key against state.processed.
 * @param {object} recipe
 * @param {object} state
 * @param {object[]} items - ingested items
 * @returns {object[]}
 */
function pendingItems(recipe, state, items) {
  const key = recipe.dedup.key;
  const done = new Set(state.processed || []);
  return (items || []).filter(it => {
    const id = it && it[key];
    return id != null && !done.has(String(id));
  });
}

module.exports = {
  RECIPES, pipelinesDir, stateFile, itemsFile,
  listRecipes, loadRecipe, validateRecipe,
  readState, writeState, readItems, writeItems,
  effectiveGuardrails, pendingItems
};
