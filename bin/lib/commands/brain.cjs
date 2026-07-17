'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const { readState } = require('../state.cjs');
const { readMemory } = require('../session-memory.cjs');
const { listADRs } = require('../adr.cjs');
const { vaultPath, slugify, wikilink, writeNote, buildMoc } = require('../brain.cjs');

// `devcortex brain` — render this project's accumulated knowledge into an
// Obsidian-compatible vault (folders + [[wikilinks]] + frontmatter). Open the
// vault folder in Obsidian to see the graph/backlinks. Zero-dependency: only fs.

const USAGE = [
  'Usage: devcortex brain <sync|journal|path|open> [options]',
  '',
  '  sync                 Export this project\'s memory/ADRs/phases into the vault',
  '  journal [--weekly]   Write a dated dev-journal note from the ledger + git',
  '  path [--set <p>]     Show or set the vault path (config brain.vault_path)',
  '  open                 Print the vault path to open in Obsidian'
].join('\n');

async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const sub = args[0];
  if (!sub || sub === '--help' || sub === 'help') {
    output({ action: 'brain-help', usage: USAGE }, prefix(USAGE));
    return { action: 'brain-help' };
  }

  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      set: { type: 'string' },
      weekly: { type: 'boolean', default: false },
      date: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false, allowPositionals: true
  });

  switch (sub) {
    case 'sync': return doSync(devcortexDir, values);
    case 'journal': return doJournal(devcortexDir, values);
    case 'path': return doPath(devcortexDir, values);
    case 'open': return doOpen(devcortexDir, values);
    default:
      error(`Unknown brain subcommand: '${sub}'`);
      output({ action: 'brain-help', usage: USAGE }, prefix(USAGE));
      return { action: 'error', error: 'unknown-subcommand' };
  }
}

/** Basename helpers — project-scoped so wikilinks stay unambiguous across repos. */
function decName(proj, id) { return `${proj}-${id}`; }              // proj-DEC-1
function adrName(proj, id) { return `${proj}-ADR-${pad(id)}`; }
function phaseName(proj, n) { return `${proj}-Phase-${pad(n)}`; }
function entName(proj, slug) { return `${proj}-${slug}`; }
function patternsName(proj) { return `${proj}-Patterns`; }
function pad(n) { return String(n).padStart(2, '0'); }

function doSync(devcortexDir, values) {
  const state = readState(devcortexDir);
  if (!state || !state.project || !state.project.name) {
    error('No initialized project here. Run this inside a devcortex project.');
    return { action: 'error', error: 'no-project' };
  }
  const projName = state.project.name;
  const proj = slugify(projName);
  const vault = vaultPath(devcortexDir);
  const base = `Projects/${proj}`;
  const now = new Date().toISOString().slice(0, 10);
  const counts = { decisions: 0, entities: 0, patterns: 0, adrs: 0, phases: 0, skipped: 0 };
  const moc = { Phases: [], Decisions: [], ADRs: [], Entities: [], Patterns: [] };
  const track = r => { if (r.written) return true; if (r.skipped) counts.skipped++; return false; };

  const memory = readMemory(devcortexDir);
  const phases = (state.phase && Array.isArray(state.phase.phases)) ? state.phase.phases : [];

  // --- Phases ---
  for (const p of phases) {
    const nm = phaseName(proj, p.number);
    const body = [
      `# Phase ${p.number}: ${p.name || ''}`.trimEnd(), '',
      `**Status:** ${p.status || 'unknown'}`,
      p.goal ? `\n**Goal:** ${p.goal}` : '',
      Array.isArray(p.requirements) && p.requirements.length ? `\n**Requirements:** ${p.requirements.join(', ')}` : '',
      `\n\nProject: ${wikilink(proj, projName)}`
    ].filter(Boolean).join('\n');
    if (track(writeNote(vault, `${base}/Phases/${nm}.md`, {
      frontmatter: { type: 'phase', project: proj, phase: p.number, status: p.status || 'unknown', tags: ['devcortex/phase'] },
      body
    }))) { counts.phases++; moc.Phases.push(wikilink(nm, `Phase ${p.number}: ${p.name || ''}`.trim())); }
  }

  // --- Decisions ---
  for (const d of (memory.decisions || [])) {
    const nm = decName(proj, d.id);
    const phaseLink = d.phase != null ? `\n\n**Phase:** ${wikilink(phaseName(proj, d.phase))}` : '';
    const body = [
      `# ${d.id}: ${d.decision}`, '',
      d.context ? `**Context:** ${d.context}` : '',
      d.rationale ? `\n**Rationale:** ${d.rationale}` : '',
      phaseLink,
      `\n\nProject: ${wikilink(proj, projName)}`
    ].filter(Boolean).join('\n');
    if (track(writeNote(vault, `${base}/Decisions/${nm}.md`, {
      frontmatter: { type: 'decision', project: proj, id: d.id, created: (d.timestamp || '').slice(0, 10) || undefined, tags: ['devcortex/decision'] },
      body
    }))) { counts.decisions++; moc.Decisions.push(wikilink(nm, `${d.id}: ${d.decision}`)); }
  }

  // --- Entities ---
  for (const e of (memory.entities || [])) {
    const nm = entName(proj, slugify(`${e.name}`));
    const body = [
      `# ${e.name}`, '',
      `**Type:** ${e.type || 'unknown'}`,
      e.location ? `\n**Location:** \`${e.location}\`` : '',
      e.description ? `\n\n${e.description}` : '',
      `\n\nProject: ${wikilink(proj, projName)}`
    ].filter(Boolean).join('\n');
    if (track(writeNote(vault, `${base}/Entities/${nm}.md`, {
      frontmatter: { type: 'entity', project: proj, entity_type: e.type || 'unknown', tags: ['devcortex/entity'] },
      body
    }))) { counts.entities++; moc.Entities.push(wikilink(nm, e.name)); }
  }

  // --- Patterns (single note) ---
  if ((memory.patterns || []).length) {
    const nm = patternsName(proj);
    const body = [`# ${projName} — Patterns`, '', ...memory.patterns.map(p => `- ${p.pattern || p.description || ''}`),
      `\n\nProject: ${wikilink(proj, projName)}`].join('\n');
    if (track(writeNote(vault, `${base}/${nm}.md`, {
      frontmatter: { type: 'patterns', project: proj, tags: ['devcortex/pattern'] }, body
    }))) { counts.patterns = memory.patterns.length; moc.Patterns.push(wikilink(nm, `${projName} — Patterns`)); }
  }

  // --- ADRs (copy body from the project's ADR files) ---
  for (const a of listADRs(devcortexDir)) {
    const nm = adrName(proj, a.id);
    let src = '';
    try { src = fs.readFileSync(a.path, 'utf8').replace(/^---[\s\S]*?---\s*/, '').trim(); } catch { /* skip body */ }
    const body = [
      `# ADR-${pad(a.id)}: ${a.title || ''}`.trimEnd(), '',
      `**Status:** ${a.status || 'unknown'}${a.phase ? ` · Phase ${a.phase}` : ''}`,
      src ? `\n\n${src}` : '',
      `\n\nProject: ${wikilink(proj, projName)}`
    ].filter(Boolean).join('\n');
    if (track(writeNote(vault, `${base}/ADRs/${nm}.md`, {
      frontmatter: { type: 'adr', project: proj, id: a.id, status: a.status || 'unknown', created: a.date || undefined, tags: ['devcortex/adr'] },
      body
    }))) { counts.adrs++; moc.ADRs.push(wikilink(nm, `ADR-${pad(a.id)}: ${a.title || ''}`.trim())); }
  }

  // --- Project MOC ---
  writeNote(vault, `${base}.md`, {
    frontmatter: { type: 'project-moc', project: proj, updated: now, tags: ['devcortex/project'] },
    body: [`# ${projName}`, '', `_devcortex knowledge map. Synced ${now}._`, '', buildMoc(moc)].join('\n')
  });

  // --- Home MOC (aggregate every project MOC in the vault) ---
  rebuildHome(vault, now);

  const result = { action: 'brain-sync', project: proj, vault, counts };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  output(result, prefix(
    `Synced '${projName}' → ${vault}\n[devcortex] ` +
    `${counts.phases} phases · ${counts.decisions} decisions · ${counts.adrs} ADRs · ` +
    `${counts.entities} entities · ${counts.patterns} patterns` +
    (counts.skipped ? ` · ${counts.skipped} skipped (unmanaged)` : '') +
    `\n[devcortex] Open ${vault} in Obsidian to browse the graph.`));
  return result;
}

/** Rebuild Home.md by scanning managed project MOCs under Projects/. */
function rebuildHome(vault, now) {
  const projectsDir = path.join(vault, 'Projects');
  const links = [];
  try {
    for (const f of fs.readdirSync(projectsDir)) {
      if (!f.endsWith('.md')) continue;
      links.push(wikilink(f.slice(0, -3)));
    }
  } catch { /* none yet */ }
  links.sort();
  writeNote(vault, 'Home.md', {
    frontmatter: { type: 'home', updated: now, tags: ['devcortex/home'] },
    body: ['# devcortex brain', '', '_Engineering knowledge across all projects, synced by devcortex._', '',
      buildMoc({ Projects: links })].join('\n')
  });
}

function doJournal(devcortexDir, values) {
  const state = readState(devcortexDir);
  if (!state || !state.project || !state.project.name) {
    error('No initialized project here. Run this inside a devcortex project.');
    return { action: 'error', error: 'no-project' };
  }
  const projName = state.project.name;
  const proj = slugify(projName);
  const vault = vaultPath(devcortexDir);
  const projectRoot = path.dirname(devcortexDir);
  const day = (values.date && /^\d{4}-\d{2}-\d{2}$/.test(values.date))
    ? values.date : new Date().toISOString().slice(0, 10);
  const weekly = !!values.weekly;
  // Weekly = the 7-day window ending on `day`.
  const since = weekly ? isoMinusDays(day, 6) : day;

  // Ledger activity in range for this project.
  let events = [];
  try {
    const { openLedger } = require('../ledger.cjs');
    const l = openLedger();
    events = (l.recent(projectRoot, 500) || []).filter(e => {
      const d = (e.ts || '').slice(0, 10);
      return d >= since && d <= day;
    });
    l.close();
  } catch { /* ledger optional */ }

  // Git commits in range.
  const commits = gitCommits(projectRoot, since, day);

  const decisions = events.filter(e => /decision|adr/i.test(`${e.step} ${e.action}`));
  const failures = events.filter(e => /fail|error/i.test(String(e.status)));
  const steps = events.filter(e => e.step).map(e => `${(e.ts || '').slice(11, 16)} ${e.agent || ''} · ${e.step}${e.action ? ' — ' + e.action : ''}`.trim());

  const title = weekly ? `${projName} — Week ending ${day}` : `${projName} — ${day}`;
  const body = [
    `# ${title}`, '',
    `Project: ${wikilink(proj, projName)}`, '',
    section('Commits', commits.map(c => `- \`${c.hash}\` ${c.subject}`)),
    section('Activity', steps.map(s => `- ${s}`)),
    section('Decisions / ADRs', decisions.map(e => `- ${e.summary || e.action || e.step}`)),
    section('Open failures', failures.map(e => `- ${e.step || e.action}: ${e.summary || ''}`.trim()))
  ].filter(Boolean).join('\n');

  const rel = weekly
    ? `Journal/${proj}-week-${day}.md`
    : `Journal/${proj}-${day}.md`;
  const r = writeNote(vault, rel, {
    frontmatter: { type: weekly ? 'weekly' : 'daily', project: proj, date: day, tags: [weekly ? 'devcortex/weekly' : 'devcortex/daily'] },
    body
  });

  const result = { action: 'brain-journal', project: proj, date: day, weekly, vault, path: r.path,
    commits: commits.length, activity: events.length, written: r.written };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  if (!r.written) { error(`Refused to overwrite an unmanaged note at ${r.path}`); return { ...result, action: 'error', error: 'unmanaged' }; }
  output(result, prefix(
    `Journal ${weekly ? '(weekly) ' : ''}for ${day}: ${commits.length} commit(s), ${events.length} ledger event(s) → ${r.path}`));
  return result;
}

function section(heading, lines) {
  return lines && lines.length ? `## ${heading}\n\n${lines.join('\n')}\n` : '';
}

function isoMinusDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function gitCommits(projectRoot, since, until) {
  try {
    const { execFileSync } = require('node:child_process');
    const out = execFileSync('git', ['-C', projectRoot, 'log',
      `--since=${since} 00:00`, `--until=${until} 23:59:59`, '--pretty=format:%h\t%s'],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return out.split('\n').filter(Boolean).map(line => {
      const [hash, ...rest] = line.split('\t');
      return { hash, subject: rest.join('\t') };
    });
  } catch { return []; }
}

function doPath(devcortexDir, values) {
  if (values.set != null) {
    try {
      const { setConfig } = require('../config.cjs');
      setConfig(devcortexDir, 'brain.vault_path', values.set);
    } catch (e) { error(`Could not set brain.vault_path: ${e.message}`); return { action: 'error', error: 'set-failed' }; }
  }
  const vault = vaultPath(devcortexDir);
  output({ action: 'brain-path', vault }, prefix(vault));
  return { action: 'brain-path', vault };
}

function doOpen(devcortexDir) {
  const vault = vaultPath(devcortexDir);
  output({ action: 'brain-open', vault },
    prefix(`Vault: ${vault}\n[devcortex] Open this folder as a vault in Obsidian (Open folder as vault).`));
  return { action: 'brain-open', vault };
}

module.exports = { run };
