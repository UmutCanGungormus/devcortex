'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');

/**
 * Get the next available ADR ID by scanning existing ADR files.
 * @param {string} adrsDir - Path to .devcortex/adrs/ directory
 * @returns {number} Next available ID (1 if empty or dir missing)
 */
function getNextId(adrsDir) {
  if (!fs.existsSync(adrsDir)) return 1;

  const files = fs.readdirSync(adrsDir).filter(f => /^ADR-\d+\.md$/.test(f));
  if (files.length === 0) return 1;

  const ids = files.map(f => { const m = f.match(/ADR-(\d+)\.md/); return m ? parseInt(m[1], 10) : 0; });
  return Math.max(...ids) + 1;
}

/**
 * Create a new Architecture Decision Record.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} options
 * @param {string} options.title - ADR title
 * @param {string} options.context - Why this decision came up
 * @param {string} options.decision - What was chosen
 * @param {string} options.alternatives - What was rejected
 * @param {string} options.consequences - Impact of the decision
 * @param {string} options.phase - Phase number
 * @param {string} options.plan - Plan number
 * @param {string} [options.deciders] - Who made the decision
 * @returns {{ id: string, path: string }}
 */
function createADR(devcortexDir, options) {
  const adrsDir = path.join(devcortexDir, 'adrs');
  fs.mkdirSync(adrsDir, { recursive: true });

  const nextId = getNextId(adrsDir);
  const paddedId = String(nextId).padStart(3, '0');
  const adrId = `ADR-${paddedId}`;
  const filePath = path.join(adrsDir, `${adrId}.md`);
  const date = new Date().toISOString().slice(0, 10);

  const content = [
    '---',
    `id: ${nextId}`,
    `date: "${date}"`,
    'status: proposed',
    `phase: "${options.phase}"`,
    `plan: "${options.plan}"`,
    `deciders: "${options.deciders || 'unknown'}"`,
    'supersedes: null',
    'superseded_by: null',
    '---',
    '',
    `# ${adrId}: ${options.title}`,
    '',
    '## Context',
    '',
    options.context || '',
    '',
    '## Decision',
    '',
    options.decision || '',
    '',
    '## Alternatives',
    '',
    options.alternatives || '',
    '',
    '## Consequences',
    '',
    options.consequences || '',
    ''
  ].join('\n');

  atomicWriteSync(filePath, content);

  return { id: adrId, path: filePath };
}

/**
 * Parse YAML-ish frontmatter from ADR file content.
 * @param {string} content - File content
 * @returns {object} Parsed frontmatter fields
 */
function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};

  const fm = {};
  for (const line of match[1].split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let value = line.slice(colonIdx + 1).trim();
    // Remove quotes (preserve as string if originally quoted)
    let wasQuoted = false;
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
      wasQuoted = true;
    }
    if (value === 'null') value = null;
    else if (!wasQuoted && /^\d+$/.test(value)) value = parseInt(value, 10);
    fm[key] = value;
  }
  return fm;
}

/**
 * Extract title from first # heading in ADR content.
 * @param {string} content - File content
 * @returns {string} Title
 */
function extractTitle(content) {
  const match = content.match(/^#\s+(.+)$/m);
  return match ? match[1] : 'Untitled';
}

/**
 * List all ADRs, optionally filtered by phase.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} [options]
 * @param {string} [options.phase] - Filter by phase
 * @returns {Array<{id: number, date: string, status: string, title: string, path: string}>}
 */
function listADRs(devcortexDir, options) {
  const adrsDir = path.join(devcortexDir, 'adrs');
  if (!fs.existsSync(adrsDir)) return [];

  const files = fs.readdirSync(adrsDir).filter(f => /^ADR-\d+\.md$/.test(f));
  if (files.length === 0) return [];

  const adrs = files.map(f => {
    const filePath = path.join(adrsDir, f);
    const content = fs.readFileSync(filePath, 'utf8');
    const fm = parseFrontmatter(content);
    return {
      id: fm.id || (f.match(/ADR-(\d+)\.md/) ? parseInt(f.match(/ADR-(\d+)\.md/)[1], 10) : 0),
      date: fm.date || '',
      status: fm.status || 'unknown',
      title: extractTitle(content),
      phase: fm.phase || '',
      path: filePath
    };
  });

  // Sort by ID ascending
  adrs.sort((a, b) => a.id - b.id);

  // Filter by phase if provided
  if (options && options.phase) {
    return adrs.filter(a => String(a.phase) === String(options.phase));
  }

  return adrs;
}

/**
 * Search ADRs by keyword (case-insensitive).
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {string} keyword - Search term
 * @returns {Array<{id: number, date: string, status: string, title: string, path: string}>}
 */
function searchADRs(devcortexDir, keyword) {
  const adrsDir = path.join(devcortexDir, 'adrs');
  if (!fs.existsSync(adrsDir)) return [];

  const files = fs.readdirSync(adrsDir).filter(f => /^ADR-\d+\.md$/.test(f));
  const lowerKeyword = keyword.toLowerCase();

  const results = [];
  for (const f of files) {
    const filePath = path.join(adrsDir, f);
    const content = fs.readFileSync(filePath, 'utf8');
    if (content.toLowerCase().includes(lowerKeyword)) {
      const fm = parseFrontmatter(content);
      results.push({
        id: fm.id || (f.match(/ADR-(\d+)\.md/) ? parseInt(f.match(/ADR-(\d+)\.md/)[1], 10) : 0),
        date: fm.date || '',
        status: fm.status || 'unknown',
        title: extractTitle(content),
        phase: fm.phase || '',
        path: filePath
      });
    }
  }

  results.sort((a, b) => a.id - b.id);
  return results;
}

/**
 * Update the status of an existing ADR.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} adrId - ADR numeric ID
 * @param {string} newStatus - New status (proposed, accepted, deprecated, superseded)
 * @param {object} [opts]
 * @param {number} [opts.superseded_by] - ID of superseding ADR (when status is 'superseded')
 * @param {number} [opts.supersedes] - ID of superseded ADR (when this is the new ADR)
 */
function updateADRStatus(devcortexDir, adrId, newStatus, opts) {
  const adrsDir = path.join(devcortexDir, 'adrs');
  const paddedId = String(adrId).padStart(3, '0');
  const filePath = path.join(adrsDir, `ADR-${paddedId}.md`);

  if (!fs.existsSync(filePath)) {
    throw new Error(`ADR-${paddedId} not found`);
  }

  let content = fs.readFileSync(filePath, 'utf8');

  // Update status
  content = content.replace(/^status:\s*.+$/m, `status: ${newStatus}`);

  // Update superseded_by if provided
  if (opts && opts.superseded_by != null) {
    content = content.replace(/^superseded_by:\s*.+$/m, `superseded_by: ${opts.superseded_by}`);
  }

  // Update supersedes if provided
  if (opts && opts.supersedes != null) {
    content = content.replace(/^supersedes:\s*.+$/m, `supersedes: ${opts.supersedes}`);
  }

  atomicWriteSync(filePath, content);
}

/**
 * ADR-worthy detection keywords.
 */
const ADR_KEYWORDS = [
  'chose',
  'decided to use',
  'instead of',
  'alternative was',
  'trade-off',
  'trade off',
  'because of',
  'rejected approach'
];

/**
 * ADR-worthy context indicators.
 */
const ADR_CONTEXTS = [
  'dependency',
  'dependencies',
  'pattern',
  'architecture',
  'architectural',
  'api contract',
  'module structure',
  'performance',
  'simplicity'
];

/**
 * Check if text contains an ADR-worthy decision.
 * Requires BOTH a keyword match AND a context indicator match.
 * @param {string} text - Text to check
 * @returns {boolean}
 */
function isADRWorthy(text) {
  if (!text) return false;
  const lower = text.toLowerCase();

  const hasKeyword = ADR_KEYWORDS.some(kw => lower.includes(kw));
  const hasContext = ADR_CONTEXTS.some(ctx => lower.includes(ctx));

  return hasKeyword && hasContext;
}

module.exports = {
  getNextId,
  createADR,
  listADRs,
  searchADRs,
  updateADRStatus,
  isADRWorthy
};
