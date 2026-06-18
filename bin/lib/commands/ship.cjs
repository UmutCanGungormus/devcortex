'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { output, error, prefix } = require('../core.cjs');
const { readState, findPhaseDir } = require('../state.cjs');

/**
 * Ship command — git branch lifecycle management.
 * Creates feature branches, generates PR descriptions, handles merge/squash.
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const projectDir = path.dirname(devcortexDir);
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const isPR = args.includes('--pr');
  const isStatus = args.includes('--status');
  const isSquash = args.includes('--squash');

  if (isPR) return handlePR(devcortexDir, projectDir, state);
  if (isStatus) return handleStatus(projectDir);
  if (isSquash) return handleSquash(projectDir);

  // Default: show shipping readiness
  return handleReadiness(devcortexDir, projectDir, state);
}

/**
 * Check shipping readiness for current phase.
 */
function handleReadiness(devcortexDir, projectDir, state) {
  const phase = state.phase;
  const checks = [];

  // Check phase status
  const isVerified = ['verified', 'complete', 'completed'].includes(phase.status);
  checks.push({ name: 'Phase verified', passed: isVerified, detail: `Status: ${phase.status}` });

  // Check for uncommitted changes
  let hasUncommitted = false;
  try {
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: projectDir, encoding: 'utf8' });
    hasUncommitted = status.trim().length > 0;
  } catch { hasUncommitted = true; }
  checks.push({ name: 'Clean working tree', passed: !hasUncommitted, detail: hasUncommitted ? 'Uncommitted changes exist' : 'All committed' });

  // Check for REVIEW.md and VERIFICATION.md
  const phaseDir = findPhaseDir(devcortexDir, phase.current);
  const hasReview = phaseDir && fs.existsSync(path.join(phaseDir, 'REVIEW.md'));
  const hasVerification = phaseDir && fs.existsSync(path.join(phaseDir, 'VERIFICATION.md'));
  checks.push({ name: 'Review complete', passed: !!hasReview, detail: hasReview ? 'REVIEW.md exists' : 'Missing REVIEW.md' });
  checks.push({ name: 'Verification complete', passed: !!hasVerification, detail: hasVerification ? 'VERIFICATION.md exists' : 'Missing VERIFICATION.md' });

  // Get current branch
  let branch = 'unknown';
  try {
    branch = execFileSync('git', ['branch', '--show-current'], { cwd: projectDir, encoding: 'utf8' }).trim();
  } catch { /* ignore */ }

  // Get commit count on current branch vs main
  let commitCount = 0;
  try {
    const mainBranch = ['main', 'master'].find(b => {
      try { execFileSync('git', ['rev-parse', '--verify', b], { cwd: projectDir, stdio: 'pipe' }); return true; } catch { return false; }
    }) || 'main';
    const count = execFileSync('git', ['rev-list', '--count', `${mainBranch}..HEAD`], { cwd: projectDir, encoding: 'utf8' }).trim();
    commitCount = parseInt(count, 10) || 0;
  } catch { /* ignore */ }

  const allPassed = checks.every(c => c.passed);
  const result = {
    action: 'readiness-check',
    branch,
    commitCount,
    checks,
    ready: allPassed,
    nextAction: allPassed ? '/devcortex:ship --pr' : '/devcortex:verify'
  };

  const lines = [
    prefix(`Ship Readiness: ${allPassed ? 'READY' : 'NOT READY'}`),
    prefix(`Branch: ${branch} (${commitCount} commits ahead)`),
    '',
    ...checks.map(c => prefix(`  ${c.passed ? '[OK]' : '[!!]'} ${c.name}: ${c.detail}`)),
    '',
    allPassed
      ? prefix('Ready to ship! Run: devcortex ship --pr to generate PR description')
      : prefix(`Fix the failing checks first, then run: devcortex ship`)
  ];
  output(result, lines.join('\n'));
  return result;
}

/**
 * Generate PR description from phase artifacts.
 */
function handlePR(devcortexDir, projectDir, state) {
  // Readiness gate: phase must be at least verified
  const phaseStatus = state.phase.status;
  if (!['verified', 'complete', 'completed'].includes(phaseStatus)) {
    error(`Cannot generate PR: phase status is '${phaseStatus}' (must be verified or complete). Run '/devcortex:verify' first.`);
    return { action: 'error', error: 'not-ready', reason: `phase-status-${phaseStatus}`, recovery: "Run '/devcortex:verify' to verify the phase first" };
  }

  const phaseDir = findPhaseDir(devcortexDir, state.phase.current);

  // Readiness gate: VERIFICATION.md must exist
  if (!phaseDir || !fs.existsSync(path.join(phaseDir, 'VERIFICATION.md'))) {
    error("Cannot generate PR: VERIFICATION.md not found. Run '/devcortex:verify' first.");
    return { action: 'error', error: 'not-ready', reason: 'missing-verification', recovery: "Run '/devcortex:verify' to create VERIFICATION.md" };
  }

  const parts = [];

  // Summary from SUMMARY files
  if (phaseDir) {
    const files = fs.readdirSync(phaseDir).filter(f => f.startsWith('SUMMARY'));
    for (const f of files) {
      try {
        const content = fs.readFileSync(path.join(phaseDir, f), 'utf8');
        const keyFiles = content.match(/key-files:\s*\n([\s\S]*?)(?=\n\w|\n---|\n#)/);
        const keyDecisions = content.match(/key-decisions:\s*\n([\s\S]*?)(?=\n\w|\n---|\n#)/);
        if (keyFiles) parts.push(`### Files Changed\n${keyFiles[1].trim()}`);
        if (keyDecisions) parts.push(`### Key Decisions\n${keyDecisions[1].trim()}`);
      } catch { /* skip unreadable */ }
    }
  }

  // Review status
  if (phaseDir && fs.existsSync(path.join(phaseDir, 'REVIEW.md'))) {
    try {
      const review = fs.readFileSync(path.join(phaseDir, 'REVIEW.md'), 'utf8');
      const statusMatch = review.match(/^status:\s*(\w+)/im);
      parts.push(`### Review\nStatus: ${statusMatch ? statusMatch[1] : 'unknown'}`);
    } catch { /* skip */ }
  }

  // Git log
  let commits = '';
  try {
    const mainBranch = ['main', 'master'].find(b => {
      try { execFileSync('git', ['rev-parse', '--verify', b], { cwd: projectDir, stdio: 'pipe' }); return true; } catch { return false; }
    }) || 'main';
    commits = execFileSync('git', ['log', '--oneline', `${mainBranch}..HEAD`], { cwd: projectDir, encoding: 'utf8' }).trim();
  } catch { /* ignore */ }

  const prBody = [
    `## Summary`,
    `Phase ${state.phase.current}: ${state.phase.phases?.find(p => p.number === state.phase.current)?.name || 'Current'}`,
    '',
    ...parts,
    '',
    commits ? `### Commits\n\`\`\`\n${commits}\n\`\`\`` : '',
    '',
    `### Verification`,
    `- Review: ${phaseDir && fs.existsSync(path.join(phaseDir, 'REVIEW.md')) ? 'PASSED' : 'MISSING'}`,
    `- Verification: ${phaseDir && fs.existsSync(path.join(phaseDir, 'VERIFICATION.md')) ? 'PASSED' : 'MISSING'}`,
    '',
    `Generated by devcortex v${state.version}`
  ].filter(line => line != null).join('\n');

  // Write PR description to file
  const prPath = path.join(devcortexDir, 'PR-DESCRIPTION.md');
  fs.writeFileSync(prPath, prBody);

  const result = { action: 'pr-generated', path: prPath, body: prBody };
  output(result, [
    prefix('PR description generated!'),
    prefix(`Written to: .devcortex/PR-DESCRIPTION.md`),
    '',
    prBody
  ].join('\n'));
  return result;
}

/**
 * Show git status summary.
 */
function handleStatus(projectDir) {
  let branch = 'unknown', status = '', log = '';
  try {
    branch = execFileSync('git', ['branch', '--show-current'], { cwd: projectDir, encoding: 'utf8' }).trim();
    status = execFileSync('git', ['status', '--short'], { cwd: projectDir, encoding: 'utf8' }).trim();
    log = execFileSync('git', ['log', '--oneline', '-10'], { cwd: projectDir, encoding: 'utf8' }).trim();
  } catch { /* ignore */ }

  const result = { action: 'git-status', branch, uncommitted: status.split('\n').filter(Boolean).length };
  output(result, [
    prefix(`Branch: ${branch}`),
    status ? prefix(`Changes:\n${status}`) : prefix('Working tree clean'),
    '',
    prefix(`Recent commits:\n${log}`)
  ].join('\n'));
  return result;
}

/**
 * Squash suggestion.
 */
function handleSquash(projectDir) {
  let commitCount = 0;
  try {
    const mainBranch = ['main', 'master'].find(b => {
      try { execFileSync('git', ['rev-parse', '--verify', b], { cwd: projectDir, stdio: 'pipe' }); return true; } catch { return false; }
    }) || 'main';
    const count = execFileSync('git', ['rev-list', '--count', `${mainBranch}..HEAD`], { cwd: projectDir, encoding: 'utf8' }).trim();
    commitCount = parseInt(count, 10) || 0;
  } catch { /* ignore */ }

  const suggestion = commitCount > 5
    ? `Consider squashing ${commitCount} commits before merging: git rebase -i HEAD~${commitCount}`
    : commitCount > 1
      ? `${commitCount} commits — squash merge recommended: gh pr merge --squash`
      : commitCount === 0
        ? 'No commits ahead of main (nothing to ship)'
        : '1 commit — ready to merge directly';

  const result = { action: 'squash-suggestion', commitCount, suggestion };
  output(result, prefix(suggestion));
  return result;
}

module.exports = { run };
