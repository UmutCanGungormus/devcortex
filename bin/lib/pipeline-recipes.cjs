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

/**
 * Validate a recipe object. @returns {{valid:boolean, errors:string[]}}
 */
function validateRecipe(recipe) {
  const errors = [];
  if (!recipe || typeof recipe !== 'object') return { valid: false, errors: ['recipe missing'] };
  if (!recipe.source || !recipe.source.type) errors.push('source.type required');
  if (!recipe.route || !recipe.route.by) errors.push('route.by required');
  if (!Array.isArray(recipe.perItem) || recipe.perItem.length === 0) errors.push('perItem must be a non-empty array');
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
