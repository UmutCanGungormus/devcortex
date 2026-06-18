'use strict';

const path = require('node:path');
const { runChecks, autoRepair, generateReport, quickCheck, FIX_MODE_REPAIRS } = require('../health.cjs');
const { output, error, success } = require('../core.cjs');

/**
 * Health command handler.
 * Runs health diagnostics and auto-repairs safe issues.
 *
 * Flags:
 *   --fix   Enable aggressive repair (FIX_MODE_REPAIRS)
 *   --quick Run quickCheck only (for bootstrap)
 *   --json  Force JSON output
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir override)
 * @returns {object} Result object
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const fix = args.includes('--fix');
  const quick = args.includes('--quick');
  const json = args.includes('--json');

  // Quick mode: run safe checks only, output pass/fail
  if (quick) {
    const ok = quickCheck(devcortexDir);
    const result = { action: 'health-quick', passed: ok };
    if (json) {
      console.log(JSON.stringify(result));
    } else {
      if (ok) {
        success('Health: all safe checks passed');
      } else {
        error('Health: some safe checks failed (auto-repaired)');
      }
    }
    return result;
  }

  // Full mode
  const results = runChecks(devcortexDir);

  // Auto-repair safe-category failures
  const repaired = autoRepair(devcortexDir, results);

  // Aggressive fix mode: run FIX_MODE_REPAIRS for fixable report-category failures
  const fixRepaired = [];
  if (fix) {
    for (const r of results) {
      if (r.status === 'fail' && r.category === 'report' && FIX_MODE_REPAIRS[r.name]) {
        try {
          FIX_MODE_REPAIRS[r.name](devcortexDir);
          fixRepaired.push(r.name);
          r.status = 'repaired';
        } catch (e) {
          r.fixError = e.message;
        }
      }
    }
  }

  const report = generateReport(results);
  const allPassed = report.failed === 0;

  const resultObj = {
    action: 'health-check',
    passed: allPassed,
    results: report,
    repaired: [...repaired, ...fixRepaired]
  };

  if (json) {
    console.log(JSON.stringify(resultObj, null, 2));
  } else {
    // Human-readable table
    const lines = ['', '[devcortex] Health Check Results', ''];
    const nameWidth = Math.max(...report.checks.map(c => c.name.length), 4);
    lines.push(`  ${'Check'.padEnd(nameWidth)}  Status    Category  Message`);
    lines.push(`  ${''.padEnd(nameWidth, '-')}  --------  --------  -------`);
    for (const c of report.checks) {
      const statusIcon = c.status === 'pass' ? 'PASS' :
        c.status === 'repaired' ? 'FIXED' : 'FAIL';
      lines.push(`  ${c.name.padEnd(nameWidth)}  ${statusIcon.padEnd(8)}  ${c.category.padEnd(8)}  ${c.message}`);
    }
    lines.push('');
    lines.push(`  Total: ${report.total}  Passed: ${report.passed}  Failed: ${report.failed}`);
    if (repaired.length > 0) {
      lines.push(`  Auto-repaired: ${repaired.join(', ')}`);
    }
    if (fixRepaired.length > 0) {
      lines.push(`  Fix-repaired: ${fixRepaired.join(', ')}`);
    }
    lines.push('');

    output(resultObj, lines.join('\n'));
  }

  return resultObj;
}

module.exports = { run };
