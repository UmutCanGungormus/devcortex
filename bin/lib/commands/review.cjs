'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, syncPhaseStatus, validatePhaseOrder, findPhaseDir } = require('../state.cjs');
const { loadTemplateWithOverlay, interpolate, loadTemplate } = require('../templates.cjs');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { logEvent } = require('../logger.cjs');
const { output, error, prefix, pipelineGate } = require('../core.cjs');
const { generateExpertise, getDetectedFramework } = require('../stack-expert.cjs');
const { recordInvocation, estimateTokens, canSpend } = require('../cost.cjs');
const { padPhaseNumber } = require('../phase-utils.cjs');
const { buildSpecialistContext } = require('../agent-router.cjs');
const { compileErrorPatterns } = require('../error-patterns.cjs');
const { buildMemoryContext } = require('../session-memory.cjs');
const { memoryEnabled } = require('../memory-config.cjs');


/**
 * Read the latest SUMMARY file from a phase directory.
 */
function readLatestSummary(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) return null;
  const files = fs.readdirSync(phaseDir)
    .filter(f => /^SUMMARY-?\d*\.md$/i.test(f))
    .sort();
  if (files.length === 0) return null;
  return fs.readFileSync(path.join(phaseDir, files[files.length - 1]), 'utf8');
}

/**
 * Read all SUMMARY files from a phase directory.
 * @param {string} phaseDir
 * @returns {string} Concatenated summary content
 */
function readAllSummaries(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) return '';
  const files = fs.readdirSync(phaseDir)
    .filter(f => /^SUMMARY-?\d*\.md$/i.test(f))
    .sort();
  return files
    .map(f => fs.readFileSync(path.join(phaseDir, f), 'utf8'))
    .join('\n\n---\n\n');
}

/**
 * Extract must_haves from PLAN-*.md files in a phase directory.
 * @param {string} phaseDir
 * @returns {string} Combined must_haves content
 */
function extractMustHaves(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) return '';
  const files = fs.readdirSync(phaseDir)
    .filter(f => /^PLAN-\d+\.md$/i.test(f))
    .sort();

  const mustHaves = [];
  for (const f of files) {
    const content = fs.readFileSync(path.join(phaseDir, f), 'utf8');
    // Extract must_haves section
    const mhMatch = content.match(/## must_haves[\s\S]*?(?=\n## |\n---|$)/i);
    if (mhMatch) {
      mustHaves.push(`### From ${f}\n${mhMatch[0]}`);
    }
    // Also extract <must_haves> tag format
    const tagMatch = content.match(/<must_haves>([\s\S]*?)<\/must_haves>/i);
    if (tagMatch) {
      mustHaves.push(`### From ${f}\n${tagMatch[1].trim()}`);
    }
  }
  return mustHaves.join('\n\n') || 'No must_haves found in plan files.';
}

/**
 * Build the spec compliance review prompt.
 * @param {string} phaseDir
 * @param {number} phaseNumber
 * @param {string} devcortexDir
 * @returns {string} Spec review prompt
 */
function buildSpecReviewPrompt(phaseDir, phaseNumber, devcortexDir) {
  const mustHaves = extractMustHaves(phaseDir);
  const summaries = readAllSummaries(phaseDir);

  // Extract changed files from SUMMARY files (Key Files sections)
  let changedFiles = '';
  try {
    const summaryFiles = fs.readdirSync(phaseDir)
      .filter(f => /^SUMMARY-?\d*\.md$/i.test(f))
      .sort();
    const fileList = [];
    for (const sf of summaryFiles) {
      const content = fs.readFileSync(path.join(phaseDir, sf), 'utf8');
      const keyFilesMatch = content.match(/## Key Files[\s\S]*?(?=\n## |\n---|$)/);
      if (keyFilesMatch) {
        const filePathRegex = /[-*]\s+`?([^\s`]+\.\w+)`?/g;
        let m;
        while ((m = filePathRegex.exec(keyFilesMatch[0])) !== null) {
          if (!fileList.includes(m[1])) fileList.push(m[1]);
        }
      }
    }
    changedFiles = fileList.length > 0
      ? fileList.map(f => `- ${f}`).join('\n')
      : 'No changed files detected from summaries.';
  } catch {
    changedFiles = 'Unable to extract changed files.';
  }

  // Try to load spec-reviewer template, fall back to inline prompt
  let template;
  try {
    template = loadTemplate('spec-reviewer');
  } catch {
    template = '# Spec Compliance Review\n\n{{plan_must_haves}}\n\n{{summaries}}\n\n{{changed_files}}';
  }

  const specReviewPath = path.join(phaseDir, 'SPEC-REVIEW.md');

  return interpolate(template, {
    plan_must_haves: mustHaves,
    summaries,
    changed_files: changedFiles,
    phase: String(phaseNumber),
    output_path: specReviewPath
  });
}

/**
 * Run review on a specific directory (quick task or phase dir).
 * Reuses the same reviewer template but targets the given dir.
 * @param {string} targetDir - Directory containing SUMMARY/PLAN files
 * @param {string} label - Display label (e.g., "Q1", "Phase 3")
 * @param {string} devcortexDir
 * @param {object} state
 * @param {string[]} args
 */
async function runReviewOnDir(targetDir, label, devcortexDir, state, args) {
  const summaryContent = readLatestSummary(targetDir);
  if (!summaryContent) {
    error(`No SUMMARY file found for ${label}. Run execute first.`);
    return { action: 'error', error: 'no-summary', recovery: "Run execute to generate summaries first" };
  }

  const framework = getDetectedFramework(devcortexDir);
  const reviewPath = path.join(targetDir, 'REVIEW.md');

  // Auto-detect: if REVIEW.md already exists with valid status, skip re-spawning reviewer
  if (fs.existsSync(reviewPath)) {
    const revContent = fs.readFileSync(reviewPath, 'utf8').replace(/\r\n/g, '\n');
    const fmBlock = revContent.match(/^---\s*\n([\s\S]*?)\n---/);
    const searchBlock = fmBlock ? fmBlock[1] : revContent;
    const statusRegex = fmBlock
      ? /^status:\s*(pass(?:ed)?|needs-work|critical)/im
      : /^status:\s*(pass(?:ed)?|needs-work|critical)\s*$/im;
    const statusMatch = searchBlock.match(statusRegex);
    if (statusMatch) {
      const reviewStatus = statusMatch[1].toLowerCase() === 'pass' ? 'passed' : statusMatch[1].toLowerCase();
      const isTask = label.startsWith('T');
      const taskNum = label.replace(/^[TQ]/, '');
      const nextCmd = isTask
        ? `npx devcortex new-task --continue`
        : `npx devcortex quick --complete --task ${taskNum}`;
      if (reviewStatus === 'passed') {
        output({ action: 'review-complete', label, status: reviewStatus, nextAction: nextCmd },
          `[devcortex] Review for ${label} already passed (auto-detected). Run: ${nextCmd}`);
        return { action: 'review-complete', label, status: reviewStatus, review_path: reviewPath };
      } else {
        error(`Review for ${label} found issues (${reviewStatus}). Fix and re-execute.`);
        return { action: 'review-failed', label, status: reviewStatus, review_path: reviewPath };
      }
    } else {
      // REVIEW.md exists but no valid status — rename and re-spawn reviewer
      const backupPath = reviewPath + '.invalid.' + Date.now();
      try { fs.renameSync(reviewPath, backupPath); } catch { /* best effort */ }
      error(`REVIEW.md for ${label} had no valid status field. Renamed to ${path.basename(backupPath)} and re-spawning reviewer.`);
      // Fall through to spawn a fresh reviewer below
    }
  }

  const template = loadTemplateWithOverlay('reviewer', framework);
  const expertise = generateExpertise(devcortexDir, 'reviewer');

  const prompt = interpolate(template, {
    summary_content: summaryContent,
    output_path: reviewPath,
    stack_expertise: expertise,
    phase: label
  });

  const model = resolveModel('reviewer', state);

  logEvent(devcortexDir, 0, { type: 'quick-review', label });
  try { recordInvocation(devcortexDir, { agent: 'reviewer', phase: label, model }); } catch { /* cost tracking is non-fatal */ }

  const isTask = label.startsWith('T');
  const taskNum = label.replace(/^[TQ]/, '');
  const nextCmd = isTask
    ? `npx devcortex new-task --continue`
    : `npx devcortex quick --complete --task ${taskNum}`;

  const humanText = [
    `[devcortex] Code Review for ${label}`,
    `[devcortex] Summary: ${targetDir}`,
    `[devcortex] Review output: ${reviewPath}`,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-reviewer', model)}) to spawn the reviewer.`,
    '',
    `After review, run: ${nextCmd}`,
    '',
    prompt
  ].join('\n');

  output(
    { action: 'spawn-reviewer', label, model, review_path: reviewPath,
      nextAction: nextCmd },
    humanText
  );

  return { action: 'spawn-reviewer', label, model, review_path: reviewPath };
}

/**
 * Run the review command.
 * @param {string[]} args
 * @param {object} [opts]
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize a new project" };
  }

  // Handle --result flag (called after reviewer agent completes)
  const resultIdx = args.indexOf('--result');
  if (resultIdx >= 0) {
    return handleResult(devcortexDir, state, args);
  }

  // Quick task review: --quick <N> uses quick task directory instead of phase directory
  const quickIdx = args.indexOf('--quick');
  if (quickIdx >= 0) {
    const quickNum = parseInt(args[quickIdx + 1], 10);
    if (!quickNum || isNaN(quickNum)) {
      error('--quick requires a task number. Usage: devcortex review --quick <N>');
      return { action: 'error', error: 'missing-task-number', recovery: "Provide a task number: --quick <N>" };
    }
    const { findTaskDir } = require('./quick.cjs');
    const taskDir = findTaskDir(devcortexDir, quickNum);
    if (!taskDir) {
      error(`Quick task ${quickNum} not found.`);
      return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex quick' to see available tasks" };
    }
    return runReviewOnDir(taskDir, `Q${quickNum}`, devcortexDir, state, args);
  }

  // New-task review: --task <N> uses new-task task directory instead of phase directory
  const taskIdx = args.indexOf('--task');
  if (taskIdx >= 0) {
    const taskNum = parseInt(args[taskIdx + 1], 10);
    if (!taskNum || isNaN(taskNum)) {
      error('--task requires a task number. Usage: devcortex review --task <N>');
      return { action: 'error', error: 'missing-task-number', recovery: "Provide a task number: --task <N>" };
    }
    const tasksDir = path.join(devcortexDir, 'tasks');
    if (!fs.existsSync(tasksDir)) {
      error('No tasks directory found.');
      return { action: 'error', error: 'no-tasks-dir', recovery: "Create a task first: devcortex new-task \"description\"" };
    }
    const padded = padPhaseNumber(taskNum);
    const dirs = fs.readdirSync(tasksDir).filter(d => d.startsWith(padded + '-'));
    if (dirs.length === 0) {
      error(`Task ${taskNum} not found.`);
      return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex new-task --list' to see available tasks" };
    }
    const taskDir = path.join(tasksDir, dirs[0]);
    return runReviewOnDir(taskDir, `T${taskNum}`, devcortexDir, state, args);
  }

  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;

  // Two-stage review flags
  const specOnly = args.includes('--spec-only');
  const qualityOnly = args.includes('--quality-only');

  // Validate phase ordering (skippable with --force)
  const forceFlag = args.includes('--force');
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !forceFlag) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-dir-not-found', recovery: "Run 'devcortex plan' to create phase directory structure" };
  }

  // Auto-detect: if REVIEW.md already exists with a valid status, advance pipeline
  // This prevents the chronic stuck-in-reviewing issue where reviewer writes REVIEW.md
  // but review --result is never called.
  const existingReview = path.join(phaseDir, 'REVIEW.md');
  if (fs.existsSync(existingReview) && !specOnly && !qualityOnly) {
    const revContent = fs.readFileSync(existingReview, 'utf8').replace(/\r\n/g, '\n');
    const fmBlock = revContent.match(/^---\s*\n([\s\S]*?)\n---/);
    const searchBlock = fmBlock ? fmBlock[1] : revContent;
    const statusRegex = fmBlock
      ? /^status:\s*(pass(?:ed)?|needs-work|critical)/im
      : /^status:\s*(pass(?:ed)?|needs-work|critical)\s*$/im;
    const statusMatch = searchBlock.match(statusRegex);
    if (statusMatch) {
      const reviewStatus = statusMatch[1].toLowerCase() === 'pass' ? 'passed' : statusMatch[1].toLowerCase();
      if (reviewStatus === 'passed') {
        // Auto-advance: executed → reviewing → reviewed (two-step transition)
        // Step 1: must succeed or state is already at reviewing/reviewed
        const curStatus = (state.phase?.status || '').toLowerCase();
        if (curStatus !== 'reviewing' && curStatus !== 'reviewed') {
          try { syncPhaseStatus(state, 'reviewing', phaseNumber); } catch { /* already past reviewing */ }
        }
        if ((state.phase?.status || '').toLowerCase() !== 'reviewed') {
          try { syncPhaseStatus(state, 'reviewed', phaseNumber); } catch { /* already reviewed */ }
        }
        writeState(devcortexDir, state);
        logEvent(devcortexDir, phaseNumber, { type: 'auto-detect-review', status: reviewStatus });
        const result = { action: 'review-complete', phase: phaseNumber, status: reviewStatus, nextAction: '/devcortex:verify' };
        output(result, [
          prefix(`Review already complete: ${reviewStatus} (auto-detected from REVIEW.md)`),
          pipelineGate(`npx devcortex verify --phase ${phaseNumber}`)
        ].join('\n'));
        return result;
      } else {
        // needs-work or critical — route back to execution
        const curSt = (state.phase?.status || '').toLowerCase();
        if (curSt !== 'reviewing' && curSt !== 'review-failed') {
          try { syncPhaseStatus(state, 'reviewing', phaseNumber); } catch { /* already past reviewing */ }
        }
        if ((state.phase?.status || '').toLowerCase() !== 'review-failed') {
          try { syncPhaseStatus(state, 'review-failed', phaseNumber); } catch { /* already review-failed */ }
        }
        writeState(devcortexDir, state);
        logEvent(devcortexDir, phaseNumber, { type: 'auto-detect-review', status: reviewStatus });
        error(`Review found issues (${reviewStatus}). Fix them and re-run /devcortex:execute, then /devcortex:review.`);
        return { action: 'review-failed', phase: phaseNumber, status: reviewStatus, nextAction: '/devcortex:execute' };
      }
    } else {
      // REVIEW.md exists but has no parseable status — rename and re-spawn reviewer
      const backupPath = existingReview + '.invalid.' + Date.now();
      try { fs.renameSync(existingReview, backupPath); } catch { /* best effort */ }
      error(`REVIEW.md had no valid status field. Renamed to ${path.basename(backupPath)} and re-spawning reviewer.`);
      logEvent(devcortexDir, phaseNumber, { type: 'review-respawn', reason: 'unparseable-review-md' });
      // Fall through to spawn a fresh reviewer below
    }
  }

  // Read latest summary
  const summaryContent = readLatestSummary(phaseDir);
  if (!summaryContent) {
    error(`No SUMMARY file found for phase ${phaseNumber}. Run /devcortex:execute first.`);
    return { action: 'error', error: 'no-summary', recovery: "Run 'devcortex execute' to execute plans and generate summaries" };
  }

  // Build reviewer prompt
  const framework = getDetectedFramework(devcortexDir);
  const reviewPath = path.join(phaseDir, 'REVIEW.md');
  const specReviewPath = path.join(phaseDir, 'SPEC-REVIEW.md');

  // === Pass 1: Spec Compliance Review ===
  if (!qualityOnly) {
    const specPrompt = buildSpecReviewPrompt(phaseDir, phaseNumber, devcortexDir);
    const specModel = resolveModel('spec-reviewer', state);

    // Budget check for spec review
    try {
      const inputTokens = estimateTokens(specPrompt);
      const outputTokens = Math.ceil(inputTokens * 0.5);
      const spendCheck = canSpend(devcortexDir, inputTokens * 0.000015 + outputTokens * 0.000075);
      if (!spendCheck.allowed) {
        error(`Budget exceeded: ${spendCheck.reason}`);
        return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
      }
      if (spendCheck.reason) {
        output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
      }
    } catch { /* cost tracking failure is non-fatal */ }

    // Log spec reviewer spawn
    logEvent(devcortexDir, phaseNumber, {
      type: 'spawn',
      agent: 'spec-reviewer',
      phase: phaseNumber
    });

    // Record spec reviewer invocation for cost tracking
    try {
      recordInvocation(devcortexDir, {
        agent: 'spec-reviewer',
        phase: phaseNumber,
        model: specModel || 'inherit',
        input_tokens: Math.ceil(specPrompt.length / 4),
        output_tokens: Math.ceil(specPrompt.length / 4 * 0.5)
      });
    } catch { /* cost tracking is non-fatal */ }

    // If spec-only, return just the spec review pass
    if (specOnly) {
      try { syncPhaseStatus(state, 'reviewing', phaseNumber); } catch { /* may already be reviewing or later */ }
      writeState(devcortexDir, state);

      const result = {
        action: 'spawn-spec-reviewer',
        phase: phaseNumber,
        prompt: specPrompt,
        model: specModel,
        outputPath: specReviewPath,
        pass: 'spec-compliance',
        nextAction: '/devcortex:review --quality-only'
      };

      const humanLines = [
        prefix(`Spec compliance review for Phase ${phaseNumber} (Pass 1 of 2)`),
        prefix(`Model: ${specModel}`),
        prefix(`Output: ${specReviewPath}`),
        '',
        `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-spec-reviewer', specModel)}) to spawn the spec reviewer.`,
        'This pass verifies implementation against plan must_haves.',
        '',
        'After the spec reviewer completes, run quality review: npx devcortex review --quality-only --phase ' + phaseNumber,
        '',
        specPrompt
      ];

      output(result, humanLines.join('\n'));
      return result;
    }
  }

  // === Pass 2: Code Quality Review ===
  const template = loadTemplateWithOverlay('reviewer', framework);

  const basePrompt = interpolate(template, {
    stack_expertise: generateExpertise(devcortexDir, 'reviewer'),
    summary_content: summaryContent,
    output_path: reviewPath,
    phase: String(phaseNumber),
    plan_number: 'all'
  });

  // Enrich with specialist context and error history
  const phaseName = state.phase?.phases?.find(p => p.number === phaseNumber)?.name || '';
  const specialistCtx = buildSpecialistContext(devcortexDir, phaseName);
  const errorHistory = compileErrorPatterns(devcortexDir, phaseNumber - 1);
  const memoryCtx = memoryEnabled(devcortexDir) ? buildMemoryContext(devcortexDir) : '';
  const extras = [specialistCtx, errorHistory.summary, memoryCtx].filter(Boolean).join('\n\n');
  const prompt = extras ? basePrompt + '\n\n' + extras : basePrompt;

  // Get reviewer agent metadata
  const reviewerAgent = getAgent('reviewer');
  const model = resolveModel('reviewer', state);

  // Budget check: verify spending is allowed before spawning reviewer
  try {
    const inputTokens = estimateTokens(prompt);
    const outputTokens = Math.ceil(inputTokens * 0.5);
    const spendCheck = canSpend(devcortexDir, inputTokens * 0.000015 + outputTokens * 0.000075);
    if (!spendCheck.allowed) {
      error(`Budget exceeded: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
    }
    if (spendCheck.reason) {
      output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
    }
  } catch { /* cost tracking failure is non-fatal */ }

  // Log spawn event
  logEvent(devcortexDir, phaseNumber, {
    type: 'spawn',
    agent: 'reviewer',
    phase: phaseNumber
  });

  // Update state
  try { syncPhaseStatus(state, 'reviewing', phaseNumber); } catch { /* may already be reviewing or later */ }
  writeState(devcortexDir, state);

  // Record reviewer invocation for cost tracking
  try {
    recordInvocation(devcortexDir, {
      agent: 'reviewer',
      phase: phaseNumber,
      model: model || 'inherit',
      input_tokens: Math.ceil(prompt.length / 4),
      output_tokens: Math.ceil(prompt.length / 4 * 0.5)
    });
  } catch { /* cost tracking is non-fatal */ }

  const passLabel = qualityOnly ? 'Pass 2 of 2' : 'Full review (Pass 1 + Pass 2)';

  const result = {
    action: 'spawn-reviewer',
    phase: phaseNumber,
    prompt,
    model,
    outputPath: reviewPath,
    pass: qualityOnly ? 'quality-only' : 'full',
    nextAction: '/devcortex:verify'
  };

  const humanLines = [
    prefix(`Code review for Phase ${phaseNumber} (${passLabel})`),
    prefix(`Model: ${model}`),
    prefix(`Output: ${reviewPath}`),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-reviewer', model)}) to spawn the reviewer.`,
    'Do NOT review the code yourself. The reviewer agent has framework-specific expertise.',
    '',
    'After the reviewer agent completes, run: npx devcortex review --result --phase ' + phaseNumber,
    'This finalizes the review status and advances the pipeline.',
    '',
    prompt
  ];

  output(result, humanLines.join('\n'));
  return result;
}

/**
 * Handle --result flag: finalize review status based on REVIEW.md.
 * Called after reviewer agent writes REVIEW.md.
 */
function handleResult(devcortexDir, state, args) {
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  const reviewPath = phaseDir ? path.join(phaseDir, 'REVIEW.md') : null;

  if (!reviewPath || !fs.existsSync(reviewPath)) {
    error('No REVIEW.md found. Run /devcortex:review first to spawn the reviewer agent.');
    return { action: 'error', error: 'no-review', recovery: "Run 'devcortex review' first to spawn the reviewer agent" };
  }

  // Parse review status from YAML frontmatter only (not body content)
  const content = fs.readFileSync(reviewPath, 'utf8').replace(/\r\n/g, '\n');
  const fmBlock = content.match(/^---\s*\n([\s\S]*?)\n---/);
  const searchBlock = fmBlock ? fmBlock[1] : content;
  const statusRegex = fmBlock
    ? /^status:\s*(pass(?:ed)?|needs-work|critical)/im
    : /^status:\s*(pass(?:ed)?|needs-work|critical)\s*$/im;
  const statusMatch = searchBlock.match(statusRegex);
  const rawStatus = statusMatch ? statusMatch[1].toLowerCase() : null;
  const reviewStatus = rawStatus === 'pass' ? 'passed' : rawStatus;
  if (!reviewStatus) {
    error('REVIEW.md has no valid status field (expected: passed|needs-work|critical). Treating as needs-work.');
  }
  const effectiveStatus = reviewStatus || 'needs-work';

  if (effectiveStatus === 'critical' || effectiveStatus === 'needs-work') {
    // Two-step transition: ensure we go through 'reviewing' first if needed
    try { syncPhaseStatus(state, 'reviewing', phaseNumber); } catch { /* may already be reviewing or later */ }
    try { syncPhaseStatus(state, 'review-failed', phaseNumber); } catch { /* may already be review-failed */ }
    writeState(devcortexDir, state);
    const severity = effectiveStatus === 'critical' ? 'critical issues' : 'quality issues that need fixing';
    error(`Review found ${severity}. Fix them and re-run /devcortex:review.`);
    output({ action: 'review-failed', phase: phaseNumber, status: effectiveStatus }, '');
    return { action: 'review-failed', phase: phaseNumber, status: effectiveStatus, nextAction: '/devcortex:execute' };
  }

  // Two-step transition: ensure we go through 'reviewing' first if needed
  try { syncPhaseStatus(state, 'reviewing', phaseNumber); } catch { /* may already be reviewing or later */ }
  try { syncPhaseStatus(state, 'reviewed', phaseNumber); } catch { /* may already be reviewed or later */ }
  writeState(devcortexDir, state);

  const result = {
    action: 'review-complete',
    phase: phaseNumber,
    status: effectiveStatus,
    nextAction: '/devcortex:verify'
  };

  output(result, [
    prefix(`Review complete: ${reviewStatus}`),
    pipelineGate(`npx devcortex verify --phase ${phaseNumber}`)
  ].join('\n'));

  return result;
}

module.exports = { run };
