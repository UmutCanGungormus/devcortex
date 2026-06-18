'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');

/**
 * Write a bridge file atomically.
 * Bridge files are ephemeral JSON files for inter-process communication.
 * Convention: .devcortex/.<name>-bridge.json
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {string} name - Bridge name (e.g., 'context', 'stuck', 'cost')
 * @param {object} data - JSON-serializable data
 */
function writeBridge(devcortexDir, name, data) {
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error(`Invalid bridge name: ${name}`);
  }
  const filePath = path.join(devcortexDir, `.${name}-bridge.json`);
  atomicWriteSync(filePath, JSON.stringify(data, null, 2));
}

/**
 * Read a bridge file. Returns null on any error (missing, corrupt, etc.).
 * @param {string} devcortexDir
 * @param {string} name
 * @returns {object|null}
 */
function readBridge(devcortexDir, name) {
  try {
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return null;
    const filePath = path.join(devcortexDir, `.${name}-bridge.json`);
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Remove a bridge file.
 * @param {string} devcortexDir
 * @param {string} name
 */
function cleanBridge(devcortexDir, name) {
  try {
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return;
    const filePath = path.join(devcortexDir, `.${name}-bridge.json`);
    fs.unlinkSync(filePath);
  } catch { /* ignore if already missing */ }
}

module.exports = { writeBridge, readBridge, cleanBridge };
