'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Phase manifest cache.
 *
 * scanPlans() and parseWaves() previously re-read the FULL content of every
 * PLAN-*.md file on every command invocation just to discover wave numbers
 * and summary state. This module caches that parsed view in a per-phase
 * `.manifest.json`, keyed by a cheap signature of the phase directory's file
 * mtimes/sizes. When the signature matches, no PLAN bodies are read at all.
 *
 * Philosophy (mirrors ledger.cjs): this is an OPTIMIZATION, never a hard
 * dependency. Every function degrades to a live rebuild on any error and
 * never throws — a corrupt or unwritable cache must never break the pipeline.
 */

const MANIFEST_FILE = '.manifest.json';
const PLAN_RE = /^PLAN-(\d+)\.md$/i;
const SUMMARY_RE = /^SUMMARY-\d+\.md$/i;
const WAVE_STATUS_RE = /^wave-status-\d+\.json$/i;

/**
 * Compute a cheap, deterministic signature of the cache-relevant files in a
 * phase directory (PLAN/SUMMARY/wave-status). Uses stat only — no file reads —
 * so it is much cheaper than the parse it guards.
 * @param {string} phaseDir
 * @returns {string|null} signature, or null if the directory is unreadable
 */
function computeSignature(phaseDir) {
  let entries;
  try {
    entries = fs.readdirSync(phaseDir);
  } catch {
    return null;
  }
  const relevant = entries
    .filter(f => PLAN_RE.test(f) || SUMMARY_RE.test(f) || WAVE_STATUS_RE.test(f))
    .sort();
  const parts = [];
  for (const name of relevant) {
    try {
      const st = fs.statSync(path.join(phaseDir, name));
      parts.push(`${name}:${st.size}:${Math.round(st.mtimeMs)}`);
    } catch {
      // File vanished between readdir and stat — record its name so the
      // signature still changes versus a run where it existed.
      parts.push(`${name}:gone`);
    }
  }
  return parts.join('|');
}

/**
 * Does a SUMMARY have the Self-Check: PASSED marker? Single source of truth
 * for "a plan is genuinely complete" (matches wave-planner's prior inline rule).
 * @param {string} content
 * @returns {boolean}
 */
function hasSelfCheckPass(content) {
  return /self-check:\s*(?:pass|passed)(?:\s|$)/i.test(content);
}

/**
 * Locate the SUMMARY file for a plan number, tolerating padded/unpadded and
 * case variations that executor agents sometimes emit.
 * @param {string[]} files
 * @param {number} planNum
 * @returns {string|null}
 */
function findSummaryFileName(files, planNum) {
  const padded = padPhaseNumber(planNum);
  const paddedLower = `summary-${padded}.md`;
  const unpaddedLower = `summary-${planNum}.md`;
  return files.find(f => f === `SUMMARY-${padded}.md`) ||
         files.find(f => f === `SUMMARY-${planNum}.md`) ||
         files.find(f => f.toLowerCase() === paddedLower) ||
         files.find(f => f.toLowerCase() === unpaddedLower) ||
         null;
}

/**
 * Build a fresh manifest by reading PLAN bodies (the expensive path).
 * @param {string} phaseDir
 * @param {string} signature
 * @returns {{ signature: string, builtAt: string, plans: Array }}
 */
function buildManifest(phaseDir, signature) {
  let files = [];
  try {
    files = fs.readdirSync(phaseDir);
  } catch {
    return { signature: signature || '', builtAt: new Date().toISOString(), plans: [] };
  }

  const plans = [];
  for (const file of files) {
    const m = file.match(PLAN_RE);
    if (!m) continue;
    const num = parseInt(m[1], 10);

    let wave = 1;
    try {
      const content = fs.readFileSync(path.join(phaseDir, file), 'utf8');
      const waveMatch = content.match(/^wave:\s*(\d+)/m);
      if (waveMatch) wave = parseInt(waveMatch[1], 10);
    } catch {
      // Unreadable plan — keep default wave 1.
    }

    const summaryName = findSummaryFileName(files, num);
    let hasSummary = false;
    let summaryComplete = false;
    if (summaryName) {
      hasSummary = true;
      try {
        const sc = fs.readFileSync(path.join(phaseDir, summaryName), 'utf8');
        summaryComplete = hasSelfCheckPass(sc);
      } catch {
        summaryComplete = false;
      }
    }

    plans.push({
      num,
      file,
      path: path.join(phaseDir, file),
      wave,
      hasSummary,
      summaryComplete
    });
  }

  plans.sort((a, b) => a.num - b.num);
  return { signature, builtAt: new Date().toISOString(), plans };
}

/**
 * Write a manifest atomically (tmp + rename). Best-effort: a write failure is
 * swallowed — the in-memory manifest is still returned to the caller.
 * @param {string} phaseDir
 * @param {object} manifest
 */
function writeManifest(phaseDir, manifest) {
  const dest = path.join(phaseDir, MANIFEST_FILE);
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(manifest));
    fs.renameSync(tmp, dest);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

/**
 * Load the phase manifest, rebuilding (and rewriting) it only when the phase
 * directory signature has changed. Never throws.
 * @param {string} phaseDir
 * @returns {{ signature: string, builtAt: string, plans: Array }}
 */
function loadManifest(phaseDir) {
  const signature = computeSignature(phaseDir);
  if (signature === null) {
    return { signature: '', builtAt: new Date().toISOString(), plans: [] };
  }

  const manifestPath = path.join(phaseDir, MANIFEST_FILE);
  try {
    const cached = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (cached && cached.signature === signature && Array.isArray(cached.plans)) {
      return cached; // cache hit — no PLAN bodies read
    }
  } catch {
    // Missing/corrupt cache — fall through to rebuild.
  }

  const fresh = buildManifest(phaseDir, signature);
  writeManifest(phaseDir, fresh);
  return fresh;
}

/**
 * Cached plan list for a phase. Shape matches scanPlans()'s historical return
 * ({num, path, hasSummary}) plus wave + summaryComplete for wave planning.
 * @param {string} phaseDir
 * @returns {Array<{num:number, file:string, path:string, wave:number, hasSummary:boolean, summaryComplete:boolean}>}
 */
function getPhasePlans(phaseDir) {
  if (!phaseDir) return [];
  return loadManifest(phaseDir).plans;
}

module.exports = {
  computeSignature,
  hasSelfCheckPass,
  buildManifest,
  loadManifest,
  getPhasePlans,
  MANIFEST_FILE
};
