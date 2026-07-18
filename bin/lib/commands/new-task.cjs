'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseArgs } = require('node:util');
const { readState, atomicWriteSync } = require('../state.cjs');
const { resolveModel, agentToolRef } = require('../agents.cjs');
const { logEvent } = require('../logger.cjs');
const { output, error, prefix, pipelineGate, requirePassedReview } = require('../core.cjs');
const { recordInvocation, estimateTokens } = require('../cost.cjs');
const { padPhaseNumber } = require('../phase-utils.cjs');
const { checkResearchGate } = require('../research-gate.cjs');
const { withRegistry, findActive, upsertActive, moveToHistory } = require('../task-registry.cjs');
const { isGitRepo, createTaskWorktree, mergeWorktree, cleanupWorktree } = require('../worktree.cjs');
const { openLedger, resume, renderDigest } = require('../ledger.cjs');

// --- ledger helpers --------------------------------------------------------
// The ledger is an optimization, never a hard dependency: every call is
// best-effort and a failure must never break the pipeline.

function projectRoot(devcortexDir) { return path.dirname(devcortexDir); }

function ledgerRecord(devcortexDir, entry) {
  let l;
  try {
    l = openLedger();
    l.record({ projectPath: projectRoot(devcortexDir), ...entry });
  } catch { /* non-fatal */ } finally { try { l && l.close(); } catch { /* ignore */ } }
}

function ledgerArtifact(devcortexDir, task, kind, filePath) {
  let l;
  try {
    if (!fs.existsSync(filePath)) return;
    const digest = crypto.createHash('sha1')
      .update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);
    l = openLedger();
    l.recordArtifact({ projectPath: projectRoot(devcortexDir), task, kind, path: filePath, digest });
  } catch { /* non-fatal */ } finally { try { l && l.close(); } catch { /* ignore */ } }
}

/** Find a task directory by number. @returns {string|null} */
function findTaskDir(devcortexDir, taskNum) {
  const tasksDir = path.join(devcortexDir, 'tasks');
  if (!fs.existsSync(tasksDir)) return null;
  const padded = padPhaseNumber(taskNum);
  const match = fs.readdirSync(tasksDir).find(d => d.startsWith(padded + '-'));
  return match ? path.join(tasksDir, match) : null;
}

/** An explicitly-supplied task number (positional int or --task), else null. */
function explicitTarget(values, positionals) {
  const fromPositional = positionals.find(p => /^\d+$/.test(p));
  if (fromPositional) return parseInt(fromPositional, 10);
  if (values.task) return parseInt(values.task, 10);
  return null;
}

/** Target for continue/switch/merge: explicit number, else the focused task. */
function resolveTarget(values, positionals, state) {
  return explicitTarget(values, positionals) ?? state.tasks?.current ?? null;
}

async function run(args = [], opts = {}) {
  const { values, positionals } = parseArgs({
    args,
    options: {
      research: { type: 'boolean', default: false },
      light: { type: 'boolean', default: false },
      parallel: { type: 'boolean', default: false },
      complete: { type: 'boolean', default: false },
      continue: { type: 'boolean', default: false },
      switch: { type: 'boolean', default: false },
      merge: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      promote: { type: 'string' },
      task: { type: 'string' },
      profile: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state || !state.project?.initialized) {
    error("Project not initialized. Run '/devcortex:new-project' first.");
    return { action: 'error', error: 'not-initialized', recovery: "Run 'devcortex new-project' to initialize the project" };
  }

  // --profile <max|balanced|budget|draft>: select a model routing profile.
  // NOTE: this persists to devcortex.json (agents.profile), so it is
  // session/config-scoped — it changes model routing for ALL subsequent agents
  // in this project, not just this task. Per-task model isolation is future work.
  if (values.profile != null) {
    const allowed = ['max', 'balanced', 'budget', 'draft'];
    if (!allowed.includes(values.profile)) {
      error(`--profile must be one of: ${allowed.join(', ')}`);
      return { action: 'error', error: 'invalid-profile', recovery: `Use one of: ${allowed.join(', ')}` };
    }
    try {
      const { setConfig } = require('../config.cjs');
      setConfig(devcortexDir, 'agents.profile', values.profile);
      // Refresh in-memory state so downstream resolveModel() sees the new profile.
      Object.assign(state, readState(devcortexDir) || state);
    } catch (e) {
      error(`Failed to set model profile: ${e.message}`);
      return { action: 'error', error: 'profile-write-failed', message: e.message };
    }
  }

  if (values.list) return handleList(devcortexDir, state);
  // Bare --status shows ALL active tasks; --status N shows just task N.
  if (values.status) return handleStatus(devcortexDir, state, explicitTarget(values, positionals));
  if (values.switch) return handleSwitch(devcortexDir, state, resolveTarget(values, positionals, state));
  if (values.merge) return handleMerge(devcortexDir, state, resolveTarget(values, positionals, state), values.force);

  if (values.promote) {
    const taskNum = parseInt(values.promote, 10);
    if (isNaN(taskNum) || taskNum < 1) {
      error("--promote requires a valid task number. Usage: devcortex new-task --promote <N>");
      return { action: 'error', error: 'invalid-task-number', recovery: "Provide a valid positive task number: --promote <N>" };
    }
    return handlePromote(devcortexDir, state, taskNum);
  }

  if (values.complete) {
    const desc = positionals.filter(p => !/^\d+$/.test(p)).join(' ').trim();
    if (desc) {
      error("--complete cannot be combined with a task description. Use it standalone: devcortex new-task --complete [N]");
      return { action: 'error', error: 'invalid-usage', recovery: "Use --complete without a description to force-complete a task" };
    }
    return handleContinue(devcortexDir, state, resolveTarget(values, positionals, state), { forceComplete: true, force: values.force });
  }

  if (values.continue) {
    return handleContinue(devcortexDir, state, resolveTarget(values, positionals, state), {});
  }

  // New task creation
  const description = positionals.join(' ').trim();
  if (!description) {
    error("Usage: devcortex new-task \"description\" [--light] [--parallel] [--complete]");
    return { action: 'error', error: 'no-description', recovery: "Provide a task description: devcortex new-task \"your description here\"" };
  }

  return handleNewTask(devcortexDir, state, description, values);
}

function handleNewTask(devcortexDir, state, description, options) {
  const isParallel = !!options.parallel;

  // Parallel tasks REQUIRE git (worktree isolation is what makes concurrent
  // execution safe). Reject early with a clear message rather than racing.
  if (isParallel && !isGitRepo(projectRoot(devcortexDir))) {
    error("--parallel requires a git repository (each parallel task runs in its own worktree). Initialize git first, or omit --parallel.");
    return { action: 'error', error: 'not-a-git-repo', recovery: "Run 'git init' (and an initial commit), then retry with --parallel" };
  }

  // Sequential (non-parallel) tasks keep the original one-at-a-time guard so the
  // legacy single-task UX is unchanged. Parallel tasks bypass it by design.
  if (!isParallel && state.tasks && state.tasks.current != null) {
    const activeTask = findActive(state, state.tasks.current);
    if (activeTask && activeTask.status !== 'complete') {
      error(`Task #${state.tasks.current} is still active (${activeTask.status}). Continue it with /devcortex:new-task --continue, switch focus with --switch N, run it in parallel with --parallel, or remove it: devcortex remove task ${state.tasks.current} --confirm`);
      return { action: 'error', error: 'task-active', activeTask: state.tasks.current, recovery: `Add --parallel to run concurrently, or remove: devcortex remove task ${state.tasks.current} --confirm` };
    }
  }

  const slug = description
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'task';

  // Reserve the task number atomically under the registry lock so two parallel
  // `new-task` invocations never grab the same number.
  const reservation = withRegistry(devcortexDir, (s) => {
    const taskNum = (s.tasks.count || 0) + 1;
    s.tasks.count = taskNum;
    s.tasks.active.push({ num: taskNum, slug, status: 'initialized', description, parallel: isParallel });
    // First active task (or any sequential task) becomes the focused one.
    if (s.tasks.current == null || !isParallel) s.tasks.current = taskNum;
    return { taskNum };
  });
  const taskNum = reservation.taskNum;

  const taskDir = path.join(devcortexDir, 'tasks', `${padPhaseNumber(taskNum)}-${slug}`);
  if (fs.existsSync(taskDir) && fs.existsSync(path.join(taskDir, 'task.json'))) {
    for (const f of fs.readdirSync(taskDir).filter(f => f.endsWith('.md'))) {
      fs.unlinkSync(path.join(taskDir, f));
    }
  }
  fs.mkdirSync(taskDir, { recursive: true });

  // Provision an isolated worktree for parallel tasks.
  let worktree = null;
  if (isParallel) {
    try {
      const wt = createTaskWorktree(projectRoot(devcortexDir), taskNum, slug);
      worktree = { path: wt.worktreePath, branch: wt.branch, name: wt.name };
      withRegistry(devcortexDir, (s) => upsertActive(s, taskNum, { worktree: wt.worktreePath, branch: wt.branch }));
    } catch (e) {
      // Roll back the reservation so a failed provision doesn't leak an entry.
      withRegistry(devcortexDir, (s) => { s.tasks.active = s.tasks.active.filter(t => t.num !== taskNum); if (s.tasks.current === taskNum) s.tasks.current = null; });
      fs.rmSync(taskDir, { recursive: true, force: true });
      error(`Failed to provision worktree for parallel task: ${e.message}`);
      return { action: 'error', error: 'worktree-failed', message: e.message, recovery: "Check 'git worktree list' for conflicts, prune with 'git worktree prune', then retry" };
    }
  }

  const mode = options.light ? 'light' : 'standard';
  const taskMeta = {
    num: taskNum, slug, description,
    created: new Date().toISOString(),
    status: 'initialized', mode, research: true,
    parallel: isParallel,
    worktree: worktree ? worktree.path : null,
    branch: worktree ? worktree.branch : null,
    parent_phase: state.phase?.current || null,
    promoted_to_phase: null, completed: null
  };
  atomicWriteSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2));

  logEvent(devcortexDir, 0, { type: 'task-init', task: taskNum, slug, description, mode, parallel: isParallel });
  ledgerRecord(devcortexDir, { task: taskNum, agent: 'cli', step: 'init', action: isParallel ? 'create-parallel' : 'create', summary: description, status: 'initialized' });

  const firstStep = mode === 'light' ? 'research' : 'discuss';
  const steps = buildStepInstructions(taskNum, slug, taskDir, devcortexDir, mode, options.research, description, worktree, state);

  // Cross-session recall: surface prior ledger work relevant to this task so the
  // agent starts with context instead of a blank slate. Best-effort, never fatal.
  let recallDigest = '';
  try {
    const { getConfig } = require('../config.cjs');
    if (getConfig(devcortexDir, 'ledger.fts') !== false) {
      const { renderRecall } = require('./recall.cjs');
      const rl = openLedger();
      const rows = rl.search(description, { projectPath: path.dirname(devcortexDir), limit: 6 })
        .filter(r => r.task !== taskNum);
      rl.close();
      recallDigest = renderRecall(description, rows.slice(0, 5));
    }
  } catch { /* recall is best-effort */ }

  const humanLines = [
    prefix(`Task #${taskNum} created: ${description}`),
    prefix(`Mode: ${mode}${isParallel ? ' + parallel (isolated worktree)' : ''} + research`),
    prefix(`Directory: .devcortex/tasks/${padPhaseNumber(taskNum)}-${slug}/`),
    worktree ? prefix(`Worktree: ${worktree.path}`) : '',
    worktree ? prefix(`Branch: ${worktree.branch}`) : '',
    '',
    prefix(`Pipeline: ${mode === 'light' ? 'research -> plan -> execute -> review -> complete' : 'discuss -> research -> plan -> execute -> review -> verify -> complete'}`),
    isParallel ? prefix('Parallel: run this task\'s pipeline as a background Task; merge with --merge ' + taskNum + ' when done.') : '',
    '',
    recallDigest ? '\n' + recallDigest + '\n' : '',
    prefix(`Next step: ${firstStep}`),
    '',
    steps[firstStep]
  ].filter(Boolean).join('\n');

  const result = {
    action: 'task-created', task: taskMeta, nextStep: firstStep,
    taskDir, worktree, steps, instructions: steps[firstStep],
    recall: recallDigest || undefined
  };
  output(result, humanLines);
  return result;
}

function buildStepInstructions(taskNum, slug, taskDir, devcortexDir, mode, research, description, worktree, state) {
  const padded = padPhaseNumber(taskNum);
  const steps = {};
  // Resolve the model per agent so each spawn instruction carries the Agent-tool
  // alias (opus/sonnet/haiku/fable) when the active profile/config pins one.
  const ref = (subagentType, agentName) => agentToolRef(subagentType, resolveModel(agentName, state));
  const wtNote = worktree
    ? `\nISOLATION: This is a parallel task. Make ALL file edits inside its worktree:\n  ${worktree.path}\n  (branch: ${worktree.branch}). Run devcortex bookkeeping commands from the main project root.\n`
    : '';

  steps.discuss = [
    `## Step 1: Discuss — Task #${taskNum}`, '',
    `Discuss the architectural approach for: "${description}"`, wtNote,
    'Questions to explore:',
    '1. What is the best approach for this task?',
    '2. Are there existing patterns in the codebase to follow?',
    '3. What are the risks or edge cases?',
    '4. What dependencies does this have?', '',
    'After discussion, save decisions to:', `\`${taskDir}/CONTEXT.md\``, '',
    `IMPORTANT: If you need to explore the codebase, use the Agent tool (${ref('devcortex-researcher', 'researcher')}). Do NOT use other agent types.`, '',
    'Then run: `npx devcortex new-task --continue ' + taskNum + '`'
  ].filter(Boolean).join('\n');

  const researchStepNum = mode === 'light' ? 1 : 2;
  steps.research = [
    `## Step ${researchStepNum}: Research — Task #${taskNum}`, '',
    `Research the approach for: "${description}"`, wtNote,
    'Focus on:',
    '1. How does the existing codebase handle similar features?',
    '2. What are the best practices for this type of change?', '',
    'Save findings to:', `\`${taskDir}/RESEARCH.md\``, '',
    `IMPORTANT: Use the Agent tool (${ref('devcortex-researcher', 'researcher')}) to spawn the researcher. Do NOT use other agent types.`, '',
    'Then run: `npx devcortex new-task --continue ' + taskNum + '`'
  ].filter(Boolean).join('\n');

  const planStepNum = mode === 'light' ? 2 : 3;
  steps.plan = [
    `## Step ${planStepNum}: Plan — Task #${taskNum}`, '',
    `Create an execution plan for: "${description}"`, '',
    'Constraints:',
    '- Max 3-4 tasks (this is a focused task, not a full phase)',
    '- Target ~50% context budget',
    '- Each task should be atomic and testable',
    '- Include must_haves for verification', '',
    `Read context: \`${taskDir}/CONTEXT.md\` (if exists)`,
    `Read research: \`${taskDir}/RESEARCH.md\``, '',
    `Write plan to: \`${taskDir}/PLAN-1.md\``,
    'Use standard Devcortex plan format with YAML frontmatter.', '',
    `IMPORTANT: Use the Agent tool (${ref('devcortex-planner', 'planner')}) to spawn the planner. Do NOT use other agent types.`, '',
    'Then run: `npx devcortex new-task --continue ' + taskNum + '`'
  ].filter(Boolean).join('\n');

  const executeStepNum = mode === 'light' ? 3 : 4;
  steps.execute = [
    `## Step ${executeStepNum}: Execute — Task #${taskNum}`, '',
    `Execute the plan at: \`${taskDir}/PLAN-1.md\``, wtNote,
    'Instructions:',
    '- Follow the plan tasks sequentially',
    '- Make atomic commits per task' + (worktree ? ` on branch ${worktree.branch}` : ''),
    '- If a task fails, retry once then escalate', '',
    `Write summary to: \`${taskDir}/SUMMARY-1.md\``,
    'Include: key files modified, decisions made, Self-Check status.', '',
    `IMPORTANT: Use the Agent tool (${ref('devcortex-executor', 'executor')}) to spawn the executor. Do NOT use other agent types.`, '',
    'Then run: `npx devcortex new-task --continue ' + taskNum + '`',
    mode !== 'light' ? '\nTo skip verify and finish after review: `npx devcortex new-task --complete ' + taskNum + '`' : ''
  ].filter(Boolean).join('\n');

  if (mode !== 'light') {
    steps.verify = [
      `## Step 6: Verify — Task #${taskNum}`, '',
      `Verify the execution results against must_haves in: \`${taskDir}/PLAN-1.md\``, '',
      'Verification levels:',
      '1. EXISTS: Files exist and are non-empty',
      '2. SUBSTANTIVE: Contains real implementation (no stubs)',
      '3. WIRED: Properly imported and consumed', '',
      `Write results to: \`${taskDir}/VERIFICATION.md\``, '',
      `IMPORTANT: Use the Agent tool (${ref('devcortex-verifier', 'verifier')}) to spawn the verifier. Do NOT use other agent types.`, '',
      'Then run: `npx devcortex new-task --continue ' + taskNum + '`', '',
      'To skip and finish: `npx devcortex new-task --complete ' + taskNum + '`'
    ].join('\n');
  }

  const reviewStepNum = mode === 'light' ? 4 : 5;
  steps.review = [
    `## Step ${reviewStepNum}: Review — Task #${taskNum}`, '',
    `Run code review on executed work before verification.`, '',
    `Run: \`npx devcortex review --task ${taskNum}\``, '',
    'Devcortex will spawn a reviewer agent that checks:',
    '- Code quality and DRY (no unnecessary abstractions)',
    '- Framework best practices',
    '- Over-engineering detection',
    '- Project code style consistency',
    '- Confidence-based filtering (only real issues, ≥80%)', '',
    'MANDATORY: Do NOT skip review because changes seem "small" or "trivial".', '',
    `IMPORTANT: Use the Agent tool (${ref('devcortex-reviewer', 'reviewer')}) to spawn the reviewer. Do NOT use other agent types.`, '',
    'Then run: `npx devcortex new-task --continue ' + taskNum + '`', '',
    'Escape hatch (skip remaining steps): `npx devcortex new-task --complete ' + taskNum + '`'
  ].join('\n');

  const completeStepNum = mode === 'light' ? 5 : 7;
  steps.complete = [
    `## Step ${completeStepNum}: Complete — Task #${taskNum}`, '',
    'Task completion options:', '',
    '**Option A: Keep as standalone task**',
    '`npx devcortex new-task --continue ' + taskNum + '` (will auto-complete)', '',
    '**Option B: Promote to roadmap phase**',
    `\`npx devcortex new-task --promote ${taskNum}\``,
    'This adds the task as a new phase in ROADMAP.md.',
    worktree ? '\n**Parallel task:** merge its branch back and clean up the worktree:\n`npx devcortex new-task --merge ' + taskNum + '`' : '',
    '', 'Commit suggestion:',
    `\`git add -A && git commit -m "feat(task-${padded}): ${slug}"\``
  ].filter(Boolean).join('\n');

  return steps;
}

function handleContinue(devcortexDir, state, taskNum, opts = {}) {
  if (!taskNum) {
    error("No active task. Start one with: devcortex new-task \"description\", or target one: --continue N");
    return { action: 'error', error: 'no-active-task', recovery: "Start a new task or pass a task number: devcortex new-task --continue N" };
  }

  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Task #${taskNum} directory not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex new-task --list' to see available tasks" };
  }

  let taskMeta;
  try {
    taskMeta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8'));
  } catch {
    error(`Corrupt task.json. Run: devcortex remove task ${taskNum} --confirm to clean up, then recreate`);
    return { action: 'error', error: 'corrupt-task-meta', recovery: `Run: devcortex remove task ${taskNum} --confirm to clean up, then recreate` };
  }

  const worktree = taskMeta.worktree ? { path: taskMeta.worktree, branch: taskMeta.branch } : null;

  const hasContext = fs.existsSync(path.join(taskDir, 'CONTEXT.md'));
  const hasResearch = (() => {
    const p = path.join(taskDir, 'RESEARCH.md');
    if (!fs.existsSync(p)) return false;
    try { return fs.statSync(p).size > 10; } catch { return false; }
  })();
  const hasPlan = fs.existsSync(path.join(taskDir, 'PLAN-1.md'));
  const hasSummary = fs.existsSync(path.join(taskDir, 'SUMMARY-1.md')) ||
    fs.readdirSync(taskDir).some(f => /^SUMMARY-\d+\.md$/i.test(f));
  const hasReview = requirePassedReview(taskDir).passed;
  const hasVerification = fs.existsSync(path.join(taskDir, 'VERIFICATION.md'));
  const isLight = taskMeta.mode === 'light';

  // Record artifact pointers as they appear (cheap, idempotent).
  if (hasContext) ledgerArtifact(devcortexDir, taskNum, 'context', path.join(taskDir, 'CONTEXT.md'));
  if (hasResearch) ledgerArtifact(devcortexDir, taskNum, 'research', path.join(taskDir, 'RESEARCH.md'));
  if (hasPlan) ledgerArtifact(devcortexDir, taskNum, 'plan', path.join(taskDir, 'PLAN-1.md'));
  if (hasSummary) ledgerArtifact(devcortexDir, taskNum, 'summary', path.join(taskDir, 'SUMMARY-1.md'));
  if (hasVerification) ledgerArtifact(devcortexDir, taskNum, 'verification', path.join(taskDir, 'VERIFICATION.md'));

  if (opts.forceComplete && hasSummary) {
    const reviewGate = requirePassedReview(taskDir);
    if (!reviewGate.passed) {
      return {
        action: 'review-needed', task: taskNum, reason: reviewGate.reason,
        nextAction: `npx devcortex review --task ${taskNum}`,
        instruction: `Code review is required before completing. Run the review step now.`,
        humanText: `[devcortex] Review required before completion. Please run code review for task ${taskNum}.`
      };
    }
    return handleTaskComplete(devcortexDir, state, taskNum, taskDir, taskMeta);
  }
  if (opts.forceComplete && !hasSummary) {
    error("Cannot force-complete: no SUMMARY-1.md found. Execute the task first.");
    return { action: 'error', error: 'no-summary', recovery: "Run the execute step first, then use --complete" };
  }

  let nextStep, newStatus;
  if (!hasContext && !isLight) { nextStep = 'discuss'; newStatus = 'discussing'; }
  else if (!hasResearch) { nextStep = 'research'; newStatus = 'researching'; }
  else if (!hasPlan) {
    const researchCheck = checkResearchGate(taskDir, isLight ? 'quick' : 'standard');
    if (!researchCheck.passed) {
      const gateResult = {
        action: 'research-needed', task: taskNum, reason: researchCheck.reason,
        feedback: researchCheck.feedback, nextAction: `/devcortex:new-task --continue ${taskNum}`,
        instruction: 'Research is mandatory. Spawn devcortex-researcher to analyze the codebase before planning.'
      };
      output(gateResult, prefix(`Research required: ${researchCheck.reason}`));
      return gateResult;
    }
    nextStep = 'plan'; newStatus = 'planning';
  }
  else if (!hasSummary) { nextStep = 'execute'; newStatus = 'executing'; }
  else if (!hasReview) { nextStep = 'review'; newStatus = 'reviewing'; }
  else if (!hasVerification && !isLight) { nextStep = 'verify'; newStatus = 'verifying'; }
  else { return handleTaskComplete(devcortexDir, state, taskNum, taskDir, taskMeta); }

  taskMeta.status = newStatus;
  atomicWriteSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2));

  // Registry status mirror — updated under lock so parallel tasks don't clobber.
  withRegistry(devcortexDir, (s) => upsertActive(s, taskNum, { slug: taskMeta.slug, status: newStatus }));

  const steps = buildStepInstructions(
    taskNum, taskMeta.slug, taskDir, devcortexDir,
    taskMeta.mode, taskMeta.research, taskMeta.description, worktree, state
  );

  logEvent(devcortexDir, 0, { type: 'task-continue', task: taskNum, step: nextStep });
  ledgerRecord(devcortexDir, { task: taskNum, agent: stepAgent(nextStep), step: nextStep, action: 'enter-step', status: newStatus });

  if (nextStep === 'execute' && hasPlan) {
    try {
      const planContent = fs.readFileSync(path.join(taskDir, 'PLAN-1.md'), 'utf8');
      const inputTokens = estimateTokens(planContent);
      recordInvocation(devcortexDir, {
        agent: 'executor', phase: 0, plan: '01',
        model: 'inherit', input_tokens: inputTokens, output_tokens: Math.ceil(inputTokens * 0.4)
      });
    } catch { /* non-fatal */ }
  }

  const humanLines = [
    prefix(`Task #${taskNum}: ${taskMeta.description}`),
    worktree ? prefix(`Worktree: ${worktree.path} (${worktree.branch})`) : '',
    prefix(`Status: ${newStatus}`),
    prefix(`Next step: ${nextStep}`), '',
    steps[nextStep],
    nextStep === 'review' ? pipelineGate(`npx devcortex review --task ${taskNum}`) : ''
  ].filter(Boolean).join('\n');

  output({ action: 'task-continue', task: taskMeta, nextStep, instructions: steps[nextStep] }, humanLines);
  return { action: 'task-continue', task: taskMeta, nextStep };
}

function stepAgent(step) {
  return ({
    discuss: 'devcortex-researcher', research: 'devcortex-researcher', plan: 'devcortex-planner',
    execute: 'devcortex-executor', review: 'devcortex-reviewer', verify: 'devcortex-verifier'
  })[step] || 'cli';
}

function handleTaskComplete(devcortexDir, state, taskNum, taskDir, taskMeta) {
  taskMeta.status = 'complete';
  taskMeta.completed = new Date().toISOString();
  atomicWriteSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2));

  withRegistry(devcortexDir, (s) => moveToHistory(s, taskNum, {
    slug: taskMeta.slug, description: taskMeta.description, mode: taskMeta.mode,
    completed: taskMeta.completed, promoted_to_phase: null,
    branch: taskMeta.branch || null, merged: false
  }));

  logEvent(devcortexDir, 0, { type: 'task-complete', task: taskNum, slug: taskMeta.slug });
  ledgerRecord(devcortexDir, { task: taskNum, agent: 'cli', step: 'complete', action: 'complete', status: 'complete' });

  const padded = padPhaseNumber(taskNum);
  const humanLines = [
    prefix(`Task #${taskNum} complete: ${taskMeta.description}`), '',
    prefix('Options:'),
    prefix('  1. Keep as standalone task (done!)'),
    prefix(`  2. Promote to roadmap phase: devcortex new-task --promote ${taskNum}`),
    taskMeta.branch ? prefix(`  3. Merge worktree branch back: devcortex new-task --merge ${taskNum}`) : '',
    '',
    prefix(`Suggested commit: git add -A && git commit -m "feat(task-${padded}): ${taskMeta.slug}"`)
  ].filter(Boolean).join('\n');

  output({ action: 'task-complete', task: taskMeta, promote_command: `devcortex new-task --promote ${taskNum}` }, humanLines);
  return { action: 'task-complete', task: taskMeta };
}

function handleSwitch(devcortexDir, state, taskNum) {
  if (!taskNum) {
    error("Usage: devcortex new-task --switch <N>");
    return { action: 'error', error: 'no-target', recovery: "Provide a task number: --switch N" };
  }
  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Task #${taskNum} not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex new-task --list' to see tasks" };
  }
  try {
    withRegistry(devcortexDir, (s) => {
      if (!findActive(s, taskNum)) throw new Error(`Task #${taskNum} is not active (already completed or removed).`);
      s.tasks.current = taskNum;
    });
  } catch (e) {
    error(e.message);
    return { action: 'error', error: 'not-active', recovery: "Pick an active task from 'devcortex new-task --list'" };
  }
  ledgerRecord(devcortexDir, { task: taskNum, agent: 'cli', step: 'switch', action: 'focus' });
  const humanLines = [prefix(`Focus switched to task #${taskNum}.`), prefix(`Continue it with: devcortex new-task --continue ${taskNum}`)].join('\n');
  output({ action: 'task-switched', current: taskNum }, humanLines);
  return { action: 'task-switched', current: taskNum };
}

function handleMerge(devcortexDir, state, taskNum, force) {
  if (!taskNum) {
    error("Usage: devcortex new-task --merge <N>");
    return { action: 'error', error: 'no-target', recovery: "Provide a task number: --merge N" };
  }
  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Task #${taskNum} not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex new-task --list' to see tasks" };
  }
  let taskMeta;
  try { taskMeta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8')); }
  catch { error('Corrupt task.json.'); return { action: 'error', error: 'corrupt-task-meta', recovery: 'Recreate the task' }; }

  if (!taskMeta.branch || !taskMeta.worktree) {
    error(`Task #${taskNum} is not a parallel task (no worktree to merge).`);
    return { action: 'error', error: 'not-parallel', recovery: 'Only --parallel tasks have a branch to merge' };
  }
  if (!force && taskMeta.status !== 'complete') {
    error(`Task #${taskNum} is not complete (status: ${taskMeta.status}). Finish it first, or use --force.`);
    return { action: 'error', error: 'task-not-complete', recovery: 'Complete the task, then merge — or pass --force' };
  }

  const root = projectRoot(devcortexDir);
  const merged = mergeWorktree(root, taskMeta.branch);
  if (!merged) {
    error(`Merge of ${taskMeta.branch} failed (likely conflicts). Resolve manually: git merge ${taskMeta.branch}`);
    ledgerRecord(devcortexDir, { task: taskNum, agent: 'cli', step: 'merge', action: 'merge', status: 'failed', summary: `merge ${taskMeta.branch} conflict` });
    return { action: 'error', error: 'merge-conflict', branch: taskMeta.branch, recovery: `Resolve conflicts: git merge ${taskMeta.branch}, then remove the worktree manually` };
  }

  cleanupWorktree(root, taskMeta.worktree);
  taskMeta.merged = true;
  atomicWriteSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2));
  withRegistry(devcortexDir, (s) => {
    const h = (s.tasks.history || []).find(t => t.num === taskNum);
    if (h) h.merged = true;
    if (findActive(s, taskNum)) upsertActive(s, taskNum, { merged: true });
  });

  logEvent(devcortexDir, 0, { type: 'task-merge', task: taskNum, branch: taskMeta.branch });
  ledgerRecord(devcortexDir, { task: taskNum, agent: 'cli', step: 'merge', action: 'merge', status: 'merged', summary: `merged ${taskMeta.branch}` });

  const humanLines = [
    prefix(`Task #${taskNum} merged: ${taskMeta.branch} → current branch`),
    prefix(`Worktree cleaned up: ${taskMeta.worktree}`)
  ].join('\n');
  output({ action: 'task-merged', task: taskNum, branch: taskMeta.branch }, humanLines);
  return { action: 'task-merged', task: taskNum, branch: taskMeta.branch };
}

function handleStatus(devcortexDir, state, taskNum) {
  let l;
  try { l = openLedger(); } catch { l = null; }
  try {
    const targets = taskNum ? [taskNum] : (state.tasks?.active || []).map(t => t.num);
    if (targets.length === 0) {
      output({ action: 'task-status', tasks: [] }, prefix('No active tasks.'));
      return { action: 'task-status', tasks: [] };
    }

    const lines = [prefix(`Task status${l ? ` (ledger: ${l.backend})` : ''}`)];
    const digests = [];
    for (const num of targets) {
      const entry = findActive(state, num) || (state.tasks.history || []).find(t => t.num === num);
      const digest = l ? resume(l, projectRoot(devcortexDir), num) : null;
      digests.push({ num, entry, digest });
      lines.push('');
      lines.push(prefix(`#${num} ${entry?.slug || ''} — ${entry?.status || 'unknown'}${entry?.parallel ? ' [parallel]' : ''}${entry?.branch ? ` (${entry.branch})` : ''}`));
      if (digest) {
        const block = renderDigest(digest);
        if (block) lines.push(block.split('\n').map(x => '  ' + x).join('\n'));
      }
    }
    const result = { action: 'task-status', tasks: digests.map(d => ({ num: d.num, status: d.entry?.status, digest: d.digest })) };
    output(result, lines.join('\n'));
    return result;
  } finally { try { l && l.close(); } catch { /* ignore */ } }
}

function handlePromote(devcortexDir, state, taskNum) {
  if (!state.phase || !Array.isArray(state.phase.phases)) {
    error("Project phases not initialized. Run '/devcortex:new-project' first.");
    return { action: 'error', error: 'no-phases', recovery: "Run 'devcortex new-project' to initialize the project with phases" };
  }
  const taskDir = findTaskDir(devcortexDir, taskNum);
  if (!taskDir) {
    error(`Task #${taskNum} not found.`);
    return { action: 'error', error: 'task-not-found', recovery: "Run 'devcortex new-task --list' to see available tasks" };
  }
  let taskMeta;
  try { taskMeta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8')); }
  catch {
    error('Corrupt task.json. Cannot promote. Recovery: check .devcortex/tasks/<task-dir>/task.json for valid JSON');
    return { action: 'error', error: 'corrupt-task-meta', recovery: "Fix or recreate .devcortex/tasks/<task-dir>/task.json with valid JSON" };
  }
  if (taskMeta.status && taskMeta.status !== 'complete' && taskMeta.status !== 'done') {
    error(`Task #${taskNum} is not complete (status: ${taskMeta.status}). Complete it first, then promote.`);
    return { action: 'error', error: 'task-not-complete', status: taskMeta.status, recovery: "Complete the task first with 'devcortex new-task --continue', then promote" };
  }

  try {
    const { parseRoadmap, insertPhase, writeRoadmap } = require('../roadmap.cjs');
    const roadmapPath = path.join(devcortexDir, 'ROADMAP.md');
    if (!fs.existsSync(roadmapPath)) {
      error("No ROADMAP.md found. Cannot promote without a roadmap.");
      return { action: 'error', error: 'no-roadmap', recovery: "Run 'devcortex new-project' to create a ROADMAP.md first" };
    }
    const roadmapData = parseRoadmap(devcortexDir);
    const afterPhase = state.phase?.current || roadmapData.phases.length;
    const updatedRoadmap = insertPhase(roadmapData, afterPhase, {
      name: taskMeta.description,
      goal: `Implement: ${taskMeta.description} (promoted from task #${taskNum})`,
      requirements: taskMeta.requirements || [],
      status: taskMeta.status === 'complete' ? 'Complete' : 'In Progress'
    });
    writeRoadmap(devcortexDir, updatedRoadmap);
    const newPhase = updatedRoadmap.phases.find(p => !roadmapData.phases.some(op => op.number === p.number));
    if (!newPhase) {
      error('Phase insertion failed: no new phase was created in roadmap.');
      return { action: 'error', error: 'promotion-insert-failed', recovery: "Check ROADMAP.md for formatting issues and try again" };
    }

    taskMeta.promoted_to_phase = newPhase ? newPhase.number : afterPhase;
    atomicWriteSync(path.join(taskDir, 'task.json'), JSON.stringify(taskMeta, null, 2));

    withRegistry(devcortexDir, (s) => {
      s.phase.total = updatedRoadmap.phases.length;
      if (!s.phase.phases.some(p => p.number === taskMeta.promoted_to_phase)) {
        s.phase.phases.push({
          number: taskMeta.promoted_to_phase, name: taskMeta.description,
          status: taskMeta.status === 'complete' ? 'complete' : 'pending',
          goal: newPhase ? newPhase.goal : taskMeta.description
        });
      }
      s.tasks.active = (s.tasks.active || []).filter(t => t.num !== taskNum);
      const historyEntry = (s.tasks.history || []).find(t => t.num === taskNum);
      if (historyEntry) historyEntry.promoted_to_phase = taskMeta.promoted_to_phase;
      else s.tasks.history.push({
        num: taskNum, slug: taskMeta.slug, description: taskMeta.description,
        mode: taskMeta.mode, completed: new Date().toISOString(),
        promoted_to_phase: taskMeta.promoted_to_phase
      });
      if (s.tasks.current === taskNum) s.tasks.current = null;
    });

    logEvent(devcortexDir, 0, { type: 'task-promote', task: taskNum, phase: taskMeta.promoted_to_phase });
    ledgerRecord(devcortexDir, { task: taskNum, agent: 'cli', step: 'promote', action: 'promote', summary: `phase ${taskMeta.promoted_to_phase}` });

    const phaseSlug = taskMeta.slug;
    const phaseNum = taskMeta.promoted_to_phase;
    const phasePadded = Number.isInteger(phaseNum) ? padPhaseNumber(phaseNum) : String(phaseNum);
    const phaseDir = path.join(devcortexDir, 'phases', `${phasePadded}-${phaseSlug}`);
    fs.mkdirSync(phaseDir, { recursive: true });
    for (const file of ['PLAN-1.md', 'SUMMARY-1.md', 'VERIFICATION.md', 'CONTEXT.md']) {
      const src = path.join(taskDir, file);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(phaseDir, file));
    }

    const humanLines = [
      prefix(`Task #${taskNum} promoted to Phase ${taskMeta.promoted_to_phase}`),
      prefix(`Phase: ${taskMeta.description}`),
      prefix(`Artifacts copied to: .devcortex/phases/${phasePadded}-${phaseSlug}/`),
      prefix('ROADMAP.md updated')
    ].join('\n');
    output({ action: 'task-promoted', task: taskMeta, phase: newPhase }, humanLines);
    return { action: 'task-promoted', task: taskMeta, phase: newPhase };
  } catch (e) {
    error(`Promotion failed: ${e.message}`);
    return { action: 'error', error: 'promotion-failed', message: e.message, recovery: "Check the error details and try again, or promote manually by editing ROADMAP.md" };
  }
}

function handleList(devcortexDir, state) {
  const tasks = state.tasks || { active: [], history: [], count: 0 };
  const lines = [prefix(`Tasks (${tasks.count} total)`)];

  if (tasks.active.length > 0) {
    lines.push('');
    lines.push(prefix('Active:'));
    for (const t of tasks.active) {
      const flags = [t.parallel ? 'parallel' : null, t.branch ? t.branch : null].filter(Boolean).join(', ');
      const focus = state.tasks.current === t.num ? ' *' : '';
      lines.push(prefix(`  #${t.num} ${t.slug} (${t.status})${flags ? ` [${flags}]` : ''}${focus}`));
    }
  }
  if (tasks.history.length > 0) {
    lines.push('');
    lines.push(prefix('Completed:'));
    for (const t of tasks.history.slice(-10)) {
      const promoted = t.promoted_to_phase ? ` -> Phase ${t.promoted_to_phase}` : '';
      const merged = t.merged ? ' (merged)' : (t.branch ? ' (unmerged)' : '');
      lines.push(prefix(`  #${t.num} ${t.slug}${promoted}${merged}`));
    }
  }
  if (tasks.count === 0) {
    lines.push(prefix('  No tasks yet. Create one: devcortex new-task "description"'));
  }

  const result = { action: 'task-list', tasks, current: tasks.current };
  output(result, lines.join('\n'));
  return result;
}

module.exports = { run };
