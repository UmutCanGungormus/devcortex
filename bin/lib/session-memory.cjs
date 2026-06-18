'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');

const MEMORY_FILE = 'session-memory.json';

/**
 * Read session memory from .devcortex/
 * @param {string} devcortexDir
 * @returns {object} Memory object
 */
function readMemory(devcortexDir) {
  const memPath = path.join(devcortexDir, MEMORY_FILE);
  if (!fs.existsSync(memPath)) {
    return { decisions: [], entities: [], patterns: [], adrs: [], version: 1, _nextId: { dec: 1, ent: 1, pat: 1 } };
  }
  try {
    const data = JSON.parse(fs.readFileSync(memPath, 'utf8'));
    if (!data._nextId) data._nextId = { dec: (data.decisions?.length || 0) + 1, ent: (data.entities?.length || 0) + 1, pat: (data.patterns?.length || 0) + 1 };
    return data;
  } catch {
    return { decisions: [], entities: [], patterns: [], adrs: [], version: 1, _nextId: { dec: 1, ent: 1, pat: 1 } };
  }
}

/**
 * Write session memory atomically
 * @param {string} devcortexDir
 * @param {object} memory
 */
function writeMemory(devcortexDir, memory) {
  memory.lastUpdated = new Date().toISOString();
  atomicWriteSync(path.join(devcortexDir, MEMORY_FILE), JSON.stringify(memory, null, 2));
}

/**
 * Record a decision made during the session
 * @param {string} devcortexDir
 * @param {{ context: string, decision: string, rationale: string, phase?: number }} entry
 */
function recordDecision(devcortexDir, entry) {
  const memory = readMemory(devcortexDir);
  memory.decisions.push({
    ...entry,
    timestamp: new Date().toISOString(),
    id: `DEC-${memory._nextId.dec++}`
  });
  if (memory.decisions.length > 100) memory.decisions = memory.decisions.slice(-100);
  writeMemory(devcortexDir, memory);
}

/**
 * Record a discovered entity (file, module, API, pattern)
 * @param {string} devcortexDir
 * @param {{ name: string, type: string, location?: string, description: string }} entry
 */
function recordEntity(devcortexDir, entry) {
  const memory = readMemory(devcortexDir);
  // Update if entity with same name+type exists
  const idx = memory.entities.findIndex(e => e.name === entry.name && e.type === entry.type);
  const entity = {
    ...entry,
    lastSeen: new Date().toISOString(),
    id: idx >= 0 ? memory.entities[idx].id : `ENT-${memory._nextId.ent++}`
  };
  if (idx >= 0) memory.entities[idx] = entity;
  else memory.entities.push(entity);
  // Keep last 200 entities
  if (memory.entities.length > 200) memory.entities = memory.entities.slice(-200);
  writeMemory(devcortexDir, memory);
}

/**
 * Record a pattern learned from the codebase
 * @param {string} devcortexDir
 * @param {{ pattern?: string, description?: string }} entry
 */
function recordPattern(devcortexDir, entry) {
  const memory = readMemory(devcortexDir);
  memory.patterns.push({
    ...entry,
    timestamp: new Date().toISOString(),
    id: `PAT-${memory._nextId.pat++}`
  });
  if (memory.patterns.length > 50) memory.patterns = memory.patterns.slice(-50);
  writeMemory(devcortexDir, memory);
}

/**
 * Build memory context section for agent prompts
 * @param {string} devcortexDir
 * @param {object} opts - { maxDecisions, maxEntities, maxPatterns }
 * @returns {string} Formatted memory section
 */
function buildMemoryContext(devcortexDir, opts = {}) {
  const memory = readMemory(devcortexDir);
  const maxDec = opts.maxDecisions || 10;
  const maxEnt = opts.maxEntities || 20;
  const maxPat = opts.maxPatterns || 5;

  const sections = ['## Session Memory'];

  if (memory.decisions.length > 0) {
    sections.push('\n### Recent Decisions');
    memory.decisions.slice(-maxDec).forEach(d => {
      sections.push(`- **${d.id}** [${d.context}]: ${d.decision} — ${d.rationale}`);
    });
  }

  if (memory.entities.length > 0) {
    sections.push('\n### Known Entities');
    memory.entities.slice(-maxEnt).forEach(e => {
      sections.push(`- **${e.name}** (${e.type}): ${e.description}`);
    });
  }

  if (memory.patterns.length > 0) {
    sections.push('\n### Learned Patterns');
    memory.patterns.slice(-maxPat).forEach(p => {
      sections.push(`- **${p.id}**: ${p.pattern || p.description}`);
    });
  }

  return sections.length > 1 ? sections.join('\n') : '';
}

module.exports = { readMemory, writeMemory, recordDecision, recordEntity, recordPattern, buildMemoryContext };
