'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');
const { pipelinesDir, validateRecipe } = require('./pipeline-recipes.cjs');

// User recipe store — a SWAPPABLE persistence layer for author-created pipeline
// recipes. Recipes are small, hand-editable, git-friendly config, so they live
// as one JSON file per recipe at <pipelinesDir>/<slug>.recipe.json (NOT in the
// SQLite activity ledger, which is for high-write logs). Every disk access is
// kept inside this module so the backend can be swapped without touching the
// server or the editor. pipelinesDir() honors DEVCORTEX_LEDGER_DIR so tests can
// point at a temp dir instead of ~/.devcortex.

const RECIPE_SUFFIX = '.recipe.json';

/**
 * Turn any string into a safe, filesystem-friendly slug.
 * lowercase → non-alnum runs collapse to '-' → trim leading/trailing '-' →
 * cap at 80 chars → fall back to 'recipe' when nothing usable remains.
 * This is ALSO the path-traversal guard: the result can never contain '/', '\\'
 * or '..', so it is always safe to interpolate into a filename.
 * @param {string} s
 * @returns {string}
 */
function slugify(s) {
  const slug = String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/^-+|-+$/g, ''); // re-trim in case the 80-char cut left a dash
  return slug || 'recipe';
}

/** Absolute path to a recipe file for a (already-untrusted) name. */
function recipeFile(name) {
  return path.join(pipelinesDir(), `${slugify(name)}${RECIPE_SUFFIX}`);
}

/**
 * Normalize + validate + persist a user recipe.
 * Fills sensible defaults for every recipe-level field, stamps saved_at and
 * user:true, then runs validateRecipe. Throws an Error (with `.errors`) when the
 * normalized recipe is invalid. Writes atomically. Returns the normalized recipe.
 * @param {object} recipe
 * @returns {object} the normalized recipe that was written
 */
function saveRecipe(recipe) {
  if (!recipe || typeof recipe !== 'object') {
    const err = new Error('saveRecipe: recipe object required');
    err.errors = ['recipe object required'];
    throw err;
  }

  const title = (recipe.title || recipe.name || '').toString();
  const name = slugify(title || recipe.name);

  if (recipe.kind === 'job') {
    const jsrc = recipe.source && typeof recipe.source === 'object' ? recipe.source : {};
    const jjob = {
      name, title: title || name, kind: 'job',
      description: recipe.description || '',
      schedule: recipe.schedule && recipe.schedule.cron ? { cron: String(recipe.schedule.cron) } : {},
      source: jsrc.type ? { type: jsrc.type, query: jsrc.query || '' } : { type: 'none' },
      steps: Array.isArray(recipe.steps) ? recipe.steps.filter(s => typeof s === 'string') : [],
      nodes: Array.isArray(recipe.nodes) ? recipe.nodes : [],
      edges: Array.isArray(recipe.edges) ? recipe.edges : [],
      saved_at: new Date().toISOString(), user: true
    };
    const jv = validateRecipe(jjob);
    if (!jv.valid) { const err = new Error('invalid recipe: ' + jv.errors.join('; ')); err.errors = jv.errors; throw err; }
    fs.mkdirSync(pipelinesDir(), { recursive: true });
    atomicWriteSync(recipeFile(name), JSON.stringify(jjob, null, 2));
    return jjob;
  }
  const src = recipe.source && typeof recipe.source === 'object' ? recipe.source : {};

  const source = { type: src.type || 'manual', query: src.query || '' };
  const route = recipe.route && recipe.route.by ? { ...recipe.route } : { by: 'project' };
  const g = recipe.guardrails && typeof recipe.guardrails === 'object' ? recipe.guardrails : {};
  const guardrails = {
    max_items: typeof g.max_items === 'number' ? g.max_items : 3,
    draft_pr: typeof g.draft_pr === 'boolean' ? g.draft_pr : true
  };
  const dedup = recipe.dedup && recipe.dedup.key ? { ...recipe.dedup } : { key: 'id' };

  const normalized = {
    name,
    title: title || name,
    description: recipe.description || '',
    source,
    route,
    guardrails,
    dedup,
    nodes: Array.isArray(recipe.nodes) ? recipe.nodes : [],
    edges: Array.isArray(recipe.edges) ? recipe.edges : [],
    saved_at: new Date().toISOString(),
    user: true
  };
  // Preserve a legacy perItem list if provided and there is no node graph.
  if (Array.isArray(recipe.perItem) && recipe.perItem.length > 0 && normalized.nodes.length === 0) {
    normalized.perItem = recipe.perItem.slice();
  }

  const v = validateRecipe(normalized);
  if (!v.valid) {
    const err = new Error(`invalid recipe: ${v.errors.join('; ')}`);
    err.errors = v.errors;
    throw err;
  }

  fs.mkdirSync(pipelinesDir(), { recursive: true });
  atomicWriteSync(recipeFile(name), JSON.stringify(normalized, null, 2));
  return normalized;
}

/**
 * Scan the pipelines dir for saved user recipes. Best-effort: corrupt files are
 * skipped rather than thrown. @returns {object[]} full recipe objects
 */
function listSavedRecipes() {
  const dir = pipelinesDir();
  let names;
  try { names = fs.readdirSync(dir); }
  catch { return []; }
  const out = [];
  for (const file of names) {
    if (!file.endsWith(RECIPE_SUFFIX)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (data && typeof data === 'object') {
        if (!data.name) data.name = file.slice(0, -RECIPE_SUFFIX.length);
        out.push(data);
      }
    } catch { /* skip corrupt recipe file */ }
  }
  return out;
}

/**
 * Load one saved recipe by name (slugified first for safety).
 * @param {string} name
 * @returns {object|null}
 */
function loadSavedRecipe(name) {
  try {
    const data = JSON.parse(fs.readFileSync(recipeFile(name), 'utf8'));
    if (data && typeof data === 'object' && !data.name) data.name = slugify(name);
    return data;
  } catch {
    return null;
  }
}

/**
 * Delete a saved recipe by name. @returns {boolean} true if a file was removed.
 */
function deleteSavedRecipe(name) {
  const file = recipeFile(name);
  try {
    if (fs.existsSync(file)) { fs.unlinkSync(file); return true; }
  } catch { /* fall through */ }
  return false;
}

module.exports = {
  slugify,
  saveRecipe,
  listSavedRecipes,
  loadSavedRecipe,
  deleteSavedRecipe,
  recipeFile
};
