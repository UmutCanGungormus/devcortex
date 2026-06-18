'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');

/**
 * Parse ROADMAP.md from a .devcortex directory into a structured object.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {{ overview: string, phases: Array<{number: number, name: string, goal: string, dependsOn: number[], requirements: string[], plans: string, status: string}> }}
 */
function parseRoadmap(devcortexDir) {
  const mdPath = path.join(devcortexDir, 'ROADMAP.md');
  let content;
  try {
    content = fs.readFileSync(mdPath, 'utf8');
  } catch {
    return { overview: '', phases: [] };
  }

  // Extract overview: everything between first heading and first ## or ### Phase
  const overviewMatch = content.match(/^# .+\n([\s\S]*?)(?=\n## |\n### Phase )/m);
  const overview = overviewMatch ? overviewMatch[1].trim() : '';

  // Extract phases section: try multiple heading patterns
  // Supports: "## Phases", "## Milestone:", or fallback to whole content
  let phasesIdx = content.indexOf('## Phases');
  if (phasesIdx < 0) {
    // Try to find first ### Phase heading directly
    phasesIdx = content.search(/### Phase [\d.]+/);
  }
  const progressIdx = content.indexOf('\n## Progress');
  const summaryIdx = content.indexOf('\n## Phase Summary');
  const endIdx = progressIdx >= 0 ? progressIdx : (summaryIdx >= 0 ? summaryIdx : undefined);
  const phasesSection = phasesIdx >= 0
    ? content.slice(phasesIdx, endIdx)
    : content; // fallback: parse entire content for ### Phase patterns

  // Parse individual phases: ## Phase N: Name or ### Phase N: Name (both formats)
  const phaseRegex = /#{2,3} Phase ([\d.]+):?\s+(.+)\n([\s\S]*?)(?=\n#{2,3} Phase |\n## (?!Phase)|$)/g;
  const phases = [];
  let match;

  while ((match = phaseRegex.exec(phasesSection)) !== null) {
    const number = parseFloat(match[1]);
    const name = match[2].trim();
    const body = match[3];

    // Flexible matching: accept both "- **Goal:**" and "**Goal:**" formats
    const goalMatch = body.match(/-?\s*\*\*Goal:\*\*\s*(.+)/);
    const dependsMatch = body.match(/-?\s*\*\*Depends on:\*\*\s*(.+)/);
    const reqMatch = body.match(/-?\s*\*\*Requirements:\*\*\s*(.+)/);
    const plansMatch = body.match(/-?\s*\*\*Plans:\*\*\s*(.+)/);
    const statusMatch = body.match(/-?\s*\*\*Status:\*\*\s*(.+)/);

    const dependsStr = dependsMatch ? dependsMatch[1].trim() : 'None';
    const dependsOn = (!dependsStr || dependsStr === 'None' || dependsStr === 'none')
      ? []
      : dependsStr.split(',').map(s => parseFloat(s.trim())).filter(n => !isNaN(n));

    const reqStr = reqMatch ? reqMatch[1].trim() : '';
    const requirements = (!reqStr || reqStr === 'None' || reqStr === 'none')
      ? []
      : reqStr.split(',').map(s => s.trim()).filter(s => s.length > 0);

    phases.push({
      number,
      name,
      goal: goalMatch ? goalMatch[1].trim() : '',
      dependsOn,
      requirements,
      plans: plansMatch ? plansMatch[1].trim() : '',
      status: statusMatch ? statusMatch[1].trim() : 'Pending'
    });
  }

  // Sort numerically
  phases.sort((a, b) => a.number - b.number);

  return { overview, phases };
}

/**
 * Write a structured roadmap object back to ROADMAP.md.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {{ overview: string, phases: Array }} roadmapData - Structured roadmap
 */
function writeRoadmap(devcortexDir, roadmapData) {
  const lines = ['# Roadmap', '', roadmapData.overview, '', '## Phases', ''];

  for (const phase of roadmapData.phases) {
    lines.push(`### Phase ${formatPhaseNumber(phase.number)}: ${phase.name}`);
    lines.push('');
    lines.push(`- **Goal:** ${phase.goal}`);
    lines.push(`- **Depends on:** ${phase.dependsOn.length === 0 ? 'None' : phase.dependsOn.map(n => formatPhaseNumber(n)).join(', ')}`);
    lines.push(`- **Requirements:** ${phase.requirements.length === 0 ? 'None' : phase.requirements.join(', ')}`);
    if (phase.plans) {
      lines.push(`- **Plans:** ${phase.plans}`);
    }
    lines.push(`- **Status:** ${phase.status}`);
    lines.push('');
  }

  // Progress table
  lines.push('## Progress');
  lines.push('');
  lines.push('| Phase | Status | Plans |');
  lines.push('|-------|--------|-------|');
  for (const phase of roadmapData.phases) {
    lines.push(`| ${formatPhaseNumber(phase.number)} | ${phase.status} | ${phase.plans || '0/0'} |`);
  }
  lines.push('');

  const mdPath = path.join(devcortexDir, 'ROADMAP.md');
  atomicWriteSync(mdPath, lines.join('\n'));
}

/**
 * Format phase number: integers without decimal, decimals with one decimal place.
 * @param {number} n
 * @returns {string}
 */
function formatPhaseNumber(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Insert a new phase after a given phase number.
 * Assigns next decimal number (e.g., after 2 creates 2.1, if 2.1 exists creates 2.2).
 * @param {{ overview: string, phases: Array }} roadmapData
 * @param {number} afterNumber - Phase number to insert after
 * @param {{ name: string, goal: string, requirements?: string[], status?: string }} phaseDef
 * @returns {{ overview: string, phases: Array }}
 */
function insertPhase(roadmapData, afterNumber, phaseDef) {
  const base = Math.floor(afterNumber);

  // Find existing decimal phases for this base
  const existing = roadmapData.phases
    .filter(p => Math.floor(p.number) === base && p.number !== base)
    .map(p => p.number);

  // Calculate next decimal
  let nextDecimal;
  if (existing.length === 0) {
    nextDecimal = base + 0.1;
  } else {
    const maxExisting = Math.max(...existing);
    nextDecimal = Math.round((maxExisting + 0.1) * 10) / 10;
  }

  const newPhase = {
    number: nextDecimal,
    name: phaseDef.name,
    goal: phaseDef.goal,
    dependsOn: [afterNumber],
    requirements: phaseDef.requirements || [],
    plans: phaseDef.plans || '',
    status: phaseDef.status || 'Pending'
  };

  const phases = [...roadmapData.phases, newPhase];
  phases.sort((a, b) => a.number - b.number);

  return { overview: roadmapData.overview, phases };
}

/**
 * Remove a phase from the roadmap.
 * @param {{ overview: string, phases: Array }} roadmapData
 * @param {number} number - Phase number to remove
 * @returns {{ roadmap: { overview: string, phases: Array }, orphanedRequirements: string[] }}
 */
function removePhase(roadmapData, number) {
  const removed = roadmapData.phases.find(p => p.number === number);
  const orphanedRequirements = removed ? removed.requirements : [];

  const phases = roadmapData.phases
    .filter(p => p.number !== number)
    .map(p => {
      // Update depends_on: remove references to deleted phase
      const dependsOn = p.dependsOn.filter(d => d !== number);
      return { ...p, dependsOn };
    });

  return { roadmap: { overview: roadmapData.overview, phases }, orphanedRequirements };
}

/**
 * Reorder phases by providing the new order of original phase numbers.
 * Renumbers all phases sequentially and updates depends_on references.
 * @param {{ overview: string, phases: Array }} roadmapData
 * @param {number[]} newOrder - Array of original phase numbers in desired order
 * @returns {{ overview: string, phases: Array }}
 */
function reorderPhases(roadmapData, newOrder) {
  // Build mapping: old number -> new number (1-based sequential)
  const numberMap = {};
  for (let i = 0; i < newOrder.length; i++) {
    numberMap[newOrder[i]] = i + 1;
  }

  // Reorder and renumber
  const phases = newOrder.map((oldNum, i) => {
    const phase = roadmapData.phases.find(p => p.number === oldNum);
    if (!phase) return null;

    const dependsOn = phase.dependsOn
      .map(d => numberMap[d])
      .filter(d => d !== undefined);

    return {
      ...phase,
      number: i + 1,
      dependsOn
    };
  }).filter(Boolean);

  return { overview: roadmapData.overview, phases };
}

module.exports = {
  parseRoadmap,
  writeRoadmap,
  insertPhase,
  removePhase,
  reorderPhases
};
