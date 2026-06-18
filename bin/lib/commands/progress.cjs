'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { readState } = require('../state.cjs');
const { output, prefix, error } = require('../core.cjs');
const { isPhaseComplete } = require('../phase-utils.cjs');

/**
 * Determine the next action based on project and phase state.
 * @param {object} state - devcortex.json state object
 * @returns {string} Next action command
 */
function nextAction(state) {
  // No project name -> need to create one
  if (!state.project || !state.project.name) {
    return '/devcortex:new-project';
  }

  // Active tasks/stories ALWAYS take priority over phase routing
  if (state.tasks?.active?.length > 0 && state.tasks.current) {
    return '/devcortex:new-task --continue';
  }
  if (state.stories?.active?.length > 0 && state.stories.active[0]?.status !== 'active') {
    return '/devcortex:story --continue';
  }

  const phase = state.phase || {};

  // Check if all phases are done
  const totalPhases = phase.total || (Array.isArray(phase.phases) ? phase.phases.length : 0);
  const allPhasesDone = isPhaseComplete(phase.status) || (totalPhases > 0 && phase.current > totalPhases);

  if (allPhasesDone) {
    // Milestone already archived → user is free to start new work
    const milestoneArchived = state.milestone?.name == null
      && Array.isArray(state.milestone?.history)
      && state.milestone.history.length > 0;
    return milestoneArchived ? '/devcortex:story' : '/devcortex:complete';
  }

  // Route based on current phase status
  switch (phase.status) {
    case 'initialized':
      return state.project?.initialized ? '/devcortex:discuss' : '/devcortex:new-project';
    case 'pending':
      return '/devcortex:discuss';
    case 'discussing':
    case 'discussed':
      return '/devcortex:plan';
    case 'ready':
    case 'mapped':
      return '/devcortex:discuss';
    case 'researching':
      return '/devcortex:plan';
    case 'planning':
      return '/devcortex:plan';
    case 'planned':
      return '/devcortex:execute';
    case 'executing':
      return '/devcortex:execute';
    case 'executed':
      return '/devcortex:review';
    case 'reviewing':
      return '/devcortex:review';
    case 'reviewed':
      return '/devcortex:verify';
    case 'review-failed':
      return '/devcortex:execute';
    case 'verifying':
      return '/devcortex:verify';
    case 'verified':
      return '/devcortex:complete';
    case 'verification-failed':
    case 'partial':
      return '/devcortex:execute';
    case 'failed':
      return '/devcortex:recover';
    case 'paused':
      return '/devcortex:resume';
    case 'complete':
    case 'completed':
      return '/devcortex:complete';
    default:
      return '/devcortex:progress';
  }
}

/**
 * Run the progress command.
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Structured result for piping/testing
 */
async function run(args = [], opts = {}) {
  const { values } = parseArgs({
    args,
    options: {
      verbose: { type: 'boolean', default: false },
      cost: { type: 'boolean', default: false },
      breakdown: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false
  });

  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const verbose = values.verbose || args.includes('--verbose');
  const phase = state.phase || {};
  const phases = phase.phases || [];
  const session = state.session || {};
  const action = nextAction(state);

  // Context warning heuristic
  const estimatedUsage = session.estimatedUsage || 0;
  const contextWarning = !session.contextWarningShown && estimatedUsage > 0.3;

  if (verbose) {
    // Full dashboard with all phases
    const phaseDetails = phases.map((p, i) => {
      // Handle both string ("Phase 1: Name") and object ({number, name, status}) formats
      if (typeof p === 'string') {
        const match = p.match(/Phase (\d+): (.+)/);
        return {
          number: match ? parseInt(match[1], 10) : i + 1,
          name: match ? match[2] : p,
          status: 'Pending',
          plansTotal: 0,
          plansDone: 0,
          completion: 0
        };
      }
      return {
        number: p.number || i + 1,
        name: p.name || 'Unknown',
        status: p.status || 'Pending',
        plansTotal: p.plans ? p.plans.total : 0,
        plansDone: p.plans ? p.plans.done : 0,
        completion: p.plans && p.plans.total > 0
          ? Math.round((p.plans.done / p.plans.total) * 100)
          : 0
      };
    });

    // Human-readable table
    const lines = [
      prefix(`Project: ${state.project?.name || 'unnamed'}`),
      prefix(`Phase ${phase.current} of ${phases.length}: ${phase.status}`),
      prefix(`Next: ${action}`),
      '',
      '  #  Name            Status      Plans     Done',
      '  -  ----            ------      -----     ----'
    ];

    for (const p of phaseDetails) {
      const num = String(p.number || '?').padEnd(2);
      const name = String(p.name || '').padEnd(15);
      const status = String(p.status || 'Pending').padEnd(11);
      const plans = String(p.plansTotal || 0).padEnd(9);
      const pct = `${p.completion || 0}%`;
      lines.push(`  ${num} ${name} ${status} ${plans} ${pct}`);
    }

    if (contextWarning) {
      lines.push('');
      lines.push(prefix('Warning: Context window usage is above 30%. Consider pausing with /devcortex:pause.'));
    }

    const result = {
      verbose: true,
      phase: { current: phase.current, total: phases.length, status: phase.status },
      phases: phaseDetails,
      nextAction: action,
      contextWarning
    };

    output(result, lines.join('\n'));
    return result;
  }

  // Short mode (default)
  const totalPhases = phases.length || '?';
  const currentPlan = phase.currentPlan || '?';
  const totalPlans = phase.totalPlans || '?';

  const lines = [
    prefix(`Phase ${phase.current} of ${totalPhases}: ${phase.status} (Plan ${currentPlan} of ${totalPlans})`),
    prefix(`Next: ${action}`)
  ];

  if (contextWarning) {
    lines.push(prefix('Warning: Context window usage is above 30%. Consider pausing with /devcortex:pause.'));
  }

  const result = {
    phase: { current: phase.current, total: totalPhases, status: phase.status },
    status: phase.status,
    nextAction: action,
    contextWarning
  };

  // Cost display (--cost flag)
  if (values.cost) {
    try {
      const { readMetrics, checkBudget, getAgentBreakdown, getPhaseBreakdown } = require('../cost.cjs');
      const metrics = readMetrics(devcortexDir);
      const budgetStatus = checkBudget(metrics);
      result.cost = {
        spent: metrics.totals?.estimated_cost_usd || 0,
        ceiling: state.budget?.ceiling_usd || null,
        budget_status: budgetStatus.status,
        invocations: metrics.totals?.agent_invocations || 0
      };
      if (values.breakdown === 'agent') {
        result.cost.breakdown = getAgentBreakdown(metrics);
      } else if (values.breakdown === 'phase') {
        result.cost.breakdown = getPhaseBreakdown(metrics);
      }
      let costLine = prefix(`Cost: $${result.cost.spent.toFixed(2)}`);
      if (result.cost.ceiling) costLine += ` / $${result.cost.ceiling} (${budgetStatus.status})`;
      costLine += ` | ${result.cost.invocations} invocations`;
      lines.push(costLine);
    } catch { /* cost not available */ }
  }

  output(result, lines.join('\n'));
  return result;
}

module.exports = { run, nextAction };
