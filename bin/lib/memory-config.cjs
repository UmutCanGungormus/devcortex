'use strict';

const { getConfig } = require('./config.cjs');

// Small shared gate so plan/execute/review agree on whether session-memory
// injection is active. Defaults to ON: only an explicit `memory.enabled: false`
// in devcortex.json disables it, so existing projects (which have no such key)
// get the feature automatically.

/**
 * @param {string} devcortexDir
 * @returns {boolean} true unless memory.enabled is explicitly false
 */
function memoryEnabled(devcortexDir) {
  try {
    return getConfig(devcortexDir, 'memory.enabled') !== false;
  } catch {
    return true;
  }
}

module.exports = { memoryEnabled };
