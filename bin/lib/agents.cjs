'use strict';

/**
 * Agent registry for devcortex orchestration.
 * Defines the 13 core agents and their metadata.
 * Constant registry with discovery and validation functions.
 */

const MAX_AGENTS = 13;

const AGENTS = {
  researcher: {
    template: 'researcher',
    inputs: ['phase_context', 'project_info', 'focus_areas'],
    outputs: ['RESEARCH.md'],
    model: 'inherit',
    description: 'Researches phase domain: codebase patterns, library docs, risks, and recommendations'
  },
  planner: {
    template: 'planner',
    inputs: ['phase_context', 'research', 'context_decisions'],
    outputs: ['PLAN-*.md'],
    model: 'inherit',
    description: 'Creates execution plans with tasks, verification criteria, and dependency graphs'
  },
  'plan-checker': {
    template: 'plan-checker',
    modes: { advocate: { template: 'advocate', max_iterations: 2 } },
    inputs: ['plan_content', 'phase_requirements', 'context_decisions'],
    outputs: ['checker_result'],
    model: 'inherit',
    description: 'Validates plans across 8 dimensions: coverage, completeness, dependencies, ownership, scope, verification, context, testing'
  },
  executor: {
    template: 'executor',
    inputs: ['plan_content', 'summary_path'],
    outputs: ['SUMMARY-*.md'],
    model: 'inherit',
    description: 'Executes plan tasks with per-task commits, deviation handling, and checkpoint protocol'
  },
  verifier: {
    template: 'verifier',
    inputs: ['must_haves', 'summaries'],
    outputs: ['VERIFICATION.md'],
    model: 'inherit',
    description: 'Verifies plan outputs against must_haves with 3-level depth checks'
  },
  debugger: {
    template: 'debugger',
    inputs: ['error_context', 'task_context', 'attempted_fixes'],
    outputs: ['debug_session'],
    model: 'inherit',
    description: 'Diagnoses and fixes failures using 4-phase method with hypothesis tracking'
  },
  synthesizer: {
    template: 'synthesis',
    inputs: ['research_dir'],
    outputs: ['SUMMARY.md'],
    model: 'inherit',
    description: 'Combines findings from parallel research agents into a unified SUMMARY.md'
  },
  reviewer: {
    template: 'reviewer',
    inputs: ['summary_content', 'changed_files', 'stack_expertise'],
    outputs: ['REVIEW.md'],
    model: 'inherit',
    description: 'Reviews code quality: DRY, over-engineering, framework best practices, project style consistency'
  },
  mapper: {
    template: 'mapper',
    inputs: ['focus', 'codebase_root'],
    outputs: ['codebase/*.md'],
    model: 'inherit',
    description: 'Maps codebase across focus areas producing structured Markdown documentation',
    focus: ['tech', 'arch', 'quality', 'concerns']
  },
  'requirements-generator': {
    template: 'requirements-generator',
    inputs: ['project_md', 'summary_content', 'stack_expertise', 'codebase_context'],
    outputs: ['REQUIREMENTS.md'],
    model: 'inherit',
    description: 'Generates structured requirements with acceptance criteria from research findings and project context'
  },
  'roadmap-architect': {
    template: 'roadmap-architect',
    inputs: ['requirements_content', 'summary_content', 'project_md', 'stack_expertise'],
    outputs: ['ROADMAP.md'],
    model: 'inherit',
    description: 'Creates strategically-phased roadmap with technical dependency analysis from requirements and research'
  },
  'spec-reviewer': {
    template: 'spec-reviewer',
    inputs: ['plan_must_haves', 'summaries', 'changed_files'],
    outputs: ['SPEC-REVIEW.md'],
    model: 'inherit',
    description: 'Reviews implementation against plan requirements for spec compliance'
  },
  'test-generator': {
    template: 'test-generator',
    inputs: ['phase_context', 'plans', 'summaries', 'verification', 'stack_expertise'],
    outputs: ['test_files'],
    model: 'inherit',
    description: 'Generates test files from plan requirements and implementation summaries'
  }
};

/**
 * Get agent metadata by name.
 * @param {string} name - Agent name
 * @returns {object} Agent metadata with name field added
 * @throws {Error} If agent name is unknown
 */
function getAgent(name) {
  const agent = AGENTS[name];
  if (!agent) {
    throw new Error(`Unknown agent: ${name}`);
  }
  return { name, ...agent };
}

/**
 * List all registered agent names.
 * @returns {string[]}
 */
function listAgents() {
  return Object.keys(AGENTS);
}

/**
 * Validate that agent count does not exceed MAX_AGENTS.
 * @returns {boolean}
 */
function validateAgentCount() {
  return Object.keys(AGENTS).length <= MAX_AGENTS;
}

/**
 * Resolve the model for an agent using 4-level priority:
 * 1. Per-agent override (devcortexConfig.agents.models[agentName])
 * 2. Active profile preset (custom profiles > built-in PROFILES)
 * 3. Global default (devcortexConfig.agents.model)
 * 4. Fallback to 'inherit' (use session model)
 *
 * @param {string} agentName - Agent name
 * @param {object|null} devcortexConfig - devcortex.json config object
 * @returns {string} Resolved model identifier
 */
function resolveModel(agentName, devcortexConfig) {
  if (!devcortexConfig || !devcortexConfig.agents) {
    return 'inherit';
  }

  const agentsCfg = devcortexConfig.agents;

  // Priority 1: per-agent override
  if (agentsCfg.models && agentsCfg.models[agentName]) {
    return agentsCfg.models[agentName];
  }

  // Priority 2: active profile preset
  if (agentsCfg.profile) {
    const { PROFILES } = require('./config.cjs');
    // Check custom profiles first (user-defined), then built-in
    const profile = (agentsCfg.profiles && agentsCfg.profiles[agentsCfg.profile])
      || PROFILES[agentsCfg.profile];
    if (profile && profile.models && profile.models[agentName]) {
      return profile.models[agentName];
    }
    // Priority 2b: profile-level default (applies to every agent the profile's
    // `models` map doesn't name explicitly) — takes precedence over the global
    // default so a profile is self-contained.
    if (profile && profile.default) {
      return profile.default;
    }
  }

  // Priority 3: global default
  if (agentsCfg.model) {
    return agentsCfg.model;
  }

  // Priority 4: inherit session model
  return 'inherit';
}

/**
 * Map a resolved model id/string to the Agent-tool `model` alias.
 * The Agent tool only accepts: 'opus', 'sonnet', 'haiku', 'fable'.
 * Substring match keeps this stable across model-id revisions
 * (e.g. 'claude-opus-4-8' → 'opus'). 'inherit'/unknown/empty → null.
 * @param {string} resolved - Resolved model identifier
 * @returns {('opus'|'sonnet'|'haiku'|'fable'|null)}
 */
function modelAlias(resolved) {
  if (!resolved || typeof resolved !== 'string') return null;
  const s = resolved.toLowerCase();
  if (s === 'inherit') return null;
  if (s.includes('opus')) return 'opus';
  if (s.includes('sonnet')) return 'sonnet';
  if (s.includes('haiku')) return 'haiku';
  if (s.includes('fable')) return 'fable';
  return null;
}

/**
 * Build the parenthetical body used in Agent-tool spawn instructions.
 * Includes the model alias only when it is known — otherwise the orchestrating
 * Claude falls back to the session model (the pre-existing behavior).
 * @param {string} subagentType - e.g. 'devcortex-executor'
 * @param {string} model - Resolved model id (from resolveModel)
 * @returns {string} e.g. `subagent_type: "devcortex-executor", model: "opus"`
 */
function agentToolRef(subagentType, model) {
  const alias = modelAlias(model);
  return alias
    ? `subagent_type: "${subagentType}", model: "${alias}"`
    : `subagent_type: "${subagentType}"`;
}

module.exports = {
  AGENTS,
  MAX_AGENTS,
  getAgent,
  listAgents,
  validateAgentCount,
  resolveModel,
  modelAlias,
  agentToolRef
};
