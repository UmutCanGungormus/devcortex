'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, atomicWriteSync, findPhaseDir } = require('../state.cjs');
const { loadTemplate, interpolate } = require('../templates.cjs');
const { resolveModel, agentToolRef } = require('../agents.cjs');
const { logEvent } = require('../logger.cjs');
const { output, error, success, prefix, pipelineGate, requirePassedReview } = require('../core.cjs');
const { generateExpertise } = require('../stack-expert.cjs');
const { checkResearchGate } = require('../research-gate.cjs');

/**
 * Generate a URL-safe slug from a description.
 * @param {string} text
 * @returns {string}
 */
function generateSlug(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, 40);
}

/**
 * Calculate the next quick task number by scanning .devcortex/quick/.
 * @param {string} quickDir
 * @returns {number}
 */
function calculateNextNum(quickDir) {
  try {
    if (!fs.existsSync(quickDir)) return 1;
    const existing = fs.readdirSync(quickDir)
      .filter(f => /^\d+-/.test(f))
      .map(f => parseInt(f.split('-')[0], 10))
      .filter(n => !isNaN(n) && n > 0);
    if (existing.length === 0) return 1;
    return Math.max(...existing) + 1;
  } catch {
    return 1;
  }
}

/**
 * Find a quick task directory by number.
 * @param {string} devcortexDir
 * @param {number} taskNum
 * @returns {string|null}
 */
function findTaskDir(devcortexDir, taskNum) {
  const quickDir = path.join(devcortexDir, 'quick');
  if (!fs.existsSync(quickDir)) return null;
  const match = fs.readdirSync(quickDir).find(d => d.startsWith(`${taskNum}-`));
  return match ? path.join(quickDir, match) : null;
}

/**
 * Parse --task N from args.
 * @param {string[]} args
 * @returns {number|null}
 */
function getTaskNum(args) {
  const idx = args.indexOf('--task');
  if (idx >= 0 && args[idx + 1]) {
    const num = parseInt(args[idx + 1], 10);
    return isNaN(num) ? null : num;
  }
  return null;
}

/**
 * Run the quick command.
 *
 * Steps (each triggered by flags):
 *   (default)           → Init + planner instructions
 *   --execute --task N  → Executor instructions
 *   --verify --task N   → Verifier instructions (--full only)
 *   --complete --task N → STATE.md update + commit instructions
 *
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

  if (!state.project || !state.project.initialized) {
    error("Project not initialized. Run '/devcortex:new-project' first.");
    return { action: 'error', error: 'not-initialized', recovery: "Run 'devcortex new-project' to initialize the project" };
  }

  // Route to step handlers
  if (args.includes('--complete')) {
    return handleComplete(args, devcortexDir, state);
  }
  if (args.includes('--verify')) {
    return handleVerify(args, devcortexDir, state);
  }
  if (args.includes('--execute')) {
    return handleExecute(args, devcortexDir, state);
  }

  // Default: init + planner
  return handleInit(args, devcortexDir, state);
}

/**
 * Step 1-2: Parse args, create task dir, generate planner instructions.
 */
function handleInit(args, devcortexDir, state) {
  let isFull = args.includes('--full');

  // Extract description (everything except flags and --task value)
  const filteredArgs = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--task') { i++; continue; } // skip --task and its value
    if (args[i].startsWith('--')) continue;
    filteredArgs.push(args[i]);
  }
  const desc = filteredArgs.join(' ').trim();

  // Check if resuming an existing task (--task N, returning from research)
  const existingTaskNum = getTaskNum(args);

  if (!desc && !existingTaskNum) {
    const humanText = [
      '[devcortex] Quick Task',
      '',
      'IMPORTANT: Use AskUserQuestion to ask what the user wants to do.',
      'Then run: npx devcortex quick "description here"'
    ].join('\n');

    const result = {
      action: 'ask-description',
      tool: 'AskUserQuestion',
      question: { question: 'What do you want to do?', header: 'Quick Task', options: [
        { label: 'Fix a bug', description: 'Fix an existing issue or error' },
        { label: 'Add a feature', description: 'Add new functionality' },
        { label: 'Refactor', description: 'Improve code quality without changing behavior' },
        { label: 'Update docs', description: 'Update documentation or README' }
      ], multiSelect: false },
      instruction: 'After getting description, run: npx devcortex quick "user description here"'
    };

    output(result, humanText);
    return result;
  }

  let nextNum, slug, taskDir;

  if (existingTaskNum) {
    // Resuming existing task (e.g. after research step)
    taskDir = findTaskDir(devcortexDir, existingTaskNum);
    if (!taskDir) {
      error(`Quick task ${existingTaskNum} not found.`);
      return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex quick' to create a new task" };
    }
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8'));
      nextNum = meta.num;
      slug = meta.slug;
      // Restore --full flag from stored metadata (not just CLI args)
      if (meta.full) isFull = true;
    } catch {
      error('Corrupt task.json.');
      return { action: 'error', error: 'corrupt-task', recovery: "Delete the task directory and recreate" };
    }

    // If RESEARCH.md already exists, skip researcher and fall through to planner.
    // If it does not exist, spawn researcher (handled below at the RESEARCH.md gate).
    // If PLAN-1.md already exists, route directly to execute instead of re-planning.
    if (fs.existsSync(path.join(taskDir, 'RESEARCH.md')) && fs.existsSync(path.join(taskDir, 'PLAN-1.md'))) {
      const executeCmd = `npx devcortex quick --execute --task ${nextNum}`;
      const humanText = [
        `[devcortex] Quick Task ${nextNum}: ${meta.description || 'task'}`,
        `[devcortex] Research and plan already exist — proceed to execute.`,
        '',
        `Run: ${executeCmd}`
      ].join('\n');
      const result = {
        action: 'already-planned',
        task: nextNum,
        taskDir,
        nextAction: executeCmd,
        instruction: `Task already planned. Run: ${executeCmd}`
      };
      output(result, humanText);
      return result;
    }
  } else {
    // Create new quick task directory
    const quickDir = path.join(devcortexDir, 'quick');
    fs.mkdirSync(quickDir, { recursive: true });
    nextNum = calculateNextNum(quickDir);
    slug = generateSlug(desc);
    taskDir = path.join(quickDir, `${nextNum}-${slug}`);
    fs.mkdirSync(taskDir, { recursive: true });

    // Save task metadata
    const taskMeta = { num: nextNum, slug, description: desc, full: isFull, created: new Date().toISOString() };
    atomicWriteSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2));
  }

  // Read description from metadata if resuming without description
  let effectiveDesc = desc;
  if (!effectiveDesc) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8'));
      effectiveDesc = meta.description || 'task';
    } catch { effectiveDesc = 'task'; }
  }

  // Research gate: MANDATORY before planning
  const researchPath = path.join(taskDir, 'RESEARCH.md');
  if (!fs.existsSync(researchPath)) {
    // First call: spawn researcher before planner
    const model = resolveModel('researcher', state);

    logEvent(devcortexDir, 0, { type: 'quick-init', task: nextNum, description: effectiveDesc, full: isFull, step: 'research' });

    const humanText = [
      `[devcortex] Quick Task ${nextNum}: ${effectiveDesc}`,
      '[devcortex] Research phase (mandatory)',
      `[devcortex] Directory: ${taskDir}`,
      '',
      `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-researcher', model)}) to spawn the researcher.`,
      'Do NOT research the task yourself.',
      '',
      `Write findings to: ${researchPath}`,
      '',
      `After researcher completes, run: npx devcortex quick --task ${nextNum}`
    ].join('\n');

    const result = {
      action: 'spawn-quick-researcher',
      task: nextNum,
      taskDir,
      slug,
      instruction: `Research the codebase for: "${effectiveDesc}". Write findings to ${researchPath}. Focus on: existing patterns, related code, potential impacts.`,
      model,
      nextAction: `npx devcortex quick --task ${nextNum}`
    };

    output(result, humanText);
    return result;
  }

  // RESEARCH.md exists — verify quality before proceeding to planner
  let researchSummary = '';
  let researchGateNote = '';
  try {
    researchSummary = fs.readFileSync(researchPath, 'utf8');
    const gateResult = checkResearchGate(taskDir, 'quick');
    if (!gateResult.passed) {
      // Research exists but quality insufficient — route back to researcher
      const humanText = [
        `[devcortex] Quick Task ${nextNum}: research quality insufficient (score: ${gateResult.score}/${25})`,
        `[devcortex] ${gateResult.reason}`,
        '',
        `Deepen research in: ${researchPath}`,
        `Then run: npx devcortex quick --task ${nextNum}`
      ].join('\n');
      return {
        action: 'research-deepen',
        task: nextNum,
        taskDir,
        score: gateResult.score,
        reason: gateResult.reason,
        nextAction: `npx devcortex quick --task ${nextNum}`,
        humanText
      };
    }
    researchGateNote = `[devcortex] Research loaded (score: ${gateResult.score})`;
  } catch { /* non-fatal */ }

  // Also check parent phase for additional context
  if (state.phase && state.phase.current) {
    const phaseDir = findPhaseDir(devcortexDir, state.phase.current);
    if (phaseDir) {
      const phaseSummaryPath = path.join(phaseDir, 'SUMMARY.md');
      if (fs.existsSync(phaseSummaryPath)) {
        try {
          const phaseSummary = fs.readFileSync(phaseSummaryPath, 'utf8');
          researchSummary = researchSummary + '\n\n---\n## Phase Context\n' + phaseSummary;
          researchGateNote += ` + phase ${state.phase.current} context`;
        } catch { /* non-fatal */ }
      }
    }
  }

  // Generate planner prompt using existing template + quick constraints
  const template = loadTemplate('planner');
  const prompt = interpolate(template, {
    phase_number: nextNum,
    phase_name: effectiveDesc,
    phase_goal: effectiveDesc,
    phase_requirements: 'Quick task — single focused deliverable',
    phase_depends_on: 'None',
    context_decisions: '_Quick mode: no CONTEXT.md required._',
    research_summary: researchSummary,
    output_dir: taskDir,
    phase_number_padded: String(nextNum).padStart(3, '0'),
    phase_slug: slug,
    stack_expertise: generateExpertise(devcortexDir, 'planner')
  });

  const quickConstraints = [
    '',
    '## Quick Mode Constraints',
    '',
    '- Create a SINGLE plan file: PLAN-1.md',
    '- Maximum 1-2 focused tasks',
    '- Target ~30% context budget (keep it small and focused)',
    '- Task should be atomic and self-contained',
    isFull ? '- MUST include must_haves in frontmatter (truths, artifacts, key_links)' : '',
    isFull ? '- Each task MUST have files, action, verify, done fields' : '',
    '',
    `Write plan to: ${path.join(taskDir, 'PLAN-1.md')}`,
    ''
  ].filter(Boolean).join('\n');

  const fullPrompt = prompt + quickConstraints;
  const model = resolveModel('planner', state);

  logEvent(devcortexDir, 0, { type: 'quick-init', task: nextNum, description: effectiveDesc, full: isFull, step: 'plan' });

  const humanText = [
    `[devcortex] Quick Task ${nextNum}: ${effectiveDesc}`,
    isFull ? '[devcortex] Full mode: plan checking + verification enabled' : '',
    researchGateNote || '',
    `[devcortex] Directory: ${taskDir}`,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-planner', model)}) to spawn the planner.`,
    'Do NOT plan the task yourself.',
    '',
    `After planner completes, run: npx devcortex quick --execute --task ${nextNum}`,
    '',
    fullPrompt
  ].filter(Boolean).join('\n');

  const result = {
    action: 'spawn-quick-planner',
    task: nextNum,
    taskDir,
    slug,
    isFull,
    prompt: fullPrompt,
    model,
    nextAction: `npx devcortex quick --execute --task ${nextNum}`
  };

  output(result, humanText);
  return result;
}

/**
 * Step 5: Generate executor instructions for a quick task.
 */
function handleExecute(args, devcortexDir, state) {
  const taskNum = getTaskNum(args);
  if (!taskNum) {
    error('--execute requires --task <number>');
    return { action: 'error', error: 'missing-task-number', recovery: "Provide a task number: --execute --task <N>" };
  }

  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Quick task ${taskNum} not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex quick' to see available tasks or create a new one" };
  }

  // Research gate: MANDATORY before execution
  const researchCheck = checkResearchGate(taskDir, 'quick');
  if (!researchCheck.passed) {
    let desc = 'unknown';
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8'));
      desc = meta.description || desc;
    } catch { /* ignore */ }
    return {
      action: 'research-needed',
      task: taskNum,
      reason: researchCheck.reason,
      nextAction: `/devcortex:quick "${desc}" --task ${taskNum}`,
      humanText: `[devcortex] Research required before execution: ${researchCheck.reason}`
    };
  }

  // Read plan (must exist and have substantive content)
  const planPath = path.join(taskDir, 'PLAN-1.md');
  if (!fs.existsSync(planPath)) {
    error(`Plan not found for task ${taskNum}. Run quick task init first.`);
    return { action: 'error', error: 'no-plan', recovery: "Run 'devcortex quick \"description\"' to initialize and plan the task first" };
  }

  const planContent = fs.readFileSync(planPath, 'utf8');
  if (planContent.trim().length < 20) {
    error(`Plan for task ${taskNum} is empty or too short. Re-run the planner.`);
    return { action: 'error', error: 'empty-plan', recovery: `Run 'devcortex quick --task ${taskNum}' to re-generate the plan` };
  }
  const summaryPath = path.join(taskDir, 'SUMMARY-1.md');

  // Load executor template
  const template = loadTemplate('executor');
  const prompt = interpolate(template, {
    plan_path: planPath,
    summary_path: summaryPath,
    plan_content: planContent,
    phase: `Q${taskNum}`,
    plan_number: '1',
    subsystem: `quick-${taskNum}`,
    stack_expertise: generateExpertise(devcortexDir, 'executor')
  });

  const model = resolveModel('executor', state);

  const nextCmd = `npx devcortex review --quick ${taskNum}`;

  logEvent(devcortexDir, 0, { type: 'quick-execute', task: taskNum });

  const humanText = [
    `[devcortex] Executing Quick Task ${taskNum}`,
    `[devcortex] Plan: ${planPath}`,
    `[devcortex] Summary: ${summaryPath}`,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-executor', model)}) to spawn the executor.`,
    'Do NOT execute the tasks yourself.',
    '',
    `After executor completes, run: ${nextCmd}`,
    pipelineGate(`npx devcortex review --quick ${taskNum}`),
    '',
    prompt
  ].filter(Boolean).join('\n');

  const result = {
    action: 'spawn-quick-executor',
    task: taskNum,
    planPath,
    summaryPath,
    prompt,
    model,
    nextAction: nextCmd
  };

  output(result, humanText);
  return result;
}

/**
 * Step 6: Generate verifier instructions (--full mode only).
 */
function handleVerify(args, devcortexDir, state) {
  const taskNum = getTaskNum(args);
  if (!taskNum) {
    error('--verify requires --task <number>');
    return { action: 'error', error: 'missing-task-number', recovery: "Provide a task number: --verify --task <N>" };
  }

  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Quick task ${taskNum} not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex quick' to see available tasks or create a new one" };
  }

  // Hard gate: review must be passed before verify (task's own REVIEW.md only, no phase fallback)
  const reviewCheck = requirePassedReview(taskDir);
  if (!reviewCheck.passed) {
    // Route to review step instead of erroring
    return {
      action: 'review-needed',
      task: taskNum,
      reason: reviewCheck.reason,
      nextAction: `npx devcortex review --quick ${taskNum}`,
      instruction: `Code review is required before verification. Run the review step now.`,
      humanText: `[devcortex] Review required before verification. Please run code review for task ${taskNum}.`
    };
  }

  const planPath = path.join(taskDir, 'PLAN-1.md');
  const verificationPath = path.join(taskDir, 'VERIFICATION-1.md');

  // Load verifier template
  const template = loadTemplate('verifier');

  // Extract must_haves from plan
  let mustHaves = 'No must_haves found in plan.';
  try {
    const planContent = fs.readFileSync(planPath, 'utf8');
    const truthsMatch = planContent.match(/truths:\s*\n((?:\s+-\s+"[^"]*"\n?)*)/);
    if (truthsMatch) {
      mustHaves = truthsMatch[0];
    }
  } catch { /* ignore */ }

  const { generateExpertise } = require('../stack-expert.cjs');
  const expertise = generateExpertise(devcortexDir, 'verifier');

  const prompt = interpolate(template, {
    must_haves: mustHaves,
    output_path: verificationPath,
    anti_pattern_results: 'No anti-pattern scan for quick tasks.',
    nyquist_section: 'Nyquist validation not applicable for quick tasks.',
    stack_expertise: expertise
  });

  const model = resolveModel('verifier', state);

  logEvent(devcortexDir, 0, { type: 'quick-verify', task: taskNum });

  const humanText = [
    `[devcortex] Verifying Quick Task ${taskNum}`,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-verifier', model)}) to spawn the verifier.`,
    '',
    `After verification, run: npx devcortex quick --complete --task ${taskNum}`,
    '',
    prompt
  ].join('\n');

  const result = {
    action: 'spawn-quick-verifier',
    task: taskNum,
    prompt,
    model,
    verificationPath,
    nextAction: `npx devcortex quick --complete --task ${taskNum}`
  };

  output(result, humanText);
  return result;
}

/**
 * Step 7-8: Update STATE.md and output commit instructions.
 */
function handleComplete(args, devcortexDir, state) {
  const taskNum = getTaskNum(args);
  if (!taskNum) {
    error('--complete requires --task <number>');
    return { action: 'error', error: 'missing-task-number', recovery: "Provide a task number: --complete --task <N>" };
  }

  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Quick task ${taskNum} not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex quick' to see available tasks or create a new one" };
  }

  // Read task metadata
  let meta = { description: 'Unknown task', full: false };
  try {
    meta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8'));
  } catch { /* ignore */ }

  // Execution evidence must exist before completing
  if (!fs.existsSync(path.join(taskDir, 'SUMMARY-1.md'))) {
    error(`Quick task ${taskNum} has no SUMMARY-1.md. Execute the task first.`);
    return { action: 'error', error: 'no-summary', recovery: `Run 'devcortex quick --execute --task ${taskNum}' first` };
  }

  // Review must be passed before completing (all modes, task's own REVIEW.md only, no phase fallback)
  const reviewCheck = requirePassedReview(taskDir);
  if (!reviewCheck.passed) {
    // Route to review step instead of erroring
    return {
      action: 'review-needed',
      task: taskNum,
      reason: reviewCheck.reason,
      nextAction: `npx devcortex review --quick ${taskNum}`,
      instruction: `Code review is required before completing. Run the review step now.`,
      humanText: `[devcortex] Review required before completion. Please run code review for task ${taskNum}.`
    };
  }

  // Full mode: verification must be completed before completing
  if (meta.full) {
    const verifyGatePath = path.join(taskDir, 'VERIFICATION-1.md');
    if (!fs.existsSync(verifyGatePath)) {
      error('Full mode requires verification before completion. Run: /devcortex:verify first.');
      output(
        { action: 'error', error: 'verify-required', nextAction: `/devcortex:quick --verify --task ${taskNum}`, recovery: `Run 'devcortex quick --verify --task ${taskNum}' before completing` },
        `[devcortex] BLOCKED: Run /devcortex:quick --verify --task ${taskNum} before quick --complete\n${pipelineGate('npx devcortex quick --verify --task ' + taskNum)}`
      );
      return { action: 'error', error: 'verify-required', nextAction: `/devcortex:quick --verify --task ${taskNum}`, recovery: `Run 'devcortex quick --verify --task ${taskNum}' before completing` };
    }
  }

  const date = new Date().toISOString().split('T')[0];
  const slug = path.basename(taskDir).replace(/^\d+-/, '');

  // Determine status
  let status = 'Done';
  if (meta.full) {
    const verPath = path.join(taskDir, 'VERIFICATION-1.md');
    if (fs.existsSync(verPath)) {
      const content = fs.readFileSync(verPath, 'utf8');
      const statusLine = content.match(/^status:\s*(.+)/im);
      const sv = statusLine ? statusLine[1].trim().toLowerCase() : '';
      if (sv === 'passed' || sv === 'pass') status = 'Verified';
      else if (sv === 'failed' || sv === 'fail') status = 'Failed';
      else if (sv === 'human_needed') status = 'Needs Review';
      else if (sv === 'gaps_found') status = 'Gaps';
    }
  }

  // Update quick task count in state (prevent double-complete)
  if (!state.quick) state.quick = { count: 0, history: [] };
  if (!Array.isArray(state.quick.history)) state.quick.history = [];
  if (state.quick.history.some(h => h.num === taskNum)) {
    output({ action: 'already-complete', task: taskNum }, prefix(`Quick task ${taskNum} already completed.`));
    return { action: 'already-complete', task: taskNum };
  }
  state.quick.count = (state.quick.count || 0) + 1;
  state.quick.history.push({ num: taskNum, description: meta.description || 'task', status, date: new Date().toISOString().slice(0, 10) });
  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, { type: 'quick-complete', task: taskNum, status });

  // Build commit file list
  const filesToCommit = [];
  for (const f of ['RESEARCH.md', 'PLAN-1.md', 'SUMMARY-1.md', 'REVIEW.md', 'VERIFICATION-1.md', 'task.json']) {
    if (fs.existsSync(path.join(taskDir, f))) {
      filesToCommit.push(path.relative(path.dirname(devcortexDir), path.join(taskDir, f)));
    }
  }
  filesToCommit.push('.devcortex/devcortex.json');
  filesToCommit.push('.devcortex/STATE.md');

  const humanText = [
    `[devcortex] Quick Task ${taskNum} Complete!`,
    '',
    `Task: ${meta.description}`,
    `Status: ${status}`,
    `Directory: ${taskDir}`,
    '',
    'Update STATE.md with a "Quick Tasks" section if not present, add this row:',
    `| ${taskNum} | ${meta.description} | ${date} | ${status} | [${taskNum}-${slug}](./quick/${taskNum}-${slug}/) |`,
    '',
    `Then commit: git add ${filesToCommit.join(' ')} && git commit -m "quick(${taskNum}): ${meta.description}"`,
    '',
    'Ready for next: /devcortex:quick or /devcortex:progress'
  ].join('\n');

  const result = {
    action: 'quick-complete',
    task: taskNum,
    description: meta.description,
    status,
    date,
    filesToCommit,
    commitMessage: `quick(${taskNum}): ${meta.description}`,
    nextAction: '/devcortex:quick'
  };

  output(result, humanText);
  return result;
}

module.exports = { run, generateSlug, calculateNextNum, findTaskDir };
