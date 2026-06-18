'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Read the test bridge file written by post-tool-use-tests.sh.
 * Bridge format: { last_run, command, passed, total, passed_count, failed_count }
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object|null} Bridge data or null if missing/corrupt
 */
function readTestBridge(devcortexDir) {
  const bridgePath = path.join(devcortexDir, '.test-bridge.json');
  if (!fs.existsSync(bridgePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
  } catch { return null; }
}

/**
 * Analyze test results from the bridge file and return actionable feedback.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object} Analysis with status, feedback, and recommended action
 */
function analyzeTestResults(devcortexDir) {
  const bridge = readTestBridge(devcortexDir);
  if (!bridge) return { available: false, message: 'No test results captured yet.' };

  const passed = bridge.passed_count || 0;
  const failed = bridge.failed_count || 0;
  const total = bridge.total || 0;
  const failRate = total > 0 ? (failed / total) * 100 : 0;
  const age = bridge.last_run ? Date.now() - new Date(bridge.last_run).getTime() : Infinity;
  const isStale = age > 5 * 60 * 1000; // 5 minutes

  const analysis = {
    available: true,
    passed,
    failed,
    total,
    failRate: Math.round(failRate),
    command: bridge.command || 'unknown',
    isStale,
    ageSeconds: Math.round(age / 1000),
    status: (total === 0 && failed === 0) ? 'no-data' : failed === 0 ? 'all-passing' : failRate > 50 ? 'critical' : failRate > 20 ? 'concerning' : 'minor-failures'
  };

  // Generate actionable feedback
  analysis.feedback = generateTestFeedback(analysis);
  analysis.action = determineAction(analysis);

  return analysis;
}

/**
 * Generate human-readable feedback lines from the analysis.
 * @param {object} analysis - Result from analyzeTestResults
 * @returns {string[]} Array of feedback lines
 */
function generateTestFeedback(analysis) {
  const feedback = [];

  if (analysis.isStale) {
    feedback.push('Test results are stale (>5 min old). Run tests again for current state.');
  }

  if (analysis.status === 'no-data') {
    feedback.push('Test runner output could not be parsed. Run tests manually to verify.');
  } else if (analysis.status === 'all-passing') {
    feedback.push(`All ${analysis.total} tests passing.`);
  } else if (analysis.status === 'critical') {
    feedback.push(`CRITICAL: ${analysis.failed}/${analysis.total} tests failing (${analysis.failRate}%). Stop and fix before continuing.`);
  } else if (analysis.status === 'concerning') {
    feedback.push(`${analysis.failed} test(s) failing. Review failures before proceeding.`);
  } else {
    feedback.push(`${analysis.failed} minor test failure(s). May be acceptable if related to current task.`);
  }

  return feedback;
}

/**
 * Determine the recommended action based on analysis.
 * @param {object} analysis - Result from analyzeTestResults
 * @returns {string} One of: 'run-tests', 'continue', 'stop-and-fix', 'review-failures', 'continue-with-caution'
 */
function determineAction(analysis) {
  if (!analysis.available) return 'run-tests';
  if (analysis.isStale) return 'run-tests';
  if (analysis.status === 'no-data') return 'run-tests';
  if (analysis.status === 'all-passing') return 'continue';
  if (analysis.status === 'critical') return 'stop-and-fix';
  if (analysis.status === 'concerning') return 'review-failures';
  return 'continue-with-caution';
}

/**
 * Build a formatted markdown section for test feedback.
 * Returns empty string if no test results are available.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {string} Markdown text block or empty string
 */
function buildTestFeedbackSection(devcortexDir) {
  const analysis = analyzeTestResults(devcortexDir);
  if (!analysis.available) return '';

  const lines = [
    '## Test Status',
    `**Status:** ${analysis.status} (${analysis.passed}/${analysis.total} passing)`,
    `**Command:** ${analysis.command}`,
    `**Action:** ${analysis.action}`,
    ''
  ];

  if (analysis.feedback.length > 0) {
    analysis.feedback.forEach(f => lines.push(`- ${f}`));
  }

  return lines.join('\n');
}

module.exports = { readTestBridge, analyzeTestResults, buildTestFeedbackSection, determineAction };
