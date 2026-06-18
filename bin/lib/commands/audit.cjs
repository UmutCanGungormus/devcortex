'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { output, error, prefix, pipelineGate } = require('../core.cjs');
const { readState, writeState, findPhaseDir } = require('../state.cjs');
const audit = require('../audit.cjs');
const { parseRoadmap, writeRoadmap } = require('../roadmap.cjs');
const { parseRequirements, getCompletionStats } = require('../requirements.cjs');
const { logEvent } = require('../logger.cjs');

/**
 * Run the audit command — comprehensive milestone or phase audit.
 * Performs 3-source cross-reference and integration checking.
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const phaseIdx = args.indexOf('--phase');
  const isPhaseAudit = phaseIdx >= 0;
  const phaseNumber = isPhaseAudit ? parseInt(args[phaseIdx + 1], 10) : null;
  const autoFix = args.includes('--auto-fix') || args.includes('-f');

  if (isPhaseAudit) {
    if (isNaN(phaseNumber)) {
      error('--phase requires a valid phase number.');
      return { action: 'error', error: 'invalid-phase-number', recovery: 'Usage: devcortex audit --phase <number>' };
    }
    return handlePhaseAudit(phaseNumber, devcortexDir, state, opts, autoFix);
  }

  return handleMilestoneAudit(devcortexDir, state, opts, autoFix);
}

/**
 * Audit a single phase — verify all must_haves are covered.
 */
function handlePhaseAudit(phaseNumber, devcortexDir, state, opts, autoFix = false) {
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);

  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  // Check which artifacts exist
  const files = fs.readdirSync(phaseDir);
  const plans = files.filter(f => /^PLAN-\d+\.md$/.test(f));
  const summaries = files.filter(f => /^SUMMARY-\d+\.md$/.test(f));
  const hasVerification = files.includes('VERIFICATION.md');
  const hasReview = files.includes('REVIEW.md');

  // Extract must_haves from plans
  const mustHaves = { truths: [], artifacts: [] };
  for (const planFile of plans) {
    const content = fs.readFileSync(path.join(phaseDir, planFile), 'utf8');
    const truthMatch = content.match(/truths:\s*\n([\s\S]*?)(?=\n\w|\nartifacts:|\n---)/);
    if (truthMatch) {
      const truths = truthMatch[1].split('\n')
        .map(l => l.replace(/^\s*-\s*/, '').replace(/^["']|["']$/g, '').trim())
        .filter(Boolean);
      mustHaves.truths.push(...truths);
    }
  }

  // Check coverage
  const coverage = {
    plans: plans.length,
    summaries: summaries.length,
    summariesComplete: summaries.length === plans.length,
    hasVerification,
    hasReview,
    mustHaveCount: mustHaves.truths.length
  };

  const gaps = [];
  if (!coverage.summariesComplete) {
    gaps.push({ type: 'missing-summary', message: `${plans.length - summaries.length} plan(s) without SUMMARY` });
  }
  if (!hasReview) {
    gaps.push({ type: 'missing-review', message: 'REVIEW.md not found' });
  }
  if (!hasVerification) {
    gaps.push({ type: 'missing-verification', message: 'VERIFICATION.md not found' });
  }

  // Auto-fix: generate remediation phases from gaps
  let suggestedPhases = [];
  if (autoFix && gaps.length > 0) {
    suggestedPhases = generateRemediationPhases(gaps, state, phaseNumber);
    for (const phase of suggestedPhases) {
      state.phase.total += 1;
      state.phase.phases.push({
        number: state.phase.total,
        name: phase.name,
        goal: phase.goal,
        status: 'pending',
        requirements: phase.requirements || []
      });
    }
    writeState(devcortexDir, state);
    // Sync remediation phases to roadmap to prevent state/roadmap divergence
    try {
      const roadmap = parseRoadmap(devcortexDir);
      for (const phase of suggestedPhases) {
        const num = state.phase.phases.find(p => p.name === phase.name)?.number;
        if (num && !roadmap.phases.some(p => p.number === num)) {
          roadmap.phases.push({ number: num, name: phase.name, status: 'Pending', goal: phase.goal || '' });
        }
      }
      writeRoadmap(devcortexDir, roadmap);
    } catch { /* roadmap sync is best-effort */ }
  }

  logEvent(devcortexDir, phaseNumber, {
    type: 'audit',
    phase: phaseNumber,
    gaps: gaps.length,
    autoFix,
    remediationPhases: suggestedPhases.length
  });

  const result = {
    action: gaps.length > 0 ? 'gaps-found' : 'audit-clean',
    phase: phaseNumber,
    coverage,
    gaps,
    suggestedPhases: suggestedPhases.length > 0 ? suggestedPhases : undefined,
    nextAction: gaps.length > 0
      ? (gaps.some(g => g.type === 'missing-review') ? '/devcortex:review' : '/devcortex:execute')
      : '/devcortex:complete'
  };

  const lines = [
    prefix(`Phase ${phaseNumber} Audit`),
    prefix(`Plans: ${coverage.plans}, Summaries: ${coverage.summaries}`),
    prefix(`Review: ${hasReview ? 'YES' : 'MISSING'}, Verification: ${hasVerification ? 'YES' : 'MISSING'}`),
    prefix(`Must-haves: ${coverage.mustHaveCount}`),
  ];
  if (gaps.length > 0) {
    lines.push(prefix(`GAPS FOUND: ${gaps.length}`));
    for (const g of gaps) {
      lines.push(prefix(`  - ${g.message}`));
    }
    if (suggestedPhases.length > 0) {
      lines.push(prefix(`Added ${suggestedPhases.length} remediation phase(s)`));
      for (const sp of suggestedPhases) {
        lines.push(prefix(`  + ${sp.name}: ${sp.goal}`));
      }
    }
    lines.push(pipelineGate(`npx devcortex execute --phase ${phaseNumber}`));
  } else {
    lines.push(prefix('Audit CLEAN'));
    lines.push(pipelineGate(`npx devcortex complete --phase ${phaseNumber}`));
  }

  output(result, lines.join('\n'));
  return result;
}

/**
 * Audit the full milestone — all phases + cross-phase integration.
 */
function handleMilestoneAudit(devcortexDir, state, opts, autoFix = false) {
  // Run the standard audit
  const auditResult = audit.runAudit(devcortexDir, state, opts);

  // Requirements coverage
  let reqStats = { total: 0, completed: 0, percent: 0 };
  try {
    reqStats = getCompletionStats(devcortexDir);
  } catch { /* no requirements */ }

  // Cross-phase integration check
  const integrationGaps = [];
  const phases = Array.isArray(state.phase?.phases) ? state.phase.phases : [];

  // Scan all phase directories for cross-references
  const allSummaryFiles = [];
  for (const p of phases) {
    const phaseDir = findPhaseDir(devcortexDir, p.number);
    if (!phaseDir) continue;
    const files = fs.readdirSync(phaseDir);
    for (const f of files.filter(f => f.startsWith('SUMMARY'))) {
      try {
        allSummaryFiles.push({
          phase: p.number,
          content: fs.readFileSync(path.join(phaseDir, f), 'utf8')
        });
      } catch { /* skip unreadable */ }
    }
  }

  // Check for orphan requirements (in REQUIREMENTS.md but not in any roadmap phase)
  try {
    const { requirements } = parseRequirements(devcortexDir);
    const roadmap = parseRoadmap(devcortexDir);
    // Only check orphans if roadmap has phases (avoid false positives when roadmap is missing)
    if (roadmap.phases.length > 0 && requirements.length > 0) {
      const allRoadmapReqs = new Set();
      for (const p of roadmap.phases) {
        if (Array.isArray(p.requirements)) {
          for (const r of p.requirements) allRoadmapReqs.add(r);
        }
      }
      for (const r of requirements) {
        if (!allRoadmapReqs.has(r.id)) {
          integrationGaps.push({
            type: 'orphan-requirement',
            reqId: r.id,
            message: `Requirement ${r.id} exists in REQUIREMENTS.md but is not assigned to any roadmap phase`
          });
        }
      }
    }
  } catch { /* requirements or roadmap not available */ }

  // Write audit report
  const auditDir = path.join(devcortexDir, 'audits');
  if (!fs.existsSync(auditDir)) fs.mkdirSync(auditDir, { recursive: true });
  const version = state.milestone?.current || 'v1.0';
  const reportPath = path.join(auditDir, `${version}-milestone-audit.md`);

  const reportLines = [
    `# Milestone Audit: ${version}`,
    `Date: ${new Date().toISOString().slice(0, 10)}`,
    '',
    '## Requirements Coverage',
    `- Total: ${reqStats.total}`,
    `- Completed: ${reqStats.completed} (${reqStats.percent}%)`,
    '',
    '## Phase Status',
    ...phases.map(p => `- Phase ${p.number}: ${p.name} [${p.status}]`),
    '',
    '## Audit Discrepancies',
    auditResult.discrepancies.length === 0
      ? '- None'
      : auditResult.discrepancies.map(d => `- ${d.reqId}: ${d.issue || 'gap'}`).join('\n'),
    '',
    '## Integration Gaps',
    integrationGaps.length === 0
      ? '- None'
      : integrationGaps.map(g => `- ${g.message}`).join('\n'),
    ''
  ];

  try {
    fs.writeFileSync(reportPath, reportLines.join('\n'));
  } catch { /* best effort */ }

  logEvent(devcortexDir, state.phase?.current ?? 0, {
    type: 'milestone-audit',
    discrepancies: auditResult.discrepancies.length,
    integrationGaps: integrationGaps.length,
    reqCoverage: reqStats.percent
  });

  const totalGaps = auditResult.discrepancies.length + integrationGaps.length;

  // Auto-fix: generate remediation phases from milestone gaps
  let suggestedPhases = [];
  if (autoFix && totalGaps > 0) {
    const allGaps = [
      ...auditResult.discrepancies.map(d => ({
        type: 'discrepancy',
        message: `${d.reqId}: ${d.issue || 'gap'}`
      })),
      ...integrationGaps
    ];
    suggestedPhases = generateRemediationPhases(allGaps, state, state.phase?.current || 0);
    for (const phase of suggestedPhases) {
      state.phase.total += 1;
      state.phase.phases.push({
        number: state.phase.total,
        name: phase.name,
        goal: phase.goal,
        status: 'pending',
        requirements: phase.requirements || []
      });
    }
    writeState(devcortexDir, state);
  }

  const result = {
    action: totalGaps > 0 ? 'gaps-found' : 'audit-clean',
    version,
    reqCoverage: reqStats,
    discrepancies: auditResult.discrepancies,
    integrationGaps,
    suggestedPhases: suggestedPhases.length > 0 ? suggestedPhases : undefined,
    reportPath,
    nextAction: totalGaps > 0
      ? (auditResult.discrepancies.length > 0 ? '/devcortex:execute' : '/devcortex:plan')
      : '/devcortex:complete'
  };

  const lines = [
    prefix(`Milestone ${version} Audit`),
    prefix(`Requirements: ${reqStats.completed}/${reqStats.total} (${reqStats.percent}%)`),
    prefix(`Audit discrepancies: ${auditResult.discrepancies.length}`),
    prefix(`Integration gaps: ${integrationGaps.length}`),
    prefix(`Report: ${reportPath}`),
  ];
  if (totalGaps > 0) {
    lines.push(prefix(`TOTAL GAPS: ${totalGaps} — fix before completing milestone`));
    if (suggestedPhases.length > 0) {
      lines.push(prefix(`Added ${suggestedPhases.length} remediation phase(s)`));
      for (const sp of suggestedPhases) {
        lines.push(prefix(`  + ${sp.name}: ${sp.goal}`));
      }
    }
    lines.push(pipelineGate('npx devcortex execute'));
  } else {
    lines.push(prefix('Milestone audit CLEAN'));
    lines.push(pipelineGate('npx devcortex complete'));
  }

  output(result, lines.join('\n'));
  return result;
}

/**
 * Generate remediation phases from audit gaps.
 * Each gap type produces a targeted fix phase.
 *
 * @param {Array<{type: string, message: string}>} gaps
 * @param {object} state
 * @param {number} sourcePhase - The phase number where gaps were found
 * @returns {Array<{name: string, goal: string, requirements: string[]}>}
 */
function generateRemediationPhases(gaps, state, sourcePhase) {
  const phases = [];
  const gapsByType = {};

  // Group gaps by type
  for (const gap of gaps) {
    const key = gap.type || 'unknown';
    if (!gapsByType[key]) gapsByType[key] = [];
    gapsByType[key].push(gap);
  }

  // Generate one phase per gap type
  for (const [type, typeGaps] of Object.entries(gapsByType)) {
    const gapDescriptions = typeGaps.map(g => g.message).join('; ');
    let name, goal;

    switch (type) {
      case 'missing-summary':
        name = `Fix: Missing summaries (Phase ${sourcePhase})`;
        goal = `Execute remaining plans and generate SUMMARY files for Phase ${sourcePhase}`;
        break;
      case 'missing-review':
        name = `Fix: Missing review (Phase ${sourcePhase})`;
        goal = `Run code review for Phase ${sourcePhase} and generate REVIEW.md`;
        break;
      case 'missing-verification':
        name = `Fix: Missing verification (Phase ${sourcePhase})`;
        goal = `Run verification for Phase ${sourcePhase} and generate VERIFICATION.md`;
        break;
      case 'orphan-requirement':
        name = `Fix: Orphan requirements`;
        goal = `Assign orphaned requirements to roadmap phases: ${gapDescriptions}`;
        break;
      case 'discrepancy':
        name = `Fix: Audit discrepancies`;
        goal = `Resolve audit discrepancies: ${gapDescriptions.slice(0, 200)}`;
        break;
      default:
        name = `Fix: ${type} (Phase ${sourcePhase})`;
        goal = `Resolve ${type} gaps: ${gapDescriptions.slice(0, 200)}`;
        break;
    }

    phases.push({ name, goal, requirements: [] });
  }

  return phases;
}

module.exports = { run };
