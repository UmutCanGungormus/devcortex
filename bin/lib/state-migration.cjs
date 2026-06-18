'use strict';

const { CURRENT_SCHEMA, CURRENT_VERSION, VALID_PHASE_STATUSES } = require('./state-defaults.cjs');

/**
 * Migrate state to current schema version.
 * Additive only: adds new fields with defaults, never removes fields.
 * @param {object} data - Old state object
 * @returns {object} Migrated state object
 */
function migrateState(data) {
  const migrated = { ...data };

  migrated.$schema = CURRENT_SCHEMA;
  migrated.version = CURRENT_VERSION;

  if (!migrated.project) {
    migrated.project = { name: null, created: new Date().toISOString().slice(0, 10) };
  }
  if (!migrated.platform) migrated.platform = 'claude-code';
  if (!migrated.phase || typeof migrated.phase !== 'object') {
    migrated.phase = { current: 0, status: 'initialized' };
  }
  if (migrated.phase.status && !VALID_PHASE_STATUSES.includes(migrated.phase.status)) {
    migrated.phase.status = 'initialized';
  }
  if (!Array.isArray(migrated.phase.phases)) {
    // Attempt to convert object-style phases to array before discarding
    if (migrated.phase.phases && typeof migrated.phase.phases === 'object') {
      migrated.phase.phases = Object.values(migrated.phase.phases).filter(p => p && typeof p === 'object');
    } else {
      migrated.phase.phases = [];
    }
  }

  // Normalize per-phase statuses
  const MIGRATE_ALIASES = { 'in progress': 'executing', 'in-progress': 'executing' };
  for (const p of migrated.phase.phases) {
    if (p && typeof p === 'object' && p.status) {
      const lower = p.status.toLowerCase();
      const resolved = MIGRATE_ALIASES[lower] || lower;
      p.status = VALID_PHASE_STATUSES.includes(resolved) ? resolved : 'initialized';
    }
  }
  if (!('total' in migrated.phase)) {
    migrated.phase.total = migrated.phase.phases.length || 0;
  }

  // v0.2.0 fields
  if (!migrated.milestone) migrated.milestone = { current: 'v1.0', name: null, history: [] };
  if (!migrated.session) migrated.session = { lastPaused: null, snapshotPath: null, contextWarningShown: false };
  if (migrated.project && !('initialized' in migrated.project)) migrated.project.initialized = false;
  if (migrated.project && !('projectType' in migrated.project)) migrated.project.projectType = null;

  // v0.3.0 fields
  if (!migrated.skills) migrated.skills = {};

  // v0.4.0 fields
  if (!migrated.agents) migrated.agents = { model: 'inherit', models: {} };
  if (!migrated.workflow) migrated.workflow = { parallelization: false, mapper_parallelization: true };

  // v0.5.0 fields
  if (!migrated.monitoring) migrated.monitoring = { warning_threshold: 35, critical_threshold: 25, enabled: true };
  if (migrated.workflow && !('auto_recover' in migrated.workflow)) migrated.workflow.auto_recover = false;

  // v0.6.0 fields
  if (migrated.workflow && !('advocate' in migrated.workflow)) migrated.workflow.advocate = true;
  if (!migrated.complexity) migrated.complexity = { default_budget: 60, phase_overrides: {} };
  if (!migrated.storm) migrated.storm = { port: 3456, auto_open: true };
  if (!migrated.adr) migrated.adr = { auto_create: true, status_lifecycle: true };

  // v0.7.0 fields
  if (!migrated.mode) migrated.mode = 'interactive';
  if (!migrated.depth) migrated.depth = 'deep';
  if (!migrated.enforcement) migrated.enforcement = { level: 'hard', business_paths: [], non_business_paths: [] };
  if (migrated.agents && !migrated.agents.profile) migrated.agents.profile = 'quality';
  if (migrated.agents && !migrated.agents.profiles) migrated.agents.profiles = {};
  if (!migrated.quick) migrated.quick = { count: 0 };

  // v0.8.0 fields
  if (!migrated.auto) {
    migrated.auto = { active: false, started_at: null, current_step: null, phases_completed: 0, max_phases: 0, error_count: 0, max_errors: 3, max_operations: 100, max_duration_minutes: 120, history: [] };
  }
  if (!('budget_multiplier' in migrated.auto)) migrated.auto.budget_multiplier = 0.5;
  if (!migrated.budget) migrated.budget = { ceiling_usd: null, warn_at_pct: 80, mode: 'warn' };
  if (!migrated.timeout) migrated.timeout = { soft: 20, idle: 5, hard: 45, max_retries: 1, enabled: true };
  if (!migrated.dashboard) migrated.dashboard = { port: 3457, auto_open: true };
  if (!migrated.context) migrated.context = { preinline: true, budgets: {}, condensed_summaries: true };
  if (migrated.phase && !('execution_started_at' in migrated.phase)) {
    migrated.phase.execution_started_at = null;
    migrated.phase.stuck_count = 0;
    migrated.phase.last_stuck_at = null;
  }

  // v0.9.0 fields
  if (!migrated.tasks) migrated.tasks = { current: null, count: 0, active: [], history: [] };

  // v1.0.0 fields
  if (!migrated.stories) migrated.stories = { current: null, count: 0, active: [], history: [] };

  return migrated;
}

module.exports = { migrateState, CURRENT_SCHEMA, CURRENT_VERSION };
