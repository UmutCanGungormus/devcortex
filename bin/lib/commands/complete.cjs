'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, syncPhaseStatus, validatePhaseOrder, findPhaseDir } = require('../state.cjs');
const { parseRoadmap, writeRoadmap } = require('../roadmap.cjs');
const { gitTag } = require('../git.cjs');
const { output, error, success, prefix, requirePassedReview } = require('../core.cjs');
const audit = require('../audit.cjs');
const requirements = require('../requirements.cjs');
const { auditExecution } = require('../execution-audit.cjs');
const { isPhaseComplete } = require('../phase-utils.cjs');

/**
 * Scan phase directory for PLAN and SUMMARY files.
 * @param {string} phaseDir
 * @returns {{ plans: number[], summaries: number[] }}
 */
function scanPhaseArtifacts(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) return { plans: [], summaries: [] };

  const files = fs.readdirSync(phaseDir);
  const plans = [];
  const summaries = [];

  for (const f of files) {
    const planMatch = f.match(/^PLAN-(\d+)\.md$/i);
    if (planMatch) plans.push(parseInt(planMatch[1], 10));

    const sumMatch = f.match(/^SUMMARY-(\d+)\.md$/i);
    if (sumMatch) summaries.push(parseInt(sumMatch[1], 10));
  }

  return { plans, summaries };
}

/**
 * Increment a semver-like version string.
 * v1.0 -> v1.1, v1.9 -> v1.10
 * @param {string} version
 * @returns {string}
 */
function incrementVersion(version) {
  const match = version.match(/^v?(\d+)\.(\d+)$/);
  if (!match) return 'v1.1';
  const major = parseInt(match[1], 10);
  const minor = parseInt(match[2], 10);
  return `v${major}.${minor + 1}`;
}

/**
 * Run the complete command.
 *
 * Default (no flags): Perform 3-source audit for milestone completion.
 * --phase N: Mark a single phase as complete.
 *
 * @param {string[]} args
 * @param {object} [opts] - Options (devcortexDir, skipGitTag for testing)
 * @returns {object}
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize a new project" };
  }

  // --audit-only: run audit without triggering milestone completion
  if (args.includes('--audit-only')) {
    return audit.runAudit(devcortexDir, state, opts);
  }

  const phaseIdx = args.indexOf('--phase');
  if (phaseIdx >= 0) {
    return handlePhaseComplete(args, phaseIdx, devcortexDir, state);
  }

  // Default: if current phase is not complete, complete it first (not milestone)
  const currentPhaseEntry = Array.isArray(state.phase?.phases)
    ? state.phase.phases.find(p => p.number === state.phase.current)
    : null;
  const currentPhaseStatus = (currentPhaseEntry?.status || state.phase?.status || '').toLowerCase();
  if (currentPhaseEntry && currentPhaseStatus !== 'complete' && currentPhaseStatus !== 'completed') {
    // Treat as --phase N for current phase
    return handlePhaseComplete(args, -1, devcortexDir, state);
  }

  return handleMilestoneComplete(devcortexDir, state, args, opts);
}

/**
 * Handle --phase N: mark single phase as complete.
 */
function handlePhaseComplete(args, phaseIdx, devcortexDir, state) {
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;

  if (isNaN(phaseNumber) || phaseNumber <= 0) {
    error('--phase requires a valid phase number.');
    return { action: 'error', error: 'invalid-phase-number', recovery: "Provide a valid phase number: --phase <N>" };
  }

  // Check --force flag
  const hasForce = args.includes('--force');

  // Already complete guard
  const existingEntry = Array.isArray(state.phase?.phases) ? state.phase.phases.find(p => p.number === phaseNumber) : null;
  if (existingEntry && isPhaseComplete(existingEntry.status)) {
    output({ action: 'already-complete', phase: phaseNumber }, prefix(`Phase ${phaseNumber} is already complete.`));
    return { action: 'already-complete', phase: phaseNumber };
  }

  // Validate phase ordering: previous phases must be complete (skippable with --force)
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !hasForce) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first" };
  }

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);

  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  const { plans, summaries } = scanPhaseArtifacts(phaseDir);

  // Check all plans have summaries
  const missingPlans = plans.filter(p => !summaries.includes(p));
  if (missingPlans.length > 0) {
    error(`Plans not yet executed: ${missingPlans.join(', ')}. Run /devcortex:execute first.`);
    return { action: 'error', error: 'incomplete-plans', missing: missingPlans, nextAction: '/devcortex:execute', recovery: "Run 'devcortex execute' to execute remaining plans" };
  }

  // Check review was passed before allowing completion (NEVER bypassable, not even with --force)
  const reviewCheck = requirePassedReview(phaseDir);
  if (!reviewCheck.passed) {
    error(`Phase ${phaseNumber} review not passed: ${reviewCheck.reason}`);
    return { action: 'error', error: 'review-not-passed', reviewStatus: reviewCheck.status, nextAction: '/devcortex:review', recovery: reviewCheck.reason };
  }

  // Check verification was completed (VERIFICATION.md must exist AND status must be verified) — NEVER bypassable
  const verificationPath = path.join(phaseDir, 'VERIFICATION.md');
  const phaseEntry = Array.isArray(state.phase?.phases)
    ? state.phase.phases.find(p => p.number === phaseNumber)
    : null;
  const phaseStatus = (phaseEntry?.status || '').toLowerCase();
  if (!fs.existsSync(verificationPath) || (phaseStatus !== 'verified' && phaseStatus !== 'complete' && phaseStatus !== 'completed')) {
    error(`Phase ${phaseNumber} not verified. Run /devcortex:verify and save results first.`);
    return { action: 'error', error: 'not-verified', nextAction: '/devcortex:verify', recovery: "Run 'devcortex verify' and save results first" };
  }

  // Post-execution quality gate: audit execution results against plan
  const execAudit = auditExecution(phaseDir);
  if (execAudit.grade === 'needs-work' && execAudit.score < 50) {
    const warns = execAudit.feedback.map(f => `  - ${f}`).join('\n');
    error(`Warning: Phase ${phaseNumber} execution audit score ${execAudit.score}/100 (${execAudit.grade}).\n${warns}`);
  }

  // Mark completing phase as complete via canonical helper
  try {
    syncPhaseStatus(state, 'complete', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }

  // Advance to next phase only if completing the current phase
  const nextPhase = phaseNumber + 1;
  const totalPhases = state.phase.total || (Array.isArray(state.phase.phases) ? state.phase.phases.length : 0);
  const hasNextPhase = totalPhases > 0 && nextPhase <= totalPhases;
  if (hasNextPhase && phaseNumber === state.phase.current) {
    state.phase.current = nextPhase;
    try { syncPhaseStatus(state, 'pending', nextPhase); } catch { /* next phase may already be initialized */ }
  }
  writeState(devcortexDir, state);

  // Update roadmap
  try {
    const roadmap = parseRoadmap(devcortexDir);
    const roadmapPhase = roadmap.phases.find(p => p.number === phaseNumber);
    if (roadmapPhase) {
      roadmapPhase.status = 'Complete';
    }
    writeRoadmap(devcortexDir, roadmap);
  } catch (e) {
    error(`Warning: Could not update roadmap: ${e.message}`);
  }

  // Autonomous skill mining on phase completion — opt-in via skills.auto_mine.
  // Non-fatal: mining is an optimization, never blocks completion.
  let minedNote = '';
  try {
    const { getConfig } = require('../config.cjs');
    if (getConfig(devcortexDir, 'skills.auto_mine') === true) {
      const { getDetectedFramework } = require('../stack-expert.cjs');
      const { mineSkillsFromExperience, writeMinedSkills } = require('../skill-generator.cjs');
      const mineResult = mineSkillsFromExperience(devcortexDir, {
        projectPath: devcortexDir.replace(/[/\\]\.devcortex$/, ''),
        framework: getDetectedFramework(devcortexDir)
      });
      const written = writeMinedSkills(devcortexDir.replace(/[/\\]\.devcortex$/, ''), mineResult);
      if (written.generated.length) minedNote = ` [Learned ${written.generated.length} skill(s)]`;
    }
  } catch { /* mining is best-effort */ }

  const nextActionCmd = hasNextPhase ? '/devcortex:discuss' : '/devcortex:complete';
  const auditNote = execAudit.score < 100 ? ` [Audit: ${execAudit.score}/100 ${execAudit.grade}]` : '';
  const msg = hasNextPhase
    ? `Phase ${phaseNumber} complete.${auditNote}${minedNote} Next: Phase ${nextPhase}. Run ${nextActionCmd} to continue.`
    : `Phase ${phaseNumber} complete.${auditNote}${minedNote} All phases done! Run /devcortex:complete for milestone completion.`;
  output({ action: 'phase-complete', phase: phaseNumber, nextPhase: hasNextPhase ? nextPhase : null, nextAction: nextActionCmd, executionAudit: execAudit }, `[devcortex] ${msg}`);
  return { action: 'phase-complete', phase: phaseNumber, nextPhase: hasNextPhase ? nextPhase : null, nextAction: nextActionCmd, executionAudit: execAudit };
}

/**
 * Handle milestone completion with 3-source audit.
 * Now delegates cross-referencing to audit.cjs and wires requirements status updates.
 */
function handleMilestoneComplete(devcortexDir, state, args = [], opts = {}) {
  const hasForce = args.includes('--force');

  // Gate: must have phases defined
  if (!Array.isArray(state.phase?.phases) || state.phase.phases.length === 0) {
    error('Cannot complete milestone: no phases defined. Run /devcortex:plan first.');
    return { action: 'error', error: 'no-phases', nextAction: '/devcortex:plan', recovery: "Run 'devcortex plan' to define phases first" };
  }

  // Gate: all phases must be complete before milestone completion
  if (Array.isArray(state.phase?.phases)) {
    const incompletePhases = state.phase.phases.filter(p => {
      const s = (p.status || '').toLowerCase();
      return s !== 'complete' && s !== 'completed';
    });
    if (incompletePhases.length > 0 && !hasForce) {
      const names = incompletePhases.map(p => `Phase ${p.number}: ${p.name} (${p.status})`);
      error(`Cannot complete milestone: ${incompletePhases.length} phase(s) not complete.\n${names.join('\n')}\nComplete all phases first.`);
      return {
        action: 'error',
        error: 'phases-incomplete',
        incompletePhases: incompletePhases.map(p => ({ number: p.number, name: p.name, status: p.status })),
        nextAction: `/devcortex:complete --phase ${incompletePhases[0].number}`,
        recovery: "Complete all phases first"
      };
    }
  }

  // Run the full audit
  const auditResult = audit.runAudit(devcortexDir, state, opts);

  if (auditResult.discrepancies.length > 0 && !hasForce) {
    const gaps = auditResult.discrepancies.map(d => d.reqId);
    const uniqueGaps = [...new Set(gaps)];
    const msg = [
      `Gaps detected: ${uniqueGaps.length} requirement(s) not fully covered.`,
      `Missing: ${uniqueGaps.join(', ')}`,
      `Run gap closure: /devcortex:plan --gaps, then /devcortex:execute, then /devcortex:verify, then /devcortex:complete again.`
    ].join('\n');

    output({ action: 'gaps-found', gaps: uniqueGaps, audit: auditResult }, `[devcortex] ${msg}`);
    return { action: 'gaps-found', gaps: uniqueGaps, audit: auditResult };
  }

  // --force requires --confirm when discrepancies exist (prevents autonomous AI bypass)
  const hasConfirm = args.includes('--confirm');
  if (hasForce && auditResult.discrepancies.length > 0 && !hasConfirm) {
    const skipped = auditResult.discrepancies.map(d => `${d.reqId} (${d.type})`).join(', ');
    error(`--force requires --confirm when audit discrepancies exist.\nDiscrepancies: ${skipped}\nRe-run with: devcortex complete --force --confirm`);
    return {
      action: 'force-requires-confirm',
      discrepancies: auditResult.discrepancies,
      recovery: 'Re-run with: devcortex complete --force --confirm'
    };
  }

  // No gaps (or --force --confirm override) - proceed with milestone completion

  // Update requirements status for verified requirements
  for (const reqId of auditResult.verifiedReqIds) {
    try {
      requirements.updateStatus(devcortexDir, reqId, true);
      requirements.updateTraceability(devcortexDir, reqId, { status: 'Complete' });
      success(`Updated requirement ${reqId} to Complete`);
    } catch (e) {
      error(`Warning: Could not update requirement ${reqId}: ${e.message}`);
    }
  }

  const version = state.milestone.current;

  // Create git tag (unless skipped for testing)
  if (!opts.skipGitTag) {
    try {
      const projectDir = path.dirname(devcortexDir);
      gitTag(version, `Milestone: ${state.milestone.name || version}`, projectDir);
    } catch (e) {
      error(`Warning: Could not create git tag: ${e.message}`);
    }
  }

  // Archive milestone with audit trail
  if (!Array.isArray(state.milestone.history)) state.milestone.history = [];
  state.milestone.history.push({
    version,
    name: state.milestone.name,
    completed: new Date().toISOString().slice(0, 10),
    forced: hasForce,
    phases: Array.isArray(state.phase?.phases)
      ? state.phase.phases.map(p => ({ number: p.number, name: p.name, status: p.status }))
      : []
  });
  state.milestone.current = incrementVersion(version);
  state.milestone.name = null;
  // Reset phase state for next milestone
  state.phase.phases = [];
  state.phase.current = 0;
  state.phase.total = 0;
  state.phase.status = 'initialized';
  state.phase.stuck_count = 0;
  writeState(devcortexDir, state);

  let forceWarning = '';
  if (hasForce && auditResult.discrepancies.length > 0) {
    const skipped = auditResult.discrepancies.map(d => `${d.reqId} (${d.type})`).join(', ');
    forceWarning = `\n[devcortex] WARNING: --force bypassed ${auditResult.discrepancies.length} audit discrepancy(ies): ${skipped}`;
    forceWarning += '\n[devcortex] These requirements were NOT verified as complete. Review the audit report.';
  }
  const msg = `Milestone ${version} complete!${opts.skipGitTag ? '' : ' Tagged in git.'}${forceWarning}`;
  output({ action: 'milestone-complete', version, audit: auditResult, forced: hasForce, nextAction: '/devcortex:story' }, `[devcortex] ${msg}`);
  return { action: 'milestone-complete', version, audit: auditResult, forced: hasForce, nextAction: '/devcortex:story' };
}

module.exports = { run };
