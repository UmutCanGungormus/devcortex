'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { atomicWriteSync } = require('./state.cjs');

// Native, zero-dependency "second brain": devcortex's accumulated knowledge
// (session-memory decisions/entities/patterns, ADRs, phases) rendered as an
// Obsidian-compatible vault — plain folders + markdown with YAML frontmatter and
// [[wikilinks]]. Obsidian is an OPTIONAL viewer (graph/backlinks come for free);
// nothing here needs the app or any npm package — only node built-ins + fs.
//
// Safety: we stamp every note with `managed_by: devcortex` and refuse to
// overwrite any existing file that lacks that stamp, so a user's own notes in
// the vault are never clobbered.

const MANAGED_BY = 'devcortex';

function expandHome(p) {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

/**
 * Resolve the vault directory. Precedence: DEVCORTEX_BRAIN_DIR env >
 * brain.vault_path config > ~/devcortex-brain. The vault is global (spans repos).
 * @param {string} devcortexDir
 * @returns {string}
 */
function vaultPath(devcortexDir) {
  if (process.env.DEVCORTEX_BRAIN_DIR) return process.env.DEVCORTEX_BRAIN_DIR;
  try {
    const { getConfig } = require('./config.cjs');
    const p = getConfig(devcortexDir, 'brain.vault_path');
    if (p && String(p).trim()) return expandHome(String(p).trim());
  } catch { /* config optional */ }
  return path.join(os.homedir(), 'devcortex-brain');
}

/** Filesystem- and wikilink-safe slug (keeps it readable). */
function slugify(s) {
  return String(s || '')
    .replace(/[/\\]+/g, '-')
    .replace(/[^\w.\- ]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'untitled';
}

/** An Obsidian wikilink. `target` is a note basename (no .md, no path). */
function wikilink(target, alias) {
  return alias && alias !== target ? `[[${target}|${alias}]]` : `[[${target}]]`;
}

function fmScalar(v) {
  if (v == null) return "''";
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  return /^[\w.\-/ ]+$/.test(s) && !/^\s|\s$/.test(s) ? s : JSON.stringify(s);
}

/** Serialize a flat object to YAML frontmatter (arrays as inline lists). */
function serializeFrontmatter(fm) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(fm)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      lines.push(`${k}: [${v.map(x => fmScalar(x)).join(', ')}]`);
    } else {
      lines.push(`${k}: ${fmScalar(v)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

/** True if the file exists and carries our managed_by stamp. */
function isManaged(abs) {
  try {
    const head = fs.readFileSync(abs, 'utf8').slice(0, 500);
    return new RegExp(`^managed_by:\\s*["']?${MANAGED_BY}\\b`, 'm').test(head);
  } catch {
    return false;
  }
}

/**
 * Write a note under the vault. Refuses to overwrite an existing file that is
 * NOT managed by devcortex (protects the user's own notes).
 * @param {string} vault
 * @param {string} relPath - path relative to the vault (posix-ish)
 * @param {{ frontmatter?: object, body?: string }} note
 * @returns {{ written: boolean, path: string, skipped?: string }}
 */
function writeNote(vault, relPath, note = {}) {
  const abs = path.join(vault, relPath);
  if (fs.existsSync(abs) && !isManaged(abs)) {
    return { written: false, path: abs, skipped: 'unmanaged' };
  }
  const frontmatter = { managed_by: MANAGED_BY, ...(note.frontmatter || {}) };
  frontmatter.managed_by = MANAGED_BY; // never let a caller override the stamp
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  atomicWriteSync(abs, serializeFrontmatter(frontmatter) + '\n\n' + (note.body || '').trimEnd() + '\n');
  return { written: true, path: abs };
}

/** Build a Map-of-Content body: a heading + bulleted [[wikilinks]] per section. */
function buildMoc(sections) {
  const lines = [];
  for (const [heading, links] of Object.entries(sections)) {
    if (!links || links.length === 0) continue;
    lines.push(`## ${heading}`, '');
    for (const l of links) lines.push(`- ${l}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

module.exports = {
  MANAGED_BY, vaultPath, expandHome, slugify, wikilink,
  serializeFrontmatter, isManaged, writeNote, buildMoc
};
