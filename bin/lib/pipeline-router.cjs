'use strict';

const path = require('node:path');

// Resolve which LOCAL repo a work item belongs to — the "bağlı olduğu projeyi
// bul" step. An item carries a routing value (e.g. a Jira project key or a
// Sentry project slug) in the field named by recipe.route.by. We map that value
// to a repo path via, in order:
//   1. an explicit routing map (recipe/state override): { "<value>": "<repoPath>" }
//   2. auto-match against repos the ledger has already seen (exact basename,
//      then fuzzy substring).
// No match → null, and the caller quarantines the item (never a silent guess).

/**
 * @param {object} item - a normalized work item
 * @param {object} route - recipe.route, e.g. { by: 'projectKey', map?: {...} }
 * @param {object} [opts] - { routing?: {value->repo}, knownProjects?: string[] }
 * @returns {string|null} repo path or null when unresolved
 */
function resolveRepo(item, route, opts = {}) {
  if (!item || !route || !route.by) return null;
  const val = item[route.by];
  if (val == null || val === '') return null;
  const key = String(val).toLowerCase();

  // 1. Explicit routing map wins (case-insensitive on the value).
  const map = opts.routing || route.map || {};
  for (const [k, repo] of Object.entries(map)) {
    if (String(k).toLowerCase() === key && repo) return repo;
  }

  // 2. Auto-match against known repos (ledger-seen project paths).
  const known = Array.isArray(opts.knownProjects) ? opts.knownProjects : knownProjectPaths();
  const exact = known.find(p => path.basename(p).toLowerCase() === key);
  if (exact) return exact;
  const fuzzy = known.find(p => {
    const b = path.basename(p).toLowerCase();
    return b.includes(key) || key.includes(b);
  });
  return fuzzy || null;
}

/** Repo paths the ledger has recorded activity for — best-effort seed list. */
function knownProjectPaths() {
  try {
    const { openLedger } = require('./ledger.cjs');
    const l = openLedger();
    const rows = typeof l.projects === 'function' ? l.projects() : [];
    l.close();
    return rows.map(r => r.project).filter(Boolean);
  } catch {
    return [];
  }
}

module.exports = { resolveRepo, knownProjectPaths };
