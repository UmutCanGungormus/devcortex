'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');
const { estimateTokens } = require('./tokens.cjs');

const METRICS_FILE = 'metrics.json';

// Default per-million-token pricing (USD per 1M input / output tokens).
// Current model ids first; legacy ids retained so historical ledger entries
// still price correctly.
const DEFAULT_PRICING = {
  // Current models
  'claude-fable-5': { input: 10.00, output: 50.00 },
  'claude-opus-4-8': { input: 5.00, output: 25.00 },
  'claude-sonnet-5': { input: 3.00, output: 15.00 },
  'claude-haiku-4-5-20251001': { input: 1.00, output: 5.00 },
  // Legacy ids (kept for back-compat with existing metrics.json ledgers)
  'claude-opus-4-6': { input: 15.00, output: 75.00 },
  'claude-sonnet-4-6': { input: 3.00, output: 15.00 },
  'claude-sonnet-4-20250514': { input: 3.00, output: 15.00 },
  'inherit': { input: 15.00, output: 75.00 } // Conservative default
};

/**
 * Create a default metrics object for a new devcortex project.
 * @returns {object} Default metrics structure
 */
function createDefaultMetrics() {
  return {
    $schema: 'devcortex-metrics/v1',
    budget: { ceiling_usd: null, warn_at_pct: 80, mode: 'warn' },
    pricing: { ...DEFAULT_PRICING },
    totals: { input_tokens: 0, output_tokens: 0, estimated_cost_usd: 0.00, agent_invocations: 0 },
    by_agent: {},
    by_phase: {},
    ledger: []
  };
}

/**
 * Read metrics.json from the given directory.
 * Returns default metrics if file does not exist or is corrupted.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object} Metrics object
 */
function readMetrics(devcortexDir) {
  try {
    const metricsPath = path.join(devcortexDir, METRICS_FILE);
    return JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  } catch {
    return createDefaultMetrics();
  }
}

/**
 * Write metrics.json atomically.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} metrics - Metrics object to write
 */
function writeMetrics(devcortexDir, metrics) {
  const metricsPath = path.join(devcortexDir, METRICS_FILE);
  atomicWriteSync(metricsPath, JSON.stringify(metrics, null, 2));
}

/**
 * Estimate cost in USD for a given model invocation.
 * @param {string} model - Model identifier
 * @param {number} inputTokens - Number of input tokens
 * @param {number} outputTokens - Number of output tokens
 * @param {object} [pricing] - Optional pricing table override
 * @returns {number} Estimated cost in USD (rounded to 4 decimal places)
 */
function estimateCost(model, inputTokens, outputTokens, pricing) {
  // Guard against NaN/Infinity corrupting the entire budget ledger
  if (!isFinite(inputTokens) || !isFinite(outputTokens) || inputTokens < 0 || outputTokens < 0) {
    return 0;
  }
  const p = pricing || DEFAULT_PRICING;
  const modelPricing = p[model] || p['inherit'] || { input: 15.00, output: 75.00 };
  const inputCost = (inputTokens / 1_000_000) * modelPricing.input;
  const outputCost = (outputTokens / 1_000_000) * modelPricing.output;
  return Math.round((inputCost + outputCost) * 10000) / 10000;
}

/**
 * Record an agent invocation in the metrics ledger.
 * Updates totals, by_agent, and by_phase aggregates.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} entry - Invocation data
 * @param {string} entry.agent - Agent name (e.g. 'researcher', 'executor')
 * @param {number} entry.phase - Phase number
 * @param {string} [entry.plan] - Plan identifier
 * @param {string} [entry.model] - Model used (defaults to 'inherit')
 * @param {number} [entry.input_tokens] - Input token count
 * @param {number} [entry.output_tokens] - Output token count
 * @returns {object} Ledger entry with budget_status appended
 */
function recordInvocation(devcortexDir, entry) {
  const metrics = readMetrics(devcortexDir);

  const cost = estimateCost(
    entry.model || 'inherit',
    entry.input_tokens || 0,
    entry.output_tokens || 0,
    metrics.pricing
  );

  const ledgerEntry = {
    timestamp: new Date().toISOString(),
    agent: entry.agent,
    phase: entry.phase,
    plan: entry.plan || null,
    model: entry.model || 'inherit',
    input_tokens: entry.input_tokens || 0,
    output_tokens: entry.output_tokens || 0,
    cost_usd: cost,
    source: 'estimate'
  };

  metrics.ledger.push(ledgerEntry);
  // Rotate ledger to prevent unbounded growth
  if (metrics.ledger.length > 10000) {
    metrics.ledger = metrics.ledger.slice(-5000);
  }

  // Update totals
  metrics.totals.input_tokens += ledgerEntry.input_tokens;
  metrics.totals.output_tokens += ledgerEntry.output_tokens;
  metrics.totals.estimated_cost_usd = Math.round((metrics.totals.estimated_cost_usd + cost) * 10000) / 10000;
  metrics.totals.agent_invocations += 1;

  // Update by_agent
  const agentKey = entry.agent || 'unknown';
  if (!metrics.by_agent[agentKey]) {
    metrics.by_agent[agentKey] = { invocations: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };
  }
  metrics.by_agent[agentKey].invocations += 1;
  metrics.by_agent[agentKey].input_tokens += ledgerEntry.input_tokens;
  metrics.by_agent[agentKey].output_tokens += ledgerEntry.output_tokens;
  metrics.by_agent[agentKey].cost_usd = Math.round((metrics.by_agent[agentKey].cost_usd + cost) * 10000) / 10000;

  // Update by_phase
  const phaseKey = String(entry.phase || 0);
  if (!metrics.by_phase[phaseKey]) {
    metrics.by_phase[phaseKey] = { invocations: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };
  }
  metrics.by_phase[phaseKey].invocations += 1;
  metrics.by_phase[phaseKey].input_tokens += ledgerEntry.input_tokens;
  metrics.by_phase[phaseKey].output_tokens += ledgerEntry.output_tokens;
  metrics.by_phase[phaseKey].cost_usd = Math.round((metrics.by_phase[phaseKey].cost_usd + cost) * 10000) / 10000;

  writeMetrics(devcortexDir, metrics);

  return { ...ledgerEntry, budget_status: checkBudget(metrics) };
}

/**
 * Check budget status against ceiling.
 * @param {object} metrics - Metrics object
 * @returns {object} Budget status with within_budget, spent, ceiling, pct_used, remaining, status
 */
function checkBudget(metrics) {
  const ceiling = metrics.budget?.ceiling_usd;
  const spent = metrics.totals?.estimated_cost_usd || 0;

  if (ceiling === null || ceiling === undefined || ceiling <= 0) {
    return { within_budget: true, spent, ceiling: null, pct_used: 0, remaining: null, status: 'ok' };
  }

  const pct_used = Math.round((spent / ceiling) * 100);
  const remaining = Math.round((ceiling - spent) * 10000) / 10000;
  const warn_at = metrics.budget?.warn_at_pct || 80;

  let status = 'ok';
  if (pct_used >= 100) status = 'exceeded';
  else if (pct_used >= warn_at) status = 'warning';

  return { within_budget: pct_used < 100, spent, ceiling, pct_used, remaining, status };
}

/**
 * Check whether spending an estimated cost is allowed under the budget.
 * Respects budget mode: 'warn' (allow with warning), 'hard-stop' (block), 'pause' (block).
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} estimatedCost - Estimated cost of the next operation
 * @returns {object} { allowed, reason, budget_status }
 */
function canSpend(devcortexDir, estimatedCost) {
  const metrics = readMetrics(devcortexDir);
  const budgetStatus = checkBudget(metrics);

  if (budgetStatus.ceiling === null) {
    return { allowed: true, reason: null, budget_status: budgetStatus };
  }

  const wouldExceed = (budgetStatus.spent + estimatedCost) > budgetStatus.ceiling;
  if (wouldExceed) {
    const mode = metrics.budget?.mode || 'warn';
    if (mode === 'hard-stop') {
      return { allowed: false, reason: `Budget exceeded: $${budgetStatus.spent.toFixed(2)} + ~$${estimatedCost.toFixed(2)} > $${budgetStatus.ceiling.toFixed(2)} ceiling`, budget_status: budgetStatus };
    }
    if (mode === 'pause') {
      return { allowed: false, reason: `Budget would be exceeded. Pausing. Spent: $${budgetStatus.spent.toFixed(2)}, Ceiling: $${budgetStatus.ceiling.toFixed(2)}`, budget_status: budgetStatus };
    }
    // 'warn' mode — allowed but with warning
    return { allowed: true, reason: `WARNING: Budget will be exceeded ($${budgetStatus.spent.toFixed(2)} + ~$${estimatedCost.toFixed(2)} > $${budgetStatus.ceiling.toFixed(2)})`, budget_status: budgetStatus };
  }

  return { allowed: true, reason: null, budget_status: budgetStatus };
}

/**
 * Project remaining cost based on average spend per completed phase.
 * @param {object} metrics - Metrics object
 * @param {number} totalPhases - Total planned phases
 * @param {number} currentPhase - Current phase number
 * @returns {object} Projection with spent, projected_remaining, projected_total, avg_per_phase, confidence
 */
function projectCost(metrics, totalPhases, currentPhase) {
  const completedPhases = Object.keys(metrics.by_phase).length;
  const spent = metrics.totals?.estimated_cost_usd || 0;

  if (completedPhases === 0) {
    return { spent, projected_remaining: 0, projected_total: spent, avg_per_phase: 0, confidence: 'low' };
  }

  const avg_per_phase = spent / completedPhases;
  const remainingPhases = Math.max(0, totalPhases - currentPhase);
  const projected_remaining = Math.round(avg_per_phase * remainingPhases * 100) / 100;
  const projected_total = Math.round((spent + projected_remaining) * 100) / 100;

  let confidence = 'low';
  if (completedPhases >= 5) confidence = 'high';
  else if (completedPhases >= 3) confidence = 'medium';

  return { spent, projected_remaining, projected_total, avg_per_phase: Math.round(avg_per_phase * 100) / 100, confidence };
}

/**
 * Get cost breakdown by agent, sorted by cost descending.
 * @param {object} metrics - Metrics object
 * @returns {object[]} Array of { agent, cost, pct, invocations }
 */
function getAgentBreakdown(metrics) {
  return Object.entries(metrics.by_agent || {})
    .map(([agent, data]) => ({
      agent,
      cost: data.cost_usd,
      pct: metrics.totals.estimated_cost_usd > 0 ? Math.round((data.cost_usd / metrics.totals.estimated_cost_usd) * 100) : 0,
      invocations: data.invocations
    }))
    .sort((a, b) => b.cost - a.cost);
}

/**
 * Get cost breakdown by phase, sorted by phase number ascending.
 * @param {object} metrics - Metrics object
 * @returns {object[]} Array of { phase, cost, invocations, input_tokens, output_tokens }
 */
function getPhaseBreakdown(metrics) {
  return Object.entries(metrics.by_phase || {})
    .map(([phase, data]) => ({
      phase: parseInt(phase, 10),
      cost: data.cost_usd,
      invocations: data.invocations,
      input_tokens: data.input_tokens,
      output_tokens: data.output_tokens
    }))
    .sort((a, b) => a.phase - b.phase);
}

module.exports = {
  createDefaultMetrics,
  readMetrics,
  writeMetrics,
  estimateCost,
  estimateTokens,  // re-export for convenience
  recordInvocation,
  checkBudget,
  canSpend,
  projectCost,
  getAgentBreakdown,
  getPhaseBreakdown,
  DEFAULT_PRICING,
  METRICS_FILE
};
