'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState } = require('./state.cjs');
const { readMetrics, checkBudget } = require('./cost.cjs');
const { readBridge } = require('./bridge.cjs');
const { readLock, isLockStale } = require('./lock.cjs');
const { tailLog } = require('./logger.cjs');
const { checkTimeouts, detectProgress } = require('./stuck.cjs');

/**
 * Collect a full DashboardState snapshot from all data sources.
 * Safe: all reads are wrapped so a single source failure does not
 * break the entire snapshot.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object} DashboardState snapshot
 */
function collectState(devcortexDir) {
  const state = safeRead(() => readState(devcortexDir), null) || {};
  const metrics = safeRead(() => readMetrics(devcortexDir), { totals: {} });
  const contextBridge = readBridge(devcortexDir, 'context');
  const stuckBridge = readBridge(devcortexDir, 'stuck');
  const lock = readLock(devcortexDir);
  const currentPhase = state.phase?.current || 1;
  const events = safeRead(() => tailLog(devcortexDir, currentPhase, null), []);
  const budgetStatus = safeRead(() => checkBudget(metrics), { status: 'ok', spent: 0 });
  const timeoutStatus = safeRead(() => checkTimeouts(devcortexDir, state), { tier: 'none' });

  return {
    timestamp: new Date().toISOString(),
    project: {
      name: state.project?.name || 'Unknown',
      mode: state.mode || 'interactive',
      depth: state.depth || 'standard'
    },
    milestone: state.milestone || { current: 'v1.0' },
    phases: {
      current: currentPhase,
      total: state.phase?.total || 0,
      status: state.phase?.status || 'initialized',
      list: (state.phase?.phases || []).map(p => ({
        number: p.number || p,
        name: p.name || `Phase ${p.number || p}`,
        status: p.status || 'pending'
      }))
    },
    auto: {
      active: state.auto?.active || false,
      started_at: state.auto?.started_at || null,
      current_step: state.auto?.current_step || null,
      phases_completed: state.auto?.phases_completed || 0
    },
    timing: {
      phaseStart: state.phase?.execution_started_at || null,
      phaseElapsed: state.phase?.execution_started_at
        ? Math.round((Date.now() - new Date(state.phase.execution_started_at).getTime()) / 1000)
        : 0
    },
    context: {
      remainingPct: contextBridge?.context_remaining_pct ?? contextBridge?.remaining_pct ?? null,
      level: contextBridge?.level || 'unknown'
    },
    cost: {
      spent: metrics.totals?.estimated_cost_usd || 0,
      ceiling: state.budget?.ceiling_usd || null,
      pctUsed: budgetStatus.pct_used || 0,
      status: budgetStatus.status || 'ok'
    },
    stuck: {
      detected: stuckBridge?.timeout_tier === 'soft' ||
                stuckBridge?.timeout_tier === 'idle' ||
                stuckBridge?.timeout_tier === 'hard',
      tier: stuckBridge?.timeout_tier || timeoutStatus.tier || 'none',
      message: stuckBridge?.message || timeoutStatus.message || null,
      idleMinutes: stuckBridge?.idle_minutes || 0
    },
    lock: {
      active: !!lock,
      operation: lock?.operation || null,
      stale: lock ? isLockStale(lock).stale : false
    },
    events: events.slice(-50),
    health: { stateValid: !!state.$schema }
  };
}

/**
 * Safely invoke a reader function, returning fallback on any error.
 * @param {Function} fn - Reader function
 * @param {*} fallback - Value to return on failure
 * @returns {*}
 */
function safeRead(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

module.exports = { collectState };
