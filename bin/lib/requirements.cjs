'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');

/**
 * Parse REQUIREMENTS.md from a directory into structured data.
 * @param {string} devcortexDir - Path to directory containing REQUIREMENTS.md
 * @returns {{ requirements: Array<{id: string, completed: boolean, description: string}>, traceability: Array<{id: string, phase: string, status: string}> }}
 */
function parseRequirements(devcortexDir) {
  const mdPath = path.join(devcortexDir, 'REQUIREMENTS.md');

  if (!fs.existsSync(mdPath)) {
    return { requirements: [], traceability: [] };
  }

  let content;
  try {
    content = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return { requirements: [], traceability: [] };
  }

  // Parse checkbox items: - [x] **ID**: Description or - [ ] **ID**: Description
  const requirements = [];
  const checkboxRegex = /^- \[([ x])\] \*\*(\S+)\*\*:?\s*(.+)$/gm;
  let match;

  while ((match = checkboxRegex.exec(content)) !== null) {
    requirements.push({
      id: match[2],
      completed: match[1] === 'x',
      description: match[3].trim()
    });
  }

  // Parse traceability table
  const traceability = [];
  const traceIdx = content.indexOf('## Traceability');
  if (traceIdx >= 0) {
    const traceSection = content.slice(traceIdx);
    const lines = traceSection.split('\n');

    for (const line of lines) {
      // Skip header row and separator row
      if (!line.startsWith('|') || line.includes('---') || line.includes('Requirement')) {
        continue;
      }
      const cells = line.split('|').map(c => c.trim()).filter(c => c.length > 0);
      if (cells.length >= 4) {
        // 4-column format: Requirement | Category | Priority | Source (from requirements-generator)
        // Map to: id, category, priority, source — also extract phase from category if present
        traceability.push({
          id: cells[0],
          category: cells[1],
          priority: cells[2],
          source: cells[3],
          phase: cells[1], // category can double as phase context
          status: 'Pending'
        });
      } else if (cells.length >= 3) {
        // 3-column format: Requirement | Phase | Status (legacy)
        traceability.push({
          id: cells[0],
          phase: cells[1],
          status: cells[2]
        });
      }
    }
  }

  return { requirements, traceability };
}

/**
 * Toggle a requirement's checkbox status.
 * @param {string} devcortexDir - Path to directory containing REQUIREMENTS.md
 * @param {string} reqId - Requirement ID (e.g., 'FOUND-01')
 * @param {boolean} completed - true for [x], false for [ ]
 */
function updateStatus(devcortexDir, reqId, completed) {
  const mdPath = path.join(devcortexDir, 'REQUIREMENTS.md');
  if (!fs.existsSync(mdPath)) return;
  let content = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');

  const oldChecked = `- [x] **${reqId}**`;
  const oldUnchecked = `- [ ] **${reqId}**`;
  const newMark = completed ? '- [x]' : '- [ ]';

  if (completed && content.includes(oldUnchecked)) {
    content = content.replace(oldUnchecked, `${newMark} **${reqId}**`);
  } else if (!completed && content.includes(oldChecked)) {
    content = content.replace(oldChecked, `${newMark} **${reqId}**`);
  }

  atomicWriteSync(mdPath, content);
}

/**
 * Update a row in the traceability table.
 * @param {string} devcortexDir - Path to directory containing REQUIREMENTS.md
 * @param {string} reqId - Requirement ID
 * @param {object} updates - Fields to update (e.g., { status: 'Complete', phase: 'Phase 2' })
 */
function updateTraceability(devcortexDir, reqId, updates) {
  const mdPath = path.join(devcortexDir, 'REQUIREMENTS.md');
  if (!fs.existsSync(mdPath)) return;
  let content = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('|') || !line.includes(reqId)) continue;
    // Skip header/separator
    if (line.includes('---') || line.includes('Requirement')) continue;

    const cells = line.split('|').map(c => c.trim()).filter(c => c.length > 0);
    if (cells.length >= 3 && cells[0] === reqId) {
      if (cells.length >= 4) {
        // 4-column format: Requirement | Category | Priority | Source
        // Status goes into 5th column (appended if not present), NOT into Priority
        if (updates.phase !== undefined) cells[1] = updates.phase;
        if (updates.status !== undefined) {
          if (cells.length >= 5) {
            cells[4] = updates.status;
          } else {
            cells.push(updates.status);
          }
        }
        lines[i] = `| ${cells.join(' | ')} |`;
      } else {
        // 3-column format: Requirement | Phase | Status
        if (updates.phase !== undefined) cells[1] = updates.phase;
        if (updates.status !== undefined) cells[2] = updates.status;
        lines[i] = `| ${cells[0]} | ${cells[1]} | ${cells[2]} |`;
      }
      break;
    }
  }

  atomicWriteSync(mdPath, lines.join('\n'));
}

/**
 * Get requirements for a specific phase number.
 * @param {string} devcortexDir - Path to directory containing REQUIREMENTS.md
 * @param {number} phaseNumber - Phase number to filter by
 * @returns {Array<{id: string, completed: boolean, description: string}>}
 */
function getPhaseRequirements(devcortexDir, phaseNumber) {
  const { requirements, traceability } = parseRequirements(devcortexDir);

  // Try traceability table first (works for 3-column legacy format)
  let phaseReqIds = new Set(
    traceability
      .filter(t => t.phase === `Phase ${phaseNumber}`)
      .map(t => t.id)
  );

  // If traceability didn't match (4-column format has category, not phase),
  // fall back to roadmap cross-reference
  if (phaseReqIds.size === 0) {
    try {
      const { parseRoadmap } = require('./roadmap.cjs');
      const roadmap = parseRoadmap(devcortexDir);
      const phase = roadmap.phases.find(p => p.number === phaseNumber);
      if (phase && Array.isArray(phase.requirements)) {
        phaseReqIds = new Set(phase.requirements);
      }
    } catch { /* roadmap not available */ }
  }

  return requirements.filter(r => phaseReqIds.has(r.id));
}

/**
 * Get completion statistics for all requirements.
 * @param {string} devcortexDir - Path to directory containing REQUIREMENTS.md
 * @returns {{ total: number, completed: number, pending: number, percent: number }}
 */
function getCompletionStats(devcortexDir) {
  const { requirements } = parseRequirements(devcortexDir);
  const total = requirements.length;
  const completed = requirements.filter(r => r.completed).length;
  const pending = total - completed;
  const percent = total === 0 ? 0 : Math.round((completed / total) * 100);

  return { total, completed, pending, percent };
}

module.exports = {
  parseRequirements,
  updateStatus,
  updateTraceability,
  getPhaseRequirements,
  getCompletionStats
};
