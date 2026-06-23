'use strict';

const fs = require('node:fs');
const path = require('node:path');

// External task/design sources surfaced on the dashboard. The dashboard server
// is a tokenless Node process and CANNOT reach the claude.ai MCP servers — those
// live only inside a Claude Code session. So the data path is: a Claude session
// (driven by the devcortex:integrations skill, loopable via /loop) calls the
// Jira/Figma MCP, then pipes the result through `devcortex integrations sync`,
// which normalizes and writes a snapshot here. The collector reads these files;
// the UI renders them. No secrets and no network ever touch this module.
const SOURCES = ['jira', 'figma'];

// Per-source automation level (config: integrations.<source>.mode):
//   off     — source disabled, not synced, not shown
//   show    — pull + display only; taking work into the project is manual
//   suggest — display + per-item "Queue task" button (human approves each)
//   auto    — new items are auto-queued as devcortex tasks by the sync skill
const MODES = ['off', 'show', 'suggest', 'auto'];

function integrationsDir(devcortexDir) {
  return path.join(devcortexDir, 'integrations');
}

function sourceFile(devcortexDir, source) {
  return path.join(integrationsDir(devcortexDir), `${source}.json`);
}

/** Atomic write (tmp + rename) so a half-written snapshot is never observed. */
function atomicWrite(abs, str) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, str);
  fs.renameSync(tmp, abs);
}

function clip(v, n) {
  return v == null ? null : String(v).slice(0, n);
}

/**
 * Normalize one raw MCP item (Jira issue / Figma frame|comment) into the common
 * shape the dashboard renders. Returns null for items missing a stable id so
 * dedup/auto-queue keys stay reliable.
 */
function normalizeItem(source, item) {
  if (!item || typeof item !== 'object') return null;
  if (source === 'jira') {
    const key = item.key || item.id;
    if (!key) return null;
    return {
      id: String(key),
      key: String(key),
      title: clip(item.title || item.summary || '(no summary)', 300),
      status: clip(item.status, 60),
      statusCategory: clip((item.statusCategory || '').toLowerCase() || null, 30),
      assignee: clip(item.assignee, 80),
      priority: clip(item.priority, 30),
      url: clip(item.url, 500),
      updated: clip(item.updated, 40)
    };
  }
  if (source === 'figma') {
    const id = item.id || item.node_id || item.key;
    if (!id) return null;
    return {
      id: String(id),
      key: String(id),
      title: clip(item.title || item.name || item.message || '(untitled)', 300),
      status: clip(item.status, 60),
      statusCategory: null,
      assignee: clip(item.author || item.assignee, 80),
      priority: null,
      url: clip(item.url, 500),
      updated: clip(item.updated || item.created_at, 40)
    };
  }
  return null;
}

/**
 * Persist a synced snapshot for one source.
 * @param {object} payload - { items[], query?, mode?, error? }
 * @returns {object} the written record
 */
function writeSource(devcortexDir, source, payload = {}) {
  if (!SOURCES.includes(source)) throw new Error(`unknown source: ${source}`);
  const items = Array.isArray(payload.items)
    ? payload.items.map(i => normalizeItem(source, i)).filter(Boolean).slice(0, 200)
    : [];
  const record = {
    source,
    synced_at: new Date().toISOString(),
    mode: payload.mode || null,
    query: payload.query || null,
    error: payload.error ? String(payload.error).slice(0, 500) : null,
    count: items.length,
    items
  };
  atomicWrite(sourceFile(devcortexDir, source), JSON.stringify(record, null, 2));
  return record;
}

function readSource(devcortexDir, source) {
  try {
    return JSON.parse(fs.readFileSync(sourceFile(devcortexDir, source), 'utf8'));
  } catch {
    return null;
  }
}

/** Read a source's configured mode from project state; tolerate any failure. */
function configuredMode(devcortexDir, source) {
  try {
    const { getConfig } = require('./config.cjs');
    const m = getConfig(devcortexDir, `integrations.${source}.mode`);
    return MODES.includes(m) ? m : null;
  } catch {
    return null;
  }
}

/**
 * Build the integrations slice of the dashboard snapshot. Always returns an
 * entry per known source so the UI can render a stable set of panels. The
 * effective `mode` prefers the configured value (so an enabled-but-unsynced
 * source still surfaces a panel) and falls back to the last synced mode.
 */
function readIntegrations(devcortexDir) {
  const sources = SOURCES.map(s => {
    const rec = readSource(devcortexDir, s);
    const mode = configuredMode(devcortexDir, s) || (rec && rec.mode) || null;
    const enabled = !!mode && mode !== 'off';
    if (!rec) return { source: s, synced_at: null, mode, enabled, error: null, count: 0, items: [] };
    return {
      source: s,
      synced_at: rec.synced_at || null,
      mode,
      enabled,
      error: rec.error || null,
      count: rec.count || (rec.items ? rec.items.length : 0),
      items: (rec.items || []).slice(0, 50)
    };
  });
  // Show the panel once a source is either enabled (mode != off) or has synced.
  const anyConfigured = sources.some(s => s.enabled || s.synced_at);
  return { sources, anyConfigured };
}

module.exports = {
  SOURCES,
  MODES,
  integrationsDir,
  sourceFile,
  normalizeItem,
  writeSource,
  readSource,
  readIntegrations
};
