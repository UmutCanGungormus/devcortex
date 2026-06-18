'use strict';

/**
 * Complexity budget scoring module.
 * Provides weighted scoring for plan complexity, budget checking,
 * and estimation from plan frontmatter.
 *
 * No external dependencies.
 */

const WEIGHTS = {
  fileCount: 1,
  functionCount: 1.5,
  dependencyDepth: 2,
  nestingDepth: 2,
  linesOfCode: 0.5
};

const BUDGETS = {
  scaffolding: 80,
  standard: 60,
  production: 40
};

/**
 * Calculate a weighted complexity score from metrics.
 * @param {object} metrics - { fileCount, functionCount, dependencyDepth, nestingDepth, linesOfCode }
 * @returns {number} Rounded weighted sum
 */
function calculateScore(metrics) {
  if (!metrics || typeof metrics !== 'object') return 0;

  let sum = 0;
  for (const [key, weight] of Object.entries(WEIGHTS)) {
    const value = metrics[key];
    if (typeof value === 'number' && !Number.isNaN(value)) {
      sum += value * weight;
    }
  }
  return Math.round(sum);
}

/**
 * Check whether a score exceeds a budget.
 * @param {number} score - Calculated complexity score
 * @param {number} budget - Budget threshold
 * @returns {object} { exceeded, score, budget, remaining|overage }
 */
function checkBudget(score, budget) {
  if (score > budget) {
    return { exceeded: true, score, budget, overage: score - budget };
  }
  return { exceeded: false, score, budget, remaining: budget - score };
}

/**
 * Generate a per-metric breakdown showing how each metric contributes.
 * @param {object} metrics - Same shape as calculateScore input
 * @returns {object} Per-metric { raw, weight, contribution }
 */
function generateBreakdown(metrics) {
  if (!metrics || typeof metrics !== 'object') return {};

  const result = {};
  for (const [key, weight] of Object.entries(WEIGHTS)) {
    const raw = typeof metrics[key] === 'number' ? metrics[key] : 0;
    result[key] = {
      raw,
      weight,
      contribution: raw * weight
    };
  }
  return result;
}

/**
 * Get the default complexity budget for a phase type.
 * @param {string} phaseType - 'scaffolding' | 'standard' | 'production'
 * @returns {number} Budget value
 */
function getDefaultBudget(phaseType) {
  return BUDGETS[phaseType] ?? 60;
}

/**
 * Estimate complexity metrics from plan content (frontmatter).
 * Parses files_modified count and task count to produce heuristic estimates.
 * @param {string} planContent - Raw plan file content
 * @returns {object} { metrics, score }
 */
function estimateFromPlan(planContent) {
  if (!planContent || typeof planContent !== 'string') {
    return { metrics: { fileCount: 0, functionCount: 0, dependencyDepth: 2, nestingDepth: 2, linesOfCode: 0 }, score: 0 };
  }

  // Extract frontmatter
  const fmMatch = planContent.match(/^---\n([\s\S]*?)\n---/);
  const frontmatter = fmMatch ? fmMatch[1] : '';

  // Count files_modified entries (lines starting with "  - " after files_modified:)
  let fileCount = 0;
  const fmLines = frontmatter.split('\n');
  let inFilesModified = false;
  for (const line of fmLines) {
    if (line.startsWith('files_modified:')) {
      inFilesModified = true;
      continue;
    }
    if (inFilesModified) {
      if (line.match(/^\s+-\s+/)) {
        fileCount++;
      } else {
        inFilesModified = false;
      }
    }
  }

  const metrics = {
    fileCount,
    functionCount: fileCount * 3,
    dependencyDepth: 2,
    nestingDepth: 2,
    linesOfCode: fileCount * 80
  };

  return {
    metrics,
    score: calculateScore(metrics)
  };
}

module.exports = {
  calculateScore,
  checkBudget,
  generateBreakdown,
  getDefaultBudget,
  estimateFromPlan
};
