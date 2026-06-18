'use strict';

// DEPRECATED: This module is dead code — hooks use inline Node.js in shell scripts.
// Kept for backward compatibility with test files. Do not add new functionality here.
// See: hooks/post-tool-use.sh, hooks/user-prompt-submit.sh, hooks/statusline.sh

const { readState } = require('./state.cjs');
const { nextAction } = require('./commands/progress.cjs');
const { readBridge, writeBridge } = require('./bridge.cjs');
const { checkTimeouts, updateStuckBridge } = require('./stuck.cjs');
const { readLock } = require('./lock.cjs');
const { readMetrics } = require('./cost.cjs');

/**
 * Handle StatusLine hook — aggregate state into a compact status string.
 * Called on every status line refresh by the hook system.
 * @param {object|null} inputJson - Parsed input from the hook (may contain context_window)
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {string} Formatted status line text
 */
function onStatusLine(inputJson, devcortexDir) {
  const state = readState(devcortexDir);
  const results = {};

  // 1. Context monitoring — determine level and persist to bridge
  results.context = {
    remaining_pct: inputJson?.context_window?.remaining_percentage || null,
    level: determineContextLevel(inputJson?.context_window?.remaining_percentage, state?.monitoring)
  };
  writeBridge(devcortexDir, 'context', results.context);

  // 2. Stuck detection — update bridge when phase is active
  if (state.phase?.status === 'executing' || state.phase?.status === 'verifying') {
    updateStuckBridge(devcortexDir, state);
  }

  // 3. Cost summary for statusline
  try {
    const metrics = readMetrics(devcortexDir);
    results.cost = {
      spent: metrics.totals?.estimated_cost_usd || 0,
      ceiling: state.budget?.ceiling_usd || null
    };
  } catch {
    results.cost = null;
  }

  // 4. Lock status
  const lock = readLock(devcortexDir);
  results.lock = lock
    ? { active: true, operation: lock.operation }
    : { active: false };

  // Build statusline text
  const parts = [];
  parts.push('devcortex');
  if (state.phase) parts.push(`P${state.phase.current}: ${state.phase.status}`);
  if (results.cost?.spent > 0) {
    let costStr = `$${results.cost.spent.toFixed(2)}`;
    if (results.cost.ceiling) costStr += `/$${results.cost.ceiling}`;
    parts.push(costStr);
  }
  if (lock) parts.push('auto');

  return parts.join(' | ');
}

/**
 * Handle PostToolUse hook — return warnings that should be injected.
 * Called after each tool use by the hook system.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {string[]} Array of warning messages (may be empty)
 */
function onPostToolUse(devcortexDir) {
  const warnings = [];

  // Check stuck detection bridge
  const stuckBridge = readBridge(devcortexDir, 'stuck');
  if (stuckBridge?.message && stuckBridge.timeout_tier !== 'none') {
    warnings.push(stuckBridge.message);
  }

  // Check context bridge
  const contextBridge = readBridge(devcortexDir, 'context');
  if (contextBridge?.level === 'critical') {
    warnings.push('[devcortex] Context window critically low. Consider /devcortex:pause to save progress.');
  }

  return warnings;
}

/**
 * Determine context window health level from remaining percentage.
 * @param {number|null|undefined} remainingPct
 * @returns {'normal'|'warning'|'critical'|'unknown'}
 */
function determineContextLevel(remainingPct, thresholds = {}) {
  if (remainingPct === null || remainingPct === undefined) return 'unknown';
  const critical = thresholds.critical_threshold ?? 25;
  const warning = thresholds.warning_threshold ?? 35;
  if (remainingPct <= critical) return 'critical';
  if (remainingPct <= warning) return 'warning';
  return 'normal';
}

/**
 * Build state-awareness summary for pipeline enforcement injection.
 * Returns a compact string for hook output, or null if no devcortex state.
 * @param {string} devcortexDir
 * @returns {string|null}
 */
function buildStateAwareness(devcortexDir) {
  const state = readState(devcortexDir);
  if (!state?.phase?.current) return null;

  const phase = state.phase.current;
  const status = state.phase.status;
  const phaseName = state.phase.phases?.find(p => p.number === phase)?.name || '';
  const next = nextAction(state);
  const hasActiveTask = !!(state.tasks?.current);

  if (hasActiveTask) {
    return `[devcortex] Active task #${state.tasks.current}. Run: /devcortex:new-task --continue`;
  }

  return `[devcortex] Phase ${phase} (${phaseName}): ${status}. Next: ${next}`;
}

module.exports = { onStatusLine, onPostToolUse, determineContextLevel, buildStateAwareness };
