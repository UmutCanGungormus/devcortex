'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readState, writeState, atomicWriteSync } = require('./state.cjs');

// ─── Constants ──────────────────────────────────────────────────────────────

const CATEGORIES = ['Workflow', 'Models', 'Enforcement', 'Monitoring', 'Complexity', 'Storm', 'ADR', 'Budget', 'Timeout', 'Dashboard', 'Integrations', 'Checkpoint', 'Memory', 'Skills', 'Ledger', 'Pipelines', 'Brain'];

const SCHEMA = {
  'mode': { type: 'enum', values: ['interactive', 'yolo', 'auto'], default: 'interactive', category: 'Workflow', description: 'Execution mode preset (sets multiple flags)' },
  'depth': { type: 'enum', values: ['shallow', 'standard', 'deep'], default: 'deep', category: 'Workflow', description: 'Verification depth (shallow=L1, standard=L1+L2, deep=L1+L2+L3)' },
  'workflow.parallelization': { type: 'boolean', default: false, category: 'Workflow', description: 'Enable parallel plan execution (reserved — not yet implemented)' },
  'workflow.mapper_parallelization': { type: 'boolean', default: true, category: 'Workflow', description: 'Enable parallel codebase mapping' },
  'workflow.advocate': { type: 'boolean', default: true, category: 'Workflow', description: "Enable Devil's Advocate on plans" },
  'workflow.auto_recover': { type: 'boolean', default: false, category: 'Workflow', description: 'Auto-recovery on verification failure' },
  'workflow.nyquist_validation': { type: 'boolean', default: false, category: 'Workflow', description: 'Enable Nyquist keyword validation in verification' },
  'agents.model': { type: 'string', default: 'inherit', category: 'Models', description: 'Default model for all agents' },
  'agents.profile': { type: 'enum', values: ['max', 'balanced', 'budget', 'draft', 'quality'], default: 'quality', category: 'Models', description: 'Active model profile preset (max|balanced|budget|draft; quality=legacy default, no override/inherit)' },
  'enforcement.level': { type: 'enum', values: ['hard', 'balanced', 'soft'], default: 'hard', category: 'Enforcement', description: 'Skill enforcement strictness' },
  'enforcement.business_paths': { type: 'string[]', default: [], category: 'Enforcement', description: 'Glob patterns for business logic paths (TDD mandatory in balanced)', local: true },
  'enforcement.non_business_paths': { type: 'string[]', default: [], category: 'Enforcement', description: 'Glob patterns for non-business paths (TDD optional in balanced)', local: true },
  'monitoring.enabled': { type: 'boolean', default: true, category: 'Monitoring', description: 'Enable context monitoring' },
  'monitoring.warning_threshold': { type: 'number', default: 35, min: 10, max: 50, category: 'Monitoring', description: 'Context warning threshold (%)' },
  'monitoring.critical_threshold': { type: 'number', default: 25, min: 5, max: 40, category: 'Monitoring', description: 'Context critical threshold (%)' },
  'complexity.default_budget': { type: 'number', default: 60, min: 20, max: 100, category: 'Complexity', description: 'Default complexity budget score' },
  'storm.port': { type: 'number', default: 3456, min: 1024, max: 65535, category: 'Storm', description: 'Brainstorm server port', local: true },
  'storm.auto_open': { type: 'boolean', default: true, category: 'Storm', description: 'Auto-open browser on storm start', local: true },
  'memory.enabled': { type: 'boolean', default: true, category: 'Memory', description: 'Inject persistent session memory (decisions/entities/patterns) into plan/execute/review prompts' },
  'skills.auto_mine': { type: 'boolean', default: false, category: 'Skills', description: 'Auto-write mined experience skills to .claude/commands (false = suggestion-only)' },
  'ledger.fts': { type: 'boolean', default: true, category: 'Ledger', description: 'Enable full-text search over the activity ledger (sqlite FTS5 when available)' },
  'pipelines.enabled': { type: 'boolean', default: true, category: 'Pipelines', description: 'Master kill-switch for autonomous scheduled pipelines (false blocks all pipeline run)' },
  'brain.enabled': { type: 'boolean', default: true, category: 'Brain', description: 'Enable the Obsidian-compatible knowledge vault export (devcortex brain sync)' },
  'brain.vault_path': { type: 'string', default: '', category: 'Brain', description: 'Vault directory for brain sync (empty = ~/devcortex-brain)' },
  'adr.auto_create': { type: 'boolean', default: true, category: 'ADR', description: 'Auto-create ADRs for significant decisions' },
  'adr.status_lifecycle': { type: 'boolean', default: true, category: 'ADR', description: 'Enable ADR status transitions' },
  'budget.ceiling_usd': { type: 'number', default: null, min: 0, category: 'Budget', description: 'Maximum spend in USD (null = unlimited)' },
  'budget.warn_at_pct': { type: 'number', default: 80, min: 10, max: 100, category: 'Budget', description: 'Warn when this % of ceiling is reached' },
  'budget.mode': { type: 'enum', values: ['warn', 'pause', 'hard-stop'], default: 'warn', category: 'Budget', description: 'Action when budget exceeded' },
  'timeout.enabled': { type: 'boolean', default: true, category: 'Timeout', description: 'Enable stuck detection and timeouts' },
  'timeout.soft': { type: 'number', default: 20, min: 5, max: 120, category: 'Timeout', description: 'Soft timeout in minutes (warning)' },
  'timeout.idle': { type: 'number', default: 5, min: 1, max: 30, category: 'Timeout', description: 'Idle timeout in minutes (no progress)' },
  'timeout.hard': { type: 'number', default: 45, min: 10, max: 180, category: 'Timeout', description: 'Hard timeout in minutes (force wrap-up)' },
  'timeout.max_retries': { type: 'number', default: 1, min: 0, max: 3, category: 'Timeout', description: 'Max resume attempts after stuck timeout' },
  'dashboard.port': { type: 'number', default: 3457, min: 1024, max: 65535, category: 'Dashboard', description: 'Dashboard server port' },
  'dashboard.auto_open': { type: 'boolean', default: true, category: 'Dashboard', description: 'Auto-open browser on dashboard start' },
  'auto.max_errors': { type: 'number', default: 3, min: 1, max: 10, category: 'Workflow', description: 'Max consecutive errors before auto mode pauses' },
  'auto.max_phases': { type: 'number', default: 0, min: 0, max: 100, category: 'Workflow', description: 'Max phases to process in auto mode (0 = unlimited)' },
  'auto.skip_discuss': { type: 'boolean', default: false, category: 'Workflow', description: 'Skip discuss step in auto mode when CONTEXT.md exists' },
  'auto.max_operations': { type: 'number', default: 100, min: 10, max: 1000, category: 'Workflow', description: 'Max operations (commits/writes) per auto session' },
  'auto.max_duration_minutes': { type: 'number', default: 120, min: 10, max: 480, category: 'Workflow', description: 'Max auto session duration in minutes' },
  'auto.budget_multiplier': { type: 'number', default: 0.5, min: 0.1, max: 1.0, category: 'Workflow', description: 'Fraction of budget ceiling used for auto pre-flight check' },
  'integrations.jira.mode': { type: 'enum', values: ['off', 'show', 'suggest', 'auto'], default: 'off', category: 'Integrations', description: 'Jira sync level (off|show|suggest=manual queue button|auto=auto-queue tasks)' },
  'integrations.jira.jql': { type: 'string', default: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC', category: 'Integrations', description: 'JQL used by the integrations skill to pull Jira issues' },
  'integrations.figma.mode': { type: 'enum', values: ['off', 'show', 'suggest', 'auto'], default: 'off', category: 'Integrations', description: 'Figma sync level (off|show|suggest|auto)' },
  'integrations.figma.file_key': { type: 'string', default: '', category: 'Integrations', description: 'Figma file key the integrations skill pulls frames/comments from' },
  'integrations.poll_minutes': { type: 'number', default: 10, min: 1, max: 240, category: 'Integrations', description: 'Suggested /loop interval (minutes) for the integrations sync skill' },
  'checkpoint.route': { type: 'enum', values: ['auto', 'dashboard', 'native'], default: 'auto', category: 'Checkpoint', description: 'Where devcortex-flow blocking questions go: auto=TTY-detect (headless->dashboard, interactive->native picker); dashboard=always the dashboard checkpoint banner; native=always the in-terminal AskUserQuestion picker' },
};

// Model profile presets. Each profile sets a `default` (applied to every agent
// not named in `models`) plus per-agent overrides in `models`. resolveModel()
// consumes these: per-agent override > profile.models > profile.default >
// global default > 'inherit'.
const PROFILES = {
  max: {
    description: 'Every stage on Opus — highest quality',
    default: 'claude-opus-4-8',
    models: {}
  },
  balanced: {
    description: 'Opus for plan/code/review, cheaper for the rest (recommended)',
    default: 'claude-opus-4-8',
    models: {
      researcher: 'claude-sonnet-5',
      'requirements-generator': 'claude-sonnet-5',
      'test-generator': 'claude-sonnet-5',
      synthesizer: 'claude-sonnet-5',
      'plan-checker': 'claude-sonnet-5',
      verifier: 'claude-haiku-4-5-20251001',
      mapper: 'claude-haiku-4-5-20251001'
    }
  },
  budget: {
    description: 'Only code on Opus, rest cheap',
    default: 'claude-sonnet-5',
    models: {
      executor: 'claude-opus-4-8',
      planner: 'claude-opus-4-8',
      verifier: 'claude-haiku-4-5-20251001',
      mapper: 'claude-haiku-4-5-20251001',
      'plan-checker': 'claude-haiku-4-5-20251001'
    }
  },
  draft: {
    description: 'All Sonnet — fast cheap first pass',
    default: 'claude-sonnet-5',
    models: {
      verifier: 'claude-haiku-4-5-20251001',
      mapper: 'claude-haiku-4-5-20251001'
    }
  },
  // Backward-compat: `quality` is the historical default profile name (still
  // written by state-defaults/state-migration into every project). It has ALWAYS
  // behaved as "no override → inherit the session model", so it MUST stay that
  // way — otherwise every existing project silently flips to all-Opus the moment
  // routing enforcement lands. Routing is opt-in: pick `max` for all-Opus.
  quality: {
    description: 'Legacy default — no model override; inherits the session model. Opt in to routing with --profile / new-task.',
    models: {}
  }
};

const MODE_PRESETS = {
  yolo: {
    'workflow.advocate': false,
    'workflow.auto_recover': true,
    'workflow.parallelization': true,
    'enforcement.level': 'soft'
  },
  interactive: {
    'workflow.advocate': true,
    'workflow.auto_recover': false,
    'workflow.parallelization': false,
    'enforcement.level': 'hard'
  },
  auto: {
    'workflow.advocate': false,
    'workflow.auto_recover': true,
    'workflow.parallelization': false,
    'enforcement.level': 'balanced'
  }
};

const ENFORCEMENT_GRADUATED = {
  scaffolding: { hard: 'balanced', balanced: 'soft', soft: 'soft' },
  standard: { hard: 'hard', balanced: 'balanced', soft: 'soft' },
  production: { soft: 'balanced', balanced: 'hard', hard: 'hard' }
};

const LOCAL_FIELDS = ['storm.port', 'storm.auto_open', 'enforcement.business_paths', 'enforcement.non_business_paths'];

// ─── Utility Functions ──────────────────────────────────────────────────────

function getNestedValue(obj, dotPath) {
  return dotPath.split('.').reduce((o, k) => (o != null ? o[k] : undefined), obj);
}

function setNestedValue(obj, dotPath, value) {
  const result = deepMerge({}, obj);
  const keys = dotPath.split('.');
  const last = keys.pop();
  let parent = result;
  for (const k of keys) {
    if (!parent[k] || typeof parent[k] !== 'object') parent[k] = {};
    parent = parent[k];
  }
  parent[last] = value;
  return result;
}

function deepMerge(target, source) {
  if (!source || typeof source !== 'object') return { ...target };
  const result = { ...target };
  for (const key of Object.keys(source)) {
    // Prototype pollution guard
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    if (
      source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) &&
      result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])
    ) {
      result[key] = deepMerge(result[key], source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array(n + 1);
    row[0] = i;
    return row;
  });
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function suggestKey(input, schemaKeys) {
  let best = null, bestDist = Infinity;
  for (const key of schemaKeys) {
    const d = levenshtein(input.toLowerCase(), key.toLowerCase());
    if (d < bestDist && d <= 3) { best = key; bestDist = d; }
  }
  return best;
}

function coerceValue(value, schemaEntry) {
  if (value === undefined || value === null) return value;
  if (value === 'null') return null;

  switch (schemaEntry.type) {
    case 'boolean':
      if (typeof value === 'string') {
        if (value === 'true') return true;
        if (value === 'false') return false;
      }
      return value;
    case 'number':
      if (typeof value === 'string') {
        const n = Number(value);
        if (!isNaN(n)) return n;
      }
      return value;
    case 'string[]':
      if (typeof value === 'string') {
        return value.split(',').map(s => s.trim());
      }
      return value;
    default:
      return value;
  }
}

// ─── Global Defaults Path ───────────────────────────────────────────────────

function getGlobalDefaultsPath() {
  return path.join(os.homedir(), '.devcortex', 'defaults.json');
}

function readGlobalDefaults() {
  const p = getGlobalDefaultsPath();
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return {};
  }
}

function writeGlobalDefaults(data) {
  const dir = path.dirname(getGlobalDefaultsPath());
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteSync(getGlobalDefaultsPath(), JSON.stringify(data, null, 2));
}

// ─── Core Operations ────────────────────────────────────────────────────────

function validateConfig(key, value) {
  const schemaKeys = Object.keys(SCHEMA);

  if (!SCHEMA[key]) {
    const suggestion = suggestKey(key, schemaKeys);
    return {
      valid: false,
      error: `Unknown config key: "${key}"`,
      suggestion: suggestion || undefined
    };
  }

  const entry = SCHEMA[key];
  const coerced = coerceValue(value, entry);

  switch (entry.type) {
    case 'boolean':
      if (typeof coerced !== 'boolean') {
        return { valid: false, error: `"${key}" expects boolean (true/false), got: ${typeof value}` };
      }
      break;
    case 'enum':
      if (!entry.values.includes(coerced)) {
        return { valid: false, error: `"${key}" must be one of: ${entry.values.join(', ')}. Got: "${coerced}"` };
      }
      break;
    case 'number':
      if (coerced === null && entry.default === null) break;
      if (typeof coerced !== 'number' || isNaN(coerced)) {
        return { valid: false, error: `"${key}" expects a number, got: "${value}"` };
      }
      if (entry.min !== undefined && coerced < entry.min) {
        return { valid: false, error: `"${key}" minimum is ${entry.min}, got: ${coerced}` };
      }
      if (entry.max !== undefined && coerced > entry.max) {
        return { valid: false, error: `"${key}" maximum is ${entry.max}, got: ${coerced}` };
      }
      break;
    case 'string':
      // Strings are always valid
      break;
    case 'string[]':
      if (!Array.isArray(coerced)) {
        return { valid: false, error: `"${key}" expects an array of strings` };
      }
      break;
  }

  return { valid: true };
}

function getConfig(devcortexDir, key, opts = {}) {
  if (opts.global) {
    const defaults = readGlobalDefaults();
    if (!key) return defaults;
    return getNestedValue(defaults, key);
  }

  const state = readState(devcortexDir);
  if (!state) return undefined;

  if (!key) return state;

  // Try dot-path on the state object
  return getNestedValue(state, key);
}

function setConfig(devcortexDir, key, value, opts = {}) {
  // Check if key is 'mode' -- apply preset
  if (key === 'mode' && MODE_PRESETS[value]) {
    if (opts.global) {
      // For global mode, only write preset config keys to defaults (NOT full project state)
      const defaults = readGlobalDefaults();
      let updated = { ...defaults, mode: value };
      for (const [presetKey, presetVal] of Object.entries(MODE_PRESETS[value])) {
        updated = setNestedValue(updated, presetKey, presetVal);
      }
      writeGlobalDefaults(updated);
    } else {
      const state = readState(devcortexDir);
      if (!state) throw new Error('No devcortex.json found');
      let updated = state;
      updated.mode = value;
      for (const [presetKey, presetVal] of Object.entries(MODE_PRESETS[value])) {
        updated = setNestedValue(updated, presetKey, presetVal);
      }
      writeState(devcortexDir, updated);
    }
    return;
  }

  // Validate key
  const validation = validateConfig(key, value);
  if (!validation.valid) {
    let msg = validation.error;
    if (validation.suggestion) {
      msg += `. Did you mean: "${validation.suggestion}"?`;
    }
    throw new Error(msg);
  }

  const entry = SCHEMA[key];
  const coerced = coerceValue(value, entry);

  // Cross-field validation: warning_threshold must be > critical_threshold
  if (key === 'monitoring.warning_threshold' || key === 'monitoring.critical_threshold') {
    const state = readState(devcortexDir);
    if (state && state.monitoring) {
      const warnVal = key === 'monitoring.warning_threshold' ? coerced : (state.monitoring.warning_threshold ?? 35);
      const critVal = key === 'monitoring.critical_threshold' ? coerced : (state.monitoring.critical_threshold ?? 25);
      if (typeof warnVal === 'number' && typeof critVal === 'number' && warnVal <= critVal) {
        throw new Error(`monitoring.warning_threshold (${warnVal}) must be greater than monitoring.critical_threshold (${critVal})`);
      }
    }
  }

  if (opts.global) {
    const defaults = readGlobalDefaults();
    const updated = setNestedValue(defaults, key, coerced);
    writeGlobalDefaults(updated);
    return;
  }

  const state = readState(devcortexDir);
  if (!state) throw new Error('No devcortex.json found');

  const updated = setNestedValue(state, key, coerced);
  writeState(devcortexDir, updated);

  // Sync budget settings to metrics.json for enforcement
  if (key.startsWith('budget.')) {
    try {
      const metricsPath = path.join(devcortexDir, 'metrics.json');
      let metrics = {};
      try { metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8')); } catch (e) { process.stderr.write(`[devcortex] warn: could not read metrics.json: ${e.message}\n`); }
      if (!metrics.budget) metrics.budget = {};
      if (key === 'budget.ceiling_usd') metrics.budget.ceiling_usd = coerced;
      if (key === 'budget.warn_at_pct') metrics.budget.warn_at_pct = coerced;
      if (key === 'budget.mode') metrics.budget.mode = coerced;
      atomicWriteSync(metricsPath, JSON.stringify(metrics, null, 2));
    } catch { /* metrics sync failure is non-fatal */ }
  }
}

function listConfig(devcortexDir, opts = {}) {
  const state = readState(devcortexDir);
  const result = {};

  for (const [key, entry] of Object.entries(SCHEMA)) {
    if (opts.category && entry.category !== opts.category) continue;

    if (!result[entry.category]) result[entry.category] = [];

    const value = state ? getNestedValue(state, key) : entry.default;

    result[entry.category].push({
      key,
      value: value !== undefined ? value : entry.default,
      default: entry.default,
      description: entry.description
    });
  }

  return result;
}

function resetConfig(devcortexDir, keyOrOpts) {
  const state = readState(devcortexDir);
  if (!state) throw new Error('No devcortex.json found');

  let updated = state;

  if (typeof keyOrOpts === 'string') {
    // Reset single key
    const entry = SCHEMA[keyOrOpts];
    if (!entry) throw new Error(`Unknown config key: "${keyOrOpts}"`);
    updated = setNestedValue(updated, keyOrOpts, entry.default);
  } else if (keyOrOpts && keyOrOpts.category) {
    // Reset all keys in category
    for (const [key, entry] of Object.entries(SCHEMA)) {
      if (entry.category === keyOrOpts.category) {
        updated = setNestedValue(updated, key, entry.default);
      }
    }
  } else {
    // Reset all keys
    for (const [key, entry] of Object.entries(SCHEMA)) {
      updated = setNestedValue(updated, key, entry.default);
    }
  }

  writeState(devcortexDir, updated);

  // Sync budget fields to metrics.json (same pattern as setConfig)
  try {
    const metricsPath = path.join(devcortexDir, 'metrics.json');
    if (fs.existsSync(metricsPath)) {
      const metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
      if (!metrics.budget) metrics.budget = {};
      metrics.budget.ceiling_usd = getNestedValue(updated, 'budget.ceiling_usd');
      metrics.budget.warn_at_pct = getNestedValue(updated, 'budget.warn_at_pct');
      metrics.budget.mode = getNestedValue(updated, 'budget.mode');
      atomicWriteSync(metricsPath, JSON.stringify(metrics, null, 2));
    }
  } catch { /* metrics sync failure is non-fatal */ }
}

function exportConfig(devcortexDir) {
  const state = readState(devcortexDir);
  if (!state) throw new Error('No devcortex.json found');

  const exported = {};
  for (const [key, entry] of Object.entries(SCHEMA)) {
    if (LOCAL_FIELDS.includes(key)) continue;
    const value = getNestedValue(state, key);
    // Include all schema keys — use default if not set in state (complete round-trip)
    exported[key] = value !== undefined ? value : entry.default;
  }

  return JSON.stringify(exported, null, 2);
}

function importConfig(devcortexDir, jsonString) {
  const data = JSON.parse(jsonString);
  let imported = 0;
  const skipped = [];

  for (const [key, value] of Object.entries(data)) {
    const validation = validateConfig(key, value);
    if (!validation.valid) {
      skipped.push({ key, reason: validation.error });
      continue;
    }

    try {
      setConfig(devcortexDir, key, value);
      imported++;
    } catch (err) {
      skipped.push({ key, reason: err.message });
    }
  }

  return { imported, skipped };
}

function mergeWithDefaults(devcortexDir) {
  // Level 1: built-in defaults from SCHEMA
  const builtIn = {};
  for (const [key, entry] of Object.entries(SCHEMA)) {
    builtIn[key] = entry.default;
  }

  // Level 2: global defaults from ~/.devcortex/defaults.json
  const global = readGlobalDefaults();

  // Level 3: project config from devcortex.json (flat keys extracted from nested state)
  const state = readState(devcortexDir);
  const project = {};
  if (state) {
    for (const key of Object.keys(SCHEMA)) {
      const val = getNestedValue(state, key);
      if (val !== undefined) {
        project[key] = val;
      }
    }
  }

  // Merge: built-in -> global -> project
  return deepMerge(deepMerge(builtIn, global), project);
}

function getEffectiveEnforcement(configLevel, phaseType) {
  const table = ENFORCEMENT_GRADUATED[phaseType] || ENFORCEMENT_GRADUATED.standard;
  return table[configLevel] || configLevel;
}

function getSchema() {
  return SCHEMA;
}

// ─── Module Exports ─────────────────────────────────────────────────────────

module.exports = {
  CATEGORIES,
  SCHEMA,
  PROFILES,
  MODE_PRESETS,
  ENFORCEMENT_GRADUATED,
  LOCAL_FIELDS,
  getConfig,
  setConfig,
  listConfig,
  resetConfig,
  validateConfig,
  exportConfig,
  importConfig,
  mergeWithDefaults,
  deepMerge,
  suggestKey,
  getEffectiveEnforcement,
  getSchema
};
