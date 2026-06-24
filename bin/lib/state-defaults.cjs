'use strict';

const path = require('node:path');

const CURRENT_SCHEMA = 'devcortex/v1';
const CURRENT_VERSION = (() => {
  try {
    return require(path.join(__dirname, '..', '..', 'package.json')).version;
  } catch {
    return '1.1.0';
  }
})();

/**
 * Canonical list of valid phase statuses.
 * Used by recovery.cjs, progress.cjs, and health.cjs for validation.
 */
const VALID_PHASE_STATUSES = [
  'initialized', 'pending', 'mapped', 'ready', 'discussing', 'discussed',
  'researching', 'planning', 'planned', 'executing', 'executed',
  'reviewing', 'reviewed', 'review-failed',
  'verifying', 'verified', 'verification-failed',
  'partial', 'failed', 'paused', 'complete', 'completed'
];

/**
 * Get today's date in ISO format (YYYY-MM-DD).
 * @returns {string}
 */
function today() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Create a default state object for a new devcortex project.
 * @param {string} platform - Detected platform identifier
 * @returns {object} Default devcortex.json state
 */
function createDefaultState(platform) {
  return {
    $schema: CURRENT_SCHEMA,
    version: CURRENT_VERSION,
    project: {
      name: null,
      created: today(),
      initialized: false,
      projectType: null
    },
    platform: platform || 'claude-code',
    phase: {
      current: 0,
      status: 'initialized',
      total: 0,
      phases: [],
      execution_started_at: null,
      stuck_count: 0,
      last_stuck_at: null
    },
    milestone: { current: 'v1.0', name: null, history: [] },
    session: { lastPaused: null, snapshotPath: null, contextWarningShown: false },
    mode: 'interactive',
    depth: 'deep',
    agents: { model: 'inherit', models: {}, profile: 'quality', profiles: {} },
    monitoring: { warning_threshold: 35, critical_threshold: 25, enabled: true },
    skills: {},
    workflow: { parallelization: false, mapper_parallelization: true, advocate: true, auto_recover: false },
    enforcement: { level: 'hard', business_paths: [], non_business_paths: [] },
    complexity: { default_budget: 60, phase_overrides: {} },
    storm: { port: 3456, auto_open: true },
    adr: { auto_create: true, status_lifecycle: true },
    quick: { count: 0 },
    auto: {
      active: false, started_at: null, current_step: null, phases_completed: 0,
      max_phases: 0, error_count: 0, max_errors: 3, max_operations: 100,
      max_duration_minutes: 120, budget_multiplier: 0.5, history: []
    },
    budget: { ceiling_usd: null, warn_at_pct: 80, mode: 'warn' },
    timeout: { soft: 20, idle: 5, hard: 45, max_retries: 1, enabled: true },
    dashboard: { port: 3457, auto_open: true },
    integrations: {
      jira: { mode: 'off', jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC' },
      figma: { mode: 'off', file_key: '' },
      poll_minutes: 10
    },
    context: { preinline: true, budgets: {}, condensed_summaries: true },
    tasks: { current: null, count: 0, active: [], history: [] },
    stories: { current: null, count: 0, active: [], history: [] }
  };
}

module.exports = { createDefaultState, today, CURRENT_SCHEMA, CURRENT_VERSION, VALID_PHASE_STATUSES };
