'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, syncPhaseStatus, validatePhaseOrder, findPhaseDir } = require('../state.cjs');
const { loadTemplate, interpolate, loadTemplateWithOverlay } = require('../templates.cjs');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { logEvent } = require('../logger.cjs');
const { output, error, pipelineGate } = require('../core.cjs');
const { recordInvocation, estimateTokens, canSpend, estimateCost } = require('../cost.cjs');
const { acquireLock, releaseLock } = require('../lock.cjs');
const { generateExpertise, getDetectedFramework } = require('../stack-expert.cjs');
const { padPhaseNumber } = require('../phase-utils.cjs');
const { createWorktree, cleanupWorktree, mergeWorktree, isGitRepo, addWorktree } = require('../worktree.cjs');
const { buildTestFeedbackSection } = require('../test-feedback.cjs');
const { buildSpecialistContext } = require('../agent-router.cjs');
const { compileErrorPatterns, buildPhaseTypeContext } = require('../error-patterns.cjs');
const { buildMemoryContext } = require('../session-memory.cjs');
const { memoryEnabled } = require('../memory-config.cjs');
const { getNextWave, buildWaveInstructions, buildParallelWaveContract, readWaveStatus, writeWaveStatus } = require('../wave-planner.cjs');
const { getPhasePlans } = require('../phase-manifest.cjs');
const { readTaskState, writeTaskState, initTaskState, markTaskVerified, markTaskFailed, getNextPendingTask, allTasksVerified, generateSummaryContent, extractTasksDetailed } = require('../task-state.cjs');

/**
 * Scan a phase directory for PLAN-*.md files and return them sorted.
 * @param {string} phaseDir
 * @returns {Array<{num: number, path: string, hasSummary: boolean}>}
 */
function scanPlans(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) return [];
  // Backed by the phase manifest cache — no directory rescan / PLAN-body read
  // when the phase directory signature is unchanged.
  return getPhasePlans(phaseDir).map(p => ({ num: p.num, path: p.path, hasSummary: p.hasSummary }));
}

/**
 * Extract task names from plan content.
 * @param {string} content - Plan file content
 * @returns {string[]}
 */
function extractTasks(content) {
  const tasks = [];
  const taskRegex = /<name>(.*?)<\/name>/g;
  let match;
  while ((match = taskRegex.exec(content)) !== null) {
    tasks.push(match[1].trim());
  }
  return tasks;
}

/**
 * Count task blocks in plan content using canonical <task> tag.
 * Single source of truth for task counting — used by both prompt generation and spot-check.
 * @param {string} planContent
 * @returns {number}
 */
function countPlanTasks(planContent) {
  return (planContent.match(/<task[\s>]/g) || []).length;
}

/**
 * Count completed tasks reported in SUMMARY content.
 * Tolerant parser: accepts markdown tables, bullet lists, or "N/M" patterns.
 * @param {string} summaryContent
 * @returns {number}
 */
function countCompletedTasks(summaryContent) {
  // Pattern 1: "Tasks Completed" or "Tasks Complete" table — count data rows (|...|...|)
  const tableMatch = summaryContent.match(/## Tasks Completed[\s\S]*?(?=\n## |\n---|$)/i);
  if (tableMatch) {
    const rows = tableMatch[0].split('\n').filter(l => {
      const trimmed = l.trim();
      return trimmed.startsWith('|') && !trimmed.includes('---') && !trimmed.toLowerCase().includes('task') && !trimmed.toLowerCase().includes('name') && trimmed.split('|').length >= 3;
    });
    if (rows.length > 0) return rows.length;
  }

  // Pattern 2: Bullet list "- Task N:" or "- [x] Task N" patterns
  const bulletTasks = summaryContent.match(/^[-*]\s+(?:\[x\]\s+)?(?:Task\s+\d+|✅)/gim);
  if (bulletTasks && bulletTasks.length > 0) return bulletTasks.length;

  // Pattern 3: Explicit "N/M tasks" or "completed N of M" pattern
  const ratioMatch = summaryContent.match(/(\d+)\s*\/\s*\d+\s*tasks/i) ||
                     summaryContent.match(/completed\s+(\d+)\s+(?:of|\/)\s*\d+/i);
  if (ratioMatch) return parseInt(ratioMatch[1], 10);

  // Pattern 4: Count commit hashes (each task should produce one commit)
  const commitHashes = summaryContent.match(/\b[0-9a-f]{7,}\b/g);
  if (commitHashes) return commitHashes.length;

  return 0; // Cannot determine — will not block (conservative)
}

/**
 * Spot-check a completed plan by verifying SUMMARY.md content.
 * Checks key files exist, Self-Check marker, and task completion count.
 *
 * @param {string} phaseDir - Phase directory path
 * @param {number} planNum - Plan number
 * @param {string} summaryPath - Path to SUMMARY.md
 * @param {number} [expectedTaskCount] - Expected task count from plan (0 = skip check)
 * @returns {{ passed: boolean, checks: Array<{check: string, file?: string, passed: boolean}> }}
 */
function spotCheckPlan(phaseDir, planNum, summaryPath, expectedTaskCount) {
  const checks = [];

  // Check SUMMARY.md exists
  if (!fs.existsSync(summaryPath)) {
    checks.push({ check: 'summary-exists', file: summaryPath, passed: false });
    return { passed: false, checks };
  }

  const content = fs.readFileSync(summaryPath, 'utf8');
  checks.push({ check: 'summary-exists', file: summaryPath, passed: true });

  // Check summary is non-empty
  const isNonEmpty = content.trim().length > 0;
  checks.push({ check: 'summary-non-empty', file: summaryPath, passed: isNonEmpty });

  const projectRoot = path.dirname(path.dirname(path.dirname(phaseDir)));
  const keyFiles = []; // existing key files, for the git ground-truth pass

  // Parse "Key Files" section and verify each file exists
  const keyFilesMatch = content.match(/## Key Files[\s\S]*?(?=\n## |\n---|$)/);
  if (keyFilesMatch) {
    const filePathRegex = /[-*]\s+`?([^\s`]+\.\w+)`?/g;
    let fileMatch;
    while ((fileMatch = filePathRegex.exec(keyFilesMatch[0])) !== null) {
      const filePath = fileMatch[1];
      // Only check paths that look like real file paths (not headers or descriptions)
      if (filePath.includes('/') || filePath.includes('.')) {
        const fullPath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
        // Guard against path traversal: resolved path must be within project root
        if (!fullPath.startsWith(projectRoot + path.sep) && fullPath !== projectRoot) {
          checks.push({ check: 'key-file-exists', file: filePath, passed: false });
          continue;
        }
        const exists = fs.existsSync(fullPath);
        checks.push({ check: 'key-file-exists', file: filePath, passed: exists });
        if (exists) keyFiles.push(filePath);
      }
    }
  }

  // Check for Self-Check: PASSED marker (case-insensitive to tolerate agent output variations)
  const hasSelfCheck = /self-check:\s*(?:pass|passed)(?:\s|$)/i.test(content);
  checks.push({ check: 'self-check-marker', passed: hasSelfCheck });

  // Check task completion count against expected (from plan)
  if (expectedTaskCount && expectedTaskCount > 0) {
    const completedCount = countCompletedTasks(content);
    // Strict: 100% task completion required (v7.36 council consensus: 75% still allowed skipping)
    // completedCount === 0 means we cannot determine count — conservative pass
    const taskCheckPassed = completedCount === 0 || completedCount >= expectedTaskCount;
    checks.push({
      check: 'task-completion-count',
      passed: taskCheckPassed,
      expected: expectedTaskCount,
      actual: completedCount
    });
  }

  // Also check key-files from frontmatter (template uses key-files: in YAML, not ## Key Files section)
  if (!keyFilesMatch) {
    const fmKeyFiles = content.match(/key-files:\s*\n\s+(?:created|modified):\s*\n([\s\S]*?)(?=\n\w|\n---|\n#|$)/);
    if (fmKeyFiles) {
      const files = fmKeyFiles[1].match(/- .+/g) || [];
      for (const f of files) {
        const filePath = f.replace(/^- /, '').trim();
        if (filePath && (filePath.includes('/') || filePath.includes('.'))) {
          const fullPath = path.resolve(projectRoot, filePath);
          if (!fullPath.startsWith(projectRoot + path.sep) && fullPath !== projectRoot) continue;
          const exists = fs.existsSync(fullPath);
          checks.push({ check: 'key-file-exists', file: filePath, passed: exists });
          if (exists) keyFiles.push(filePath);
        }
      }
    }
  }

  // GROUND TRUTH: existing key files must also be COMMITTED, not just present on
  // disk. An uncommitted file means the agent's "done" claim isn't backed by git.
  for (const gt of checkFilesCommitted(projectRoot, keyFiles)) {
    checks.push({ check: 'key-file-committed', file: gt.file, passed: gt.committed });
  }

  const passed = checks.every(c => c.passed);
  return { passed, checks };
}

/**
 * Ground-truth check: for each file, does git have at least one commit touching
 * it? Catches the failure mode where an agent creates a file (so it "exists")
 * but never commits it — i.e. claims work it did not actually land.
 * @param {string} projectRoot
 * @param {string[]} files - repo-relative paths
 * @returns {Array<{file:string, committed:boolean}>}
 */
function checkFilesCommitted(projectRoot, files) {
  if (!files.length) return [];
  let isRepo = false;
  try {
    isRepo = require('node:child_process').execFileSync('git', ['-C', projectRoot, 'rev-parse', '--is-inside-work-tree'],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim() === 'true';
  } catch { /* not a repo */ }
  if (!isRepo) return []; // non-git project: skip (can't ground-truth)
  return files.map(file => {
    try {
      const out = require('node:child_process').execFileSync('git', ['-C', projectRoot, 'log', '--oneline', '-1', '--', file],
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      return { file, committed: out.trim().length > 0 };
    } catch { return { file, committed: false }; }
  });
}

/**
 * Build a task checklist string from plan content for the executor prompt header.
 * @param {string} planContent
 * @returns {string}
 */
function buildTaskChecklist(planContent) {
  const tasks = extractTasksDetailed(planContent);
  if (tasks.length === 0) return '(no tasks found)';
  return tasks.map((t, i) => `- [ ] Task ${i + 1}: ${t.name}`).join('\n');
}

/**
 * Build a single-task executor prompt using the executor-task template.
 * @param {object} opts
 * @returns {string}
 */
function buildPerTaskPrompt(opts) {
  const { task, taskNum, totalTasks, planContent, stackExpertise, phase, planNumber, priorTasks } = opts;
  const tpl = loadTemplate('executor-task');

  const priorLines = priorTasks.length > 0
    ? priorTasks.map(t => `- Task ${t.num}: ${t.name} (${t.status}, commit: ${t.commit || 'n/a'})`).join('\n')
    : 'None — this is the first task.';

  const filesStr = (task.files || []).length > 0
    ? task.files.map(f => `- ${f}`).join('\n')
    : '(not specified in plan — determine from task description)';

  return interpolate(tpl, {
    task_num: String(taskNum),
    task_total: String(totalTasks),
    task_name: task.name,
    task_content: task.content,
    task_files: filesStr,
    prior_tasks: priorLines,
    stack_expertise: stackExpertise || '',
    phase,
    plan_number: String(planNumber)
  });
}

/**
 * Handle --verify-task flag: verify a specific task was completed.
 * Checks file existence and git commit.
 * @param {string} phaseDir
 * @param {number} planNum
 * @param {number} taskNum
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {object}
 */
function handleVerifyTask(phaseDir, planNum, taskNum, devcortexDir, phaseNumber) {
  const state = readTaskState(phaseDir, planNum);
  if (!state) {
    error(`No task state found for plan ${planNum}. Run execute first.`);
    return { action: 'error', error: 'no-task-state' };
  }

  const task = state.tasks.find(t => t.num === taskNum);
  if (!task) {
    error(`Task ${taskNum} not found in plan ${planNum}.`);
    return { action: 'error', error: 'task-not-found' };
  }

  const checks = [];
  const projectRoot = path.dirname(devcortexDir);

  // Check 1: Expected files exist (with path traversal guard)
  if (task.files && task.files.length > 0) {
    for (const file of task.files) {
      const fullPath = path.resolve(projectRoot, file);
      if (!fullPath.startsWith(projectRoot + path.sep) && fullPath !== projectRoot) {
        checks.push({ check: 'file-exists', file, passed: false });
        continue;
      }
      const exists = fs.existsSync(fullPath);
      checks.push({ check: 'file-exists', file, passed: exists });
    }
  }

  // Check 2: New commit exists (check git log for task-related commit)
  let latestCommit = null;
  try {
    const { execSync } = require('node:child_process');
    latestCommit = execSync('git log -1 --format=%H', { cwd: projectRoot, encoding: 'utf8' }).trim();
    checks.push({ check: 'commit-exists', commit: latestCommit, passed: !!latestCommit });
  } catch {
    checks.push({ check: 'commit-exists', passed: false });
  }

  // GROUND TRUTH: the task's own files must be committed (not just exist on disk
  // and not just "some commit happened"). Catches claimed-but-uncommitted work.
  if (task.files && task.files.length > 0) {
    for (const gt of checkFilesCommitted(projectRoot, task.files)) {
      checks.push({ check: 'file-committed', file: gt.file, passed: gt.committed });
    }
  }

  const allPassed = checks.length === 0 || checks.every(c => c.passed);

  if (allPassed) {
    markTaskVerified(state, taskNum, latestCommit);
    writeTaskState(phaseDir, planNum, state);

    logEvent(devcortexDir, phaseNumber, {
      type: 'task-verified',
      plan: padPhaseNumber(planNum),
      task: taskNum,
      commit: latestCommit
    });

    // Check if all tasks are now done
    if (allTasksVerified(state)) {
      // Generate SUMMARY from task state
      const planPath = path.join(phaseDir, `PLAN-${padPhaseNumber(planNum)}.md`);
      let planContent = '';
      try { planContent = fs.readFileSync(planPath, 'utf8'); } catch { /* */ }
      const summaryContent = generateSummaryContent(state, planContent);
      const summaryPath = path.join(phaseDir, `SUMMARY-${padPhaseNumber(planNum)}.md`);
      fs.writeFileSync(summaryPath, summaryContent);

      logEvent(devcortexDir, phaseNumber, {
        type: 'plan-complete',
        plan: padPhaseNumber(planNum),
        tasks_completed: state.total
      });

      const msg = `All ${state.total} tasks verified for plan ${planNum}. SUMMARY generated.`;
      output({ action: 'plan-complete', plan: planNum, checks, summary_path: summaryPath }, `[devcortex] ${msg}`);
      return { action: 'plan-complete', plan: planNum, checks, summary_path: summaryPath };
    }

    const next = getNextPendingTask(state);
    const msg = `Task ${taskNum}/${state.total} verified. Next: Task ${next.num}.`;
    output({ action: 'task-verified', task: taskNum, total: state.total, checks, next_task: next.num }, `[devcortex] ${msg}`);
    return { action: 'task-verified', task: taskNum, total: state.total, checks, next_task: next.num };
  } else {
    const failedChecks = checks.filter(c => !c.passed);
    markTaskFailed(state, taskNum, failedChecks.map(c => `${c.check}: ${c.file || 'failed'}`).join(', '));
    writeTaskState(phaseDir, planNum, state);

    const msg = `Task ${taskNum} verification FAILED: ${failedChecks.length} check(s) failed.`;
    output({ action: 'task-failed', task: taskNum, checks, failed: failedChecks }, `[devcortex] ${msg}`);
    return { action: 'task-failed', task: taskNum, checks, failed: failedChecks };
  }
}

/**
 * Build failure handling instructions for the executor prompt.
 * Describes auto-fix scope, escalation scope, retry behavior, and debugger spawning.
 *
 * @returns {string} Markdown text block
 */
function buildFailureInstructions() {
  return [
    '## Failure Handling',
    '',
    '### Auto-fix Scope (retry automatically)',
    '- Test failures in code you wrote',
    '- Import errors and missing module references',
    '- Type mismatches and incorrect function signatures',
    '- Missing files that should have been created',
    '- Lint and formatting issues',
    '',
    '### Escalate Scope (do NOT retry, output EXECUTION FAILED)',
    '- API contract changes that affect other plans',
    '- New dependencies not in the plan',
    '- Database schema changes',
    '- Architectural deviations from plan',
    '- Changes to shared interfaces',
    '',
    '### Retry Behavior',
    '- On failure from auto-fix scope: retry once automatically',
    '- If auto-retry fails: output EXECUTION FAILED with error context',
    '- The orchestrator will then spawn a debugger agent with the error context',
    '',
    '### Debugger Path',
    '- Debug sessions are stored at: `.devcortex/debug/issue-{task-slug}.md`',
    '- If a debugger agent is spawned, it will receive the error context, task context, and attempted fixes'
  ].join('\n');
}

/**
 * Build debugger spawn instructions by interpolating the debugger template with runtime values.
 * Called by the orchestrator when auto-retry fails and a debugger agent must be spawned.
 *
 * @param {string} taskSlug - Slug for the failed task
 * @param {string} errorContext - Error message and stack trace
 * @param {string} taskContext - Description of what the task was doing
 * @param {string} attemptedFixes - What was already tried
 * @param {object} [state] - devcortex.json state for model resolution
 * @returns {{ action: string, prompt: string, model: string, session_path: string }}
 */
function buildDebuggerSpawnInstructions(taskSlug, errorContext, taskContext, attemptedFixes, state) {
  const tpl = loadTemplate('debugger');
  const sessionPath = '.devcortex/debug/issue-' + taskSlug + '.md';

  const interpolatedPrompt = interpolate(tpl, {
    error_context: errorContext,
    task_context: taskContext,
    attempted_fixes: attemptedFixes,
    debug_session_path: sessionPath
  });

  return {
    action: 'spawn-debugger',
    prompt: interpolatedPrompt,
    model: resolveModel('debugger', state || null),
    session_path: sessionPath
  };
}

/**
 * Build checkpoint protocol instructions for the executor prompt.
 * Describes how to handle non-autonomous plans with checkpoint gates.
 *
 * @returns {string} Markdown text block
 */
function buildCheckpointInstructions() {
  return [
    '## Checkpoint Protocol',
    '',
    'For non-autonomous plans, checkpoints pause execution for human input.',
    '',
    '### checkpoint:human-verify',
    'After completing automated work, present what was built for visual/functional verification.',
    'Output a structured checkpoint block:',
    '```',
    '## CHECKPOINT REACHED',
    'Type: human-verify',
    'Progress: {completed}/{total} tasks',
    'What was built: [description]',
    'Verification steps: [URLs, commands, expected behavior]',
    '```',
    '',
    '### checkpoint:decision',
    'When implementation requires a choice between options.',
    'Output a structured checkpoint block with options table.',
    '',
    '### checkpoint:human-action',
    'When a truly unavoidable manual step is needed (email link, 2FA code).',
    'Output what automation was attempted and the single manual step needed.',
    '',
    '### Blocking on a human answer (dashboard-answerable)',
    'To pause and WAIT for a decision that the live dashboard can answer, run:',
    '```bash',
    'npx devcortex checkpoint --ask \'{"question":"...","options":["A","B"],"context":"..."}\'',
    '```',
    'This blocks until a human answers (in the dashboard or via `--status`), then prints',
    'the chosen answer on stdout. Read that answer and continue accordingly.'
  ].join('\n');
}

/**
 * Run the execute command.
 *
 * Default: Find the next unexecuted plan in current phase and output executor instructions.
 * --plan NN: Target a specific plan.
 * --phase N: Target a specific phase.
 * --spot-check NN: Run spot-check verification for plan NN.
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
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize a new project" };
  }

  // Determine phase
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0
    ? parseInt(args[phaseIdx + 1], 10)
    : state.phase.current;

  if (phaseIdx >= 0 && (isNaN(phaseNumber) || phaseNumber <= 0)) {
    error('--phase requires a valid positive number. Usage: devcortex execute --phase <N>');
    return { action: 'error', error: 'invalid-phase-number', recovery: 'Provide a valid phase number: --phase <N>' };
  }

  // Handle --spot-check flag
  const spotCheckIdx = args.indexOf('--spot-check');
  if (spotCheckIdx >= 0) {
    const planNum = parseInt(args[spotCheckIdx + 1], 10);
    if (isNaN(planNum)) {
      error('--spot-check requires a numeric plan number (e.g. --spot-check 1).');
      return { action: 'error', error: 'invalid-argument', flag: '--spot-check', value: args[spotCheckIdx + 1], recovery: "Provide a numeric plan number: --spot-check <N>" };
    }
    const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
    if (!phaseDir) {
      error(`Phase ${phaseNumber} directory not found.`);
      return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
    }
    const padded = padPhaseNumber(planNum);
    // Tolerant: accept both SUMMARY-01.md and SUMMARY-1.md
    const canonicalSummary = path.join(phaseDir, `SUMMARY-${padded}.md`);
    const altSummary = path.join(phaseDir, `SUMMARY-${planNum}.md`);
    const summaryPath = fs.existsSync(canonicalSummary) ? canonicalSummary : (fs.existsSync(altSummary) ? altSummary : canonicalSummary);
    // Read plan to get expected task count for validation (tolerant: padded or unpadded)
    const canonicalPlan = path.join(phaseDir, `PLAN-${padded}.md`);
    const altPlan = path.join(phaseDir, `PLAN-${planNum}.md`);
    const planPath = fs.existsSync(canonicalPlan) ? canonicalPlan : altPlan;
    let expectedTaskCount = 0;
    try { expectedTaskCount = countPlanTasks(fs.readFileSync(planPath, 'utf8')); } catch { /* plan may not exist */ }
    const checkResult = spotCheckPlan(phaseDir, planNum, summaryPath, expectedTaskCount);

    logEvent(devcortexDir, phaseNumber, {
      type: 'spot-check',
      plan: padded,
      passed: checkResult.passed,
      checks: checkResult.checks.length
    });

    const msg = checkResult.passed
      ? `Spot-check PASSED for plan ${padded}`
      : `Spot-check FAILED for plan ${padded}`;
    output({ action: 'spot-check', ...checkResult }, `[devcortex] ${msg}`);
    return { action: 'spot-check', ...checkResult };
  }

  // Handle --verify-task flag
  const verifyTaskIdx = args.indexOf('--verify-task');
  if (verifyTaskIdx >= 0) {
    const taskNum = parseInt(args[verifyTaskIdx + 1], 10);
    if (isNaN(taskNum) || taskNum <= 0) {
      error('--verify-task requires a positive numeric task number.');
      return { action: 'error', error: 'invalid-argument', flag: '--verify-task', recovery: 'Provide a positive task number: --verify-task <N>' };
    }
    const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
    if (!phaseDir) {
      error(`Phase ${phaseNumber} directory not found.`);
      return { action: 'error', error: 'phase-not-found' };
    }
    // Determine plan number from --plan flag or task state
    const planIdx = args.indexOf('--plan');
    let planNum = planIdx >= 0 ? parseInt(args[planIdx + 1], 10) : null;
    if (!planNum) {
      // Find plan with active task state
      const files = fs.readdirSync(phaseDir);
      for (const f of files) {
        const m = f.match(/^task-state-(\d+)\.json$/);
        if (m) {
          const st = readTaskState(phaseDir, parseInt(m[1], 10));
          if (st && !allTasksVerified(st)) {
            planNum = parseInt(m[1], 10);
            break;
          }
        }
      }
    }
    if (!planNum) {
      error('Could not determine plan number. Use --plan N.');
      return { action: 'error', error: 'no-plan-number' };
    }
    return handleVerifyTask(phaseDir, planNum, taskNum, devcortexDir, phaseNumber);
  }

  // Handle --wave-join flag: join a parallel wave after its executors finished
  const waveJoinIdx = args.indexOf('--wave-join');
  if (waveJoinIdx >= 0) {
    const waveNum = parseInt(args[waveJoinIdx + 1], 10);
    if (isNaN(waveNum) || waveNum <= 0) {
      error('--wave-join requires a positive numeric wave number.');
      return { action: 'error', error: 'invalid-argument', flag: '--wave-join', recovery: 'Provide the wave number: --wave-join <W>' };
    }
    const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
    if (!phaseDir) {
      error(`Phase ${phaseNumber} directory not found.`);
      return { action: 'error', error: 'phase-not-found' };
    }
    return handleWaveJoin(phaseDir, waveNum, devcortexDir, phaseNumber, state);
  }

  // Monolithic mode flag (old behavior)
  const monolithicMode = args.includes('--monolithic');

  // Worktree isolation flag
  const useWorktree = args.includes('--worktree');

  // Parallel wave isolation: default ON (clean per-plan branches → clean merge).
  // --no-wave-isolation forces all parallel plans into the shared working tree.
  const noWaveIsolation = args.includes('--no-wave-isolation');

  // Validate phase ordering
  const forceFlag = args.includes('--force');
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !forceFlag) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  // Find phase directory
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  const plans = scanPlans(phaseDir);

  if (plans.length === 0) {
    error(`No plans found for phase ${phaseNumber}. Run '/devcortex:plan' first.`);
    return { action: 'error', error: 'no-plans', recovery: "Run 'devcortex plan' to generate plans for this phase" };
  }

  // Determine which plan to execute
  const planFlag = args.indexOf('--plan');
  let targetPlan;
  let waveInfo = null;

  if (planFlag >= 0) {
    const planNum = parseInt(args[planFlag + 1], 10);
    if (isNaN(planNum)) {
      error('--plan requires a numeric plan number (e.g. --plan 1).');
      return { action: 'error', error: 'invalid-argument', flag: '--plan', value: args[planFlag + 1], recovery: "Provide a numeric plan number: --plan <N>" };
    }
    targetPlan = plans.find(p => p.num === planNum);
    if (!targetPlan) {
      error(`Plan ${planNum} not found in phase ${phaseNumber}.`);
      return { action: 'error', error: 'plan-not-found', recovery: "Run 'devcortex progress' to see available plans in this phase" };
    }
  } else {
    // Wave-aware plan selection: pick the first unfinished plan from the current wave
    waveInfo = getNextWave(phaseDir);
    if (waveInfo.plansToExecute.length > 0) {
      const nextPlanFile = waveInfo.plansToExecute[0];
      targetPlan = plans.find(p => path.basename(p.path) === nextPlanFile);
    }
    if (!targetPlan) {
      // Fallback: sequential scan (should not happen if wave-planner is correct)
      targetPlan = plans.find(p => !p.hasSummary);
    }
  }

  // ─── PARALLEL WAVE FAN-OUT ─────────────────────────────────────
  // When the current wave has >1 independent plan (and no specific --plan was
  // requested), generate executor prompts for ALL of them and emit an explicit
  // orchestration contract so the main loop spawns them concurrently, instead
  // of dripping one plan per invocation.
  if (waveInfo && waveInfo.isParallel && !monolithicMode) {
    return handleParallelWave({
      waveInfo, plans, phaseDir, devcortexDir, phaseNumber, state,
      noWaveIsolation, forceFlag
    });
  }

  // All plans executed
  if (!targetPlan) {
    try {
      syncPhaseStatus(state, 'executed', phaseNumber);
    } catch (e) {
      error(`State transition failed: ${e.message}`);
      return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
    }
    writeState(devcortexDir, state);
    const msg = "All plans executed. Run /devcortex:review before verify.";
    output({ action: 'all-executed', message: msg, nextAction: '/devcortex:review' }, `[devcortex] ${msg}\n${pipelineGate('npx devcortex review --phase ' + phaseNumber)}`);
    return { action: 'all-executed', message: msg, nextAction: '/devcortex:review' };
  }

  // Budget check: verify spending is allowed before spawning executor
  try {
    const planSize = fs.statSync(targetPlan.path).size;
    const estimatedInputTokens = Math.ceil(planSize / 4); // rough estimate
    const estimatedCost = estimateCost('inherit', estimatedInputTokens, estimatedInputTokens * 2);
    const spendCheck = canSpend(devcortexDir, estimatedCost);
    if (!spendCheck.allowed) {
      error(`Budget exceeded: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
    }
    if (spendCheck.reason) {
      // Warning mode — log but continue
      output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
    }
  } catch { /* cost tracking failure is non-fatal */ }

  // Worktree setup: create isolated worktree for phase execution
  let worktreeInfo = null;
  if (useWorktree) {
    try {
      const projectRoot = path.dirname(devcortexDir);
      worktreeInfo = createWorktree(projectRoot, `${phaseNumber}-plan-${padPhaseNumber(targetPlan.num)}`);
      output({ action: 'worktree-created', ...worktreeInfo }, `[devcortex] Worktree created: ${worktreeInfo.worktreePath} (branch: ${worktreeInfo.branch})`);
    } catch (wtErr) {
      error(`Worktree creation failed: ${wtErr.message}. Falling back to main working tree.`);
      // Non-fatal: fall back to normal execution
    }
  }

  // Read plan content (must be substantive)
  const planContent = fs.readFileSync(targetPlan.path, 'utf8');
  if (planContent.trim().length < 20) {
    error(`Plan ${targetPlan.num} is empty or too short. Re-run the planner.`);
    return { action: 'error', error: 'empty-plan', recovery: `Run 'devcortex plan --phase ${phaseNumber}' to re-generate the plan` };
  }
  const tasks = extractTasks(planContent);

  // Build summary path
  const padded = padPhaseNumber(targetPlan.num);
  const summaryPath = path.join(phaseDir, `SUMMARY-${padded}.md`);

  // Extract phase/plan info from plan frontmatter
  const phaseMatch = planContent.match(/^phase:\s*(.+)$/m);
  const planNumMatch = planContent.match(/^plan:\s*(.+)$/m);

  // Check autonomous flag from frontmatter
  const autonomousMatch = planContent.match(/^autonomous:\s*(true|false)/m);
  const autonomous = autonomousMatch ? autonomousMatch[1] === 'true' : true;

  // Get executor agent metadata and resolve model
  const executorAgent = getAgent('executor');
  const model = resolveModel('executor', state);

  // ─── PER-TASK MODE (default) ───────────────────────────────────
  if (!monolithicMode) {
    // Initialize or read task state
    let taskState = readTaskState(phaseDir, targetPlan.num);
    if (!taskState) {
      taskState = initTaskState(planContent, targetPlan.num, phaseMatch ? phaseMatch[1].trim() : String(phaseNumber));
      writeTaskState(phaseDir, targetPlan.num, taskState);
    }

    // Find next pending task
    const nextTask = getNextPendingTask(taskState);
    if (!nextTask) {
      // All tasks done — check if SUMMARY exists
      if (!targetPlan.hasSummary) {
        const summaryContent = generateSummaryContent(taskState, planContent);
        fs.writeFileSync(summaryPath, summaryContent);
      }
      // Re-run to pick up next plan
      const msg = `Plan ${targetPlan.num} complete. Re-running for next plan.`;
      output({ action: 'plan-complete', plan: targetPlan.num, summary_path: summaryPath }, `[devcortex] ${msg}`);
      return { action: 'plan-complete', plan: targetPlan.num, summary_path: summaryPath };
    }

    // Build focused per-task prompt
    const stackExpertise = generateExpertise(devcortexDir, 'executor');
    const priorTasks = taskState.tasks.filter(t => t.status === 'verified');
    const taskPrompt = buildPerTaskPrompt({
      task: nextTask,
      taskNum: nextTask.num,
      totalTasks: taskState.total,
      planContent,
      stackExpertise,
      phase: phaseMatch ? phaseMatch[1].trim() : String(phaseNumber),
      planNumber: planNumMatch ? planNumMatch[1].trim() : String(targetPlan.num),
      priorTasks
    });

    // Log per-task spawn
    logEvent(devcortexDir, phaseNumber, {
      type: 'spawn-task',
      agent: 'executor',
      plan: padded,
      task: nextTask.num,
      task_name: nextTask.name,
      total_tasks: taskState.total,
      model
    });

    // Acquire lock BEFORE persisting task state to avoid stuck 'executing' status
    const lockResult = acquireLock(devcortexDir, {
      operation: 'execute-task',
      phase: phaseNumber,
      plan: padded,
      task: nextTask.num,
      agent: 'executor'
    });
    if (!lockResult.acquired) {
      error(`Execution lock held by another session.`);
      return { action: 'error', error: 'lock-held', details: lockResult };
    }

    // Mark task as executing (lock-guarded — safe to persist)
    nextTask.status = 'executing';
    nextTask.attempts += 1;
    writeTaskState(phaseDir, targetPlan.num, taskState);

    try {
      syncPhaseStatus(state, 'executing', phaseNumber);
      writeState(devcortexDir, state);
    } catch (e) {
      error(`State transition failed: ${e.message}`);
      return { action: 'error', error: 'state-transition-failed' };
    } finally {
      releaseLock(devcortexDir);
    }

    // Record cost
    try {
      const inputTokens = estimateTokens(taskPrompt);
      recordInvocation(devcortexDir, {
        agent: 'executor',
        phase: phaseNumber,
        plan: padded,
        task: nextTask.num,
        model: model || 'inherit',
        input_tokens: inputTokens,
        output_tokens: Math.ceil(inputTokens * 0.3)
      });
    } catch { /* non-fatal */ }

    const verifyCmd = `npx devcortex execute --verify-task ${nextTask.num} --phase ${phaseNumber} --plan ${targetPlan.num}`;
    const humanLines = [
      `[devcortex] Per-task execution: Task ${nextTask.num}/${taskState.total} for Plan ${padded}`,
      `[devcortex] Task: ${nextTask.name}`,
      `[devcortex] Model: ${model}`,
      `[devcortex] After executor completes, verify with: ${verifyCmd}`,
      '',
      `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-executor', model)}) to spawn the executor.`,
      pipelineGate(verifyCmd),
      '',
      taskPrompt
    ];
    const result = {
      action: 'execute-task',
      plan_path: targetPlan.path,
      plan: targetPlan.num,
      task_num: nextTask.num,
      task_name: nextTask.name,
      total_tasks: taskState.total,
      prompt: taskPrompt,
      model,
      verify_command: verifyCmd,
      per_task: true
    };
    output(result, humanLines.join('\n'));
    return result;
  }

  // ─── MONOLITHIC MODE (--monolithic flag) ───────────────────────

  // Log spawn event
  logEvent(devcortexDir, phaseNumber, {
    type: 'spawn',
    agent: 'executor',
    plan: padded,
    autonomous,
    model
  });

  // Build failure and checkpoint instructions
  const failureInstructions = buildFailureInstructions();
  const checkpointInstructions = autonomous ? '' : buildCheckpointInstructions();

  const spotCheckInstruction = 'After completing all tasks, the orchestrator will verify SUMMARY.md, file existence, and commit count.';
  const debuggerSpawnInstruction = 'If auto-retry fails, a debugger agent will be spawned with the error context.';

  // Load executor template with framework overlay
  const framework = getDetectedFramework(devcortexDir);
  const template = loadTemplateWithOverlay('executor', framework);
  // Count tasks in the plan so executor knows how many it must complete
  const taskCount = countPlanTasks(planContent);
  const taskChecklist = buildTaskChecklist(planContent);
  const prompt = interpolate(template, {
    plan_path: targetPlan.path,
    summary_path: summaryPath,
    plan_content: planContent,
    phase: phaseMatch ? phaseMatch[1].trim() : String(phaseNumber),
    plan_number: planNumMatch ? planNumMatch[1].trim() : String(targetPlan.num),
    subsystem: phaseMatch ? phaseMatch[1].trim() : String(phaseNumber),
    stack_expertise: generateExpertise(devcortexDir, 'executor'),
    task_count: String(taskCount),
    task_checklist: taskChecklist
  });

  // Append orchestration instructions to prompt
  const testFeedback = buildTestFeedbackSection(devcortexDir);

  // Build specialist/domain context from phase goal and plan content
  const phaseGoal = phaseMatch ? phaseMatch[1].trim() : '';
  const specialistContext = buildSpecialistContext(devcortexDir, phaseGoal, planContent);

  // Build error history and phase type context
  const errorHistory = compileErrorPatterns(devcortexDir, phaseNumber - 1);
  const totalPhases = state.phase?.total || state.phase?.phases?.length || 0;
  const phaseName = state.phase?.phases?.find(p => p.number === phaseNumber)?.name || '';
  const phaseTypeContext = buildPhaseTypeContext(phaseNumber, totalPhases, phaseName, phaseGoal);
  const memoryContext = memoryEnabled(devcortexDir) ? buildMemoryContext(devcortexDir) : '';

  const fullPrompt = [
    prompt,
    '',
    phaseTypeContext ? '\n' + phaseTypeContext : '',
    specialistContext ? '\n' + specialistContext : '',
    errorHistory.summary ? '\n' + errorHistory.summary : '',
    memoryContext ? '\n' + memoryContext : '',
    failureInstructions,
    checkpointInstructions ? '\n' + checkpointInstructions : '',
    testFeedback ? '\n' + testFeedback : '',
    '',
    `> ${spotCheckInstruction}`,
    `> ${debuggerSpawnInstruction}`
  ].join('\n');

  // Record cost estimate
  try {
    const inputTokens = estimateTokens(fullPrompt || prompt || '');
    recordInvocation(devcortexDir, {
      agent: 'executor',
      phase: phaseNumber,
      plan: padded,
      model: model || 'inherit',
      input_tokens: inputTokens,
      output_tokens: Math.ceil(inputTokens * 0.4)
    });
  } catch { /* cost tracking failure is non-fatal */ }

  // Acquire execution lock to prevent concurrent runs
  const lockResult = acquireLock(devcortexDir, {
    operation: 'execute',
    phase: phaseNumber,
    plan: padded,
    agent: 'executor'
  });
  if (!lockResult.acquired) {
    error(`Execution lock held by another session (${lockResult.operation || 'unknown'}). Run 'devcortex recover --dismiss' to clear if stale.`);
    return { action: 'error', error: 'lock-held', details: lockResult, recovery: "Run 'devcortex recover --dismiss' to clear if stale, or wait for the other session to finish" };
  }

  // Update state to executing (lock-guarded)
  try {
    syncPhaseStatus(state, 'executing', phaseNumber);
    if (phaseNumber === state.phase.current && !state.phase.execution_started_at) {
      state.phase.execution_started_at = new Date().toISOString();
    }
    writeState(devcortexDir, state);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  } finally {
    // Release lock — execution happens in the AI agent's turn, not in this process
    releaseLock(devcortexDir);
  }

  // Check auto-recover config
  const autoRecover = state.workflow?.auto_recover === true;

  const result = {
    action: 'execute-plan',
    plan_path: targetPlan.path,
    summary_path: summaryPath,
    tasks,
    prompt: fullPrompt,
    model,
    autonomous,
    spot_check: true,
    failure_handling: 'retry-then-debugger',
    auto_recover: autoRecover,
    worktree: worktreeInfo || null,
    wave: waveInfo ? waveInfo.currentWave : null,
    isParallel: waveInfo ? waveInfo.isParallel : false,
    debugger_spawn: (taskSlug, errorCtx, taskCtx, attemptedFixes) =>
      buildDebuggerSpawnInstructions(taskSlug, errorCtx, taskCtx, attemptedFixes, state)
  };

  // Build review command (review is mandatory before verify)
  const reviewCmd = `devcortex review --phase ${phaseNumber}`;

  const humanLines = [
    `[devcortex] Executor instructions generated for Plan ${padded} in Phase ${phaseNumber}`,
    `[devcortex] Plan: ${targetPlan.path}`,
    `[devcortex] Summary output: ${summaryPath}`,
    `[devcortex] Tasks: ${tasks.length}`,
    `[devcortex] Model: ${model}`,
    `[devcortex] Autonomous: ${autonomous}`,
  ];
  if (waveInfo && !waveInfo.allComplete) {
    humanLines.push(`[devcortex] Wave: ${waveInfo.currentWave} of ${waveInfo.totalWaves}`);
    humanLines.push(`[devcortex] Parallel: ${waveInfo.isParallel}`);
  }
  if (autoRecover) {
    humanLines.push('[devcortex] Auto-recovery: enabled (verify will auto-diagnose failures)');
  }
  if (worktreeInfo) {
    humanLines.push(`[devcortex] Worktree: ${worktreeInfo.worktreePath}`);
    humanLines.push(`[devcortex] Branch: ${worktreeInfo.branch}`);
  }
  humanLines.push(`[devcortex] After execution, review with: ${reviewCmd}`);
  humanLines.push('');
  // Wave-aware orchestration: if parallel, include wave instructions for multi-executor spawning
  if (waveInfo && waveInfo.isParallel) {
    humanLines.push('');
    humanLines.push(buildWaveInstructions(waveInfo, model));
    humanLines.push('');
  }
  humanLines.push(`IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-executor', model)}) to spawn the executor. Do NOT use other agent types.`);
  humanLines.push(pipelineGate(`npx devcortex review --phase ${phaseNumber}`));
  humanLines.push('');
  humanLines.push(fullPrompt);
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Build the full executor prompt for one plan (whole-plan / monolithic
 * granularity). This is the reusable form of the prompt assembled inline in
 * run()'s monolithic path, used by the parallel-wave fan-out where each plan
 * is handed to its own executor in a single turn.
 * @returns {{ fullPrompt: string, summaryPath: string, model: string, taskCount: number }}
 */
function buildPlanExecutorPrompt(plan, planContent, devcortexDir, phaseNumber, state) {
  const padded = padPhaseNumber(plan.num);
  const summaryPath = path.join(path.dirname(plan.path), `SUMMARY-${padded}.md`);

  const phaseMatch = planContent.match(/^phase:\s*(.+)$/m);
  const planNumMatch = planContent.match(/^plan:\s*(.+)$/m);
  const autonomousMatch = planContent.match(/^autonomous:\s*(true|false)/m);
  const autonomous = autonomousMatch ? autonomousMatch[1] === 'true' : true;

  const model = resolveModel('executor', state);
  const framework = getDetectedFramework(devcortexDir);
  const template = loadTemplateWithOverlay('executor', framework);
  const taskCount = countPlanTasks(planContent);
  const taskChecklist = buildTaskChecklist(planContent);

  const prompt = interpolate(template, {
    plan_path: plan.path,
    summary_path: summaryPath,
    plan_content: planContent,
    phase: phaseMatch ? phaseMatch[1].trim() : String(phaseNumber),
    plan_number: planNumMatch ? planNumMatch[1].trim() : String(plan.num),
    subsystem: phaseMatch ? phaseMatch[1].trim() : String(phaseNumber),
    stack_expertise: generateExpertise(devcortexDir, 'executor'),
    task_count: String(taskCount),
    task_checklist: taskChecklist
  });

  const failureInstructions = buildFailureInstructions();
  const checkpointInstructions = autonomous ? '' : buildCheckpointInstructions();
  const testFeedback = buildTestFeedbackSection(devcortexDir);
  const phaseGoal = phaseMatch ? phaseMatch[1].trim() : '';
  const specialistContext = buildSpecialistContext(devcortexDir, phaseGoal, planContent);
  const errorHistory = compileErrorPatterns(devcortexDir, phaseNumber - 1);
  const totalPhases = state.phase?.total || state.phase?.phases?.length || 0;
  const phaseName = state.phase?.phases?.find(p => p.number === phaseNumber)?.name || '';
  const phaseTypeContext = buildPhaseTypeContext(phaseNumber, totalPhases, phaseName, phaseGoal);
  const memoryContext = memoryEnabled(devcortexDir) ? buildMemoryContext(devcortexDir) : '';

  const fullPrompt = [
    prompt,
    '',
    phaseTypeContext ? '\n' + phaseTypeContext : '',
    specialistContext ? '\n' + specialistContext : '',
    errorHistory.summary ? '\n' + errorHistory.summary : '',
    memoryContext ? '\n' + memoryContext : '',
    failureInstructions,
    checkpointInstructions ? '\n' + checkpointInstructions : '',
    testFeedback ? '\n' + testFeedback : '',
    '',
    '> After completing all tasks, the orchestrator will verify this plan in the wave-join step.'
  ].join('\n');

  return { fullPrompt, summaryPath, model, taskCount };
}

/**
 * Fan out a parallel wave: build executor prompts for every independent plan
 * in the wave, isolate each in its own git worktree (unless disabled), and
 * emit an explicit orchestration contract for the main loop to spawn them
 * concurrently and then join.
 * @returns {object}
 */
function handleParallelWave({ waveInfo, plans, phaseDir, devcortexDir, phaseNumber, state, noWaveIsolation }) {
  const projectRoot = path.dirname(devcortexDir);
  const isolate = !noWaveIsolation && isGitRepo(projectRoot);

  // Budget pre-check across the whole fan-out (N plans cost N× a single
  // executor) — done BEFORE any worktree side effects, estimated from plan
  // file sizes like the single-plan path.
  try {
    let totalIn = 0;
    for (const file of waveInfo.plansToExecute) {
      const p = plans.find(pl => path.basename(pl.path) === file);
      if (p) { try { totalIn += Math.ceil(fs.statSync(p.path).size / 4); } catch { /* */ } }
    }
    const spendCheck = canSpend(devcortexDir, estimateCost('inherit', totalIn, totalIn * 2));
    if (!spendCheck.allowed) {
      error(`Budget exceeded for parallel wave: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: 'Increase budget with: devcortex config budget.ceiling_usd <amount>, or run plans one at a time with --plan N' };
    }
    if (spendCheck.reason) output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
  } catch { /* cost tracking failure is non-fatal */ }

  const fanout = [];
  for (const file of waveInfo.plansToExecute) {
    const plan = plans.find(p => path.basename(p.path) === file);
    if (!plan) continue;

    let planContent;
    try {
      planContent = fs.readFileSync(plan.path, 'utf8');
    } catch {
      continue;
    }
    if (planContent.trim().length < 20) continue;

    const padded = padPhaseNumber(plan.num);
    const { fullPrompt, summaryPath, model } = buildPlanExecutorPrompt(plan, planContent, devcortexDir, phaseNumber, state);

    // Per-plan worktree isolation (best effort — fall back to shared tree).
    let worktree = null;
    if (isolate) {
      try {
        worktree = createWorktree(projectRoot, `${phaseNumber}-plan-${padded}`);
      } catch {
        worktree = null; // branch/worktree may already exist; share the tree
      }
    }

    logEvent(devcortexDir, phaseNumber, {
      type: 'spawn', agent: 'executor', plan: padded, wave: waveInfo.currentWave,
      parallel: true, model, worktree: worktree ? worktree.worktreePath : null
    });

    try {
      const inputTokens = estimateTokens(fullPrompt);
      recordInvocation(devcortexDir, {
        agent: 'executor', phase: phaseNumber, plan: padded, model: model || 'inherit',
        input_tokens: inputTokens, output_tokens: Math.ceil(inputTokens * 0.4)
      });
    } catch { /* non-fatal */ }

    fanout.push({
      plan_num: plan.num,
      plan_path: plan.path,
      summary_path: summaryPath,
      prompt: fullPrompt,
      model,
      worktree_path: worktree ? worktree.worktreePath : null,
      branch: worktree ? worktree.branch : null
    });
  }

  if (fanout.length === 0) {
    error('Parallel wave fan-out produced no executable plans.');
    return { action: 'error', error: 'wave-fanout-empty', recovery: "Run 'devcortex plan' to (re)generate plans" };
  }

  // Mark phase executing (lock-guarded).
  const lockResult = acquireLock(devcortexDir, { operation: 'execute-wave', phase: phaseNumber, wave: waveInfo.currentWave, agent: 'executor' });
  if (!lockResult.acquired) {
    error(`Execution lock held by another session (${lockResult.operation || 'unknown'}).`);
    return { action: 'error', error: 'lock-held', details: lockResult, recovery: "Run 'devcortex recover --dismiss' to clear if stale" };
  }
  try {
    syncPhaseStatus(state, 'executing', phaseNumber);
    if (phaseNumber === state.phase.current && !state.phase.execution_started_at) {
      state.phase.execution_started_at = new Date().toISOString();
    }
    writeState(devcortexDir, state);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  } finally {
    releaseLock(devcortexDir);
  }

  const contract = buildParallelWaveContract({
    wave: waveInfo.currentWave,
    totalWaves: waveInfo.totalWaves,
    plans: fanout,
    phaseNumber
  });

  const result = {
    action: 'execute-parallel-wave',
    wave: waveInfo.currentWave,
    total_waves: waveInfo.totalWaves,
    isolated: isolate,
    plans: fanout,
    join_command: `npx devcortex execute --wave-join ${waveInfo.currentWave} --phase ${phaseNumber}`
  };

  const human = [
    `[devcortex] Parallel wave ${waveInfo.currentWave}/${waveInfo.totalWaves}: ${fanout.length} independent plans`,
    `[devcortex] Isolation: ${isolate ? 'per-plan git worktrees' : 'shared working tree'}`,
    '',
    contract,
    ''
  ];
  for (const p of fanout) {
    human.push(`### Plan ${padPhaseNumber(p.plan_num)}${p.worktree_path ? ` (worktree: ${p.worktree_path})` : ''}`);
    human.push(`Summary output: ${p.summary_path}`);
    human.push('');
    human.push(p.prompt);
    human.push('');
    human.push('---');
    human.push('');
  }
  output(result, human.join('\n'));
  return result;
}

/**
 * Join a parallel wave after its executors have finished: merge each plan's
 * worktree branch, spot-check each plan, record authoritative per-plan results
 * to wave-status-{W}.json, and advance (or re-queue failures).
 * @returns {object}
 */
function handleWaveJoin(phaseDir, waveNum, devcortexDir, phaseNumber, state) {
  const projectRoot = path.dirname(devcortexDir);
  const wavePlans = getPhasePlans(phaseDir).filter(p => (Number.isInteger(p.wave) ? p.wave : 1) === waveNum);

  if (wavePlans.length === 0) {
    error(`No plans found in wave ${waveNum} of phase ${phaseNumber}.`);
    return { action: 'error', error: 'wave-not-found', recovery: "Run 'devcortex progress' to inspect plans" };
  }

  const prior = readWaveStatus(phaseDir, waveNum) || { plans: {} };
  const planResults = {};
  const isGit = isGitRepo(projectRoot);

  for (const plan of wavePlans) {
    const padded = padPhaseNumber(plan.num);
    const branch = `devcortex/phase-${phaseNumber}-plan-${padded}`;
    const worktreePath = path.join(projectRoot, '.devcortex', 'worktrees', `${phaseNumber}-plan-${padded}`);
    const hadWorktree = fs.existsSync(worktreePath);

    // Skip plans already merged + passed in a prior join (idempotent re-run).
    if (prior.plans && prior.plans[plan.file]?.status === 'passed') {
      planResults[plan.file] = prior.plans[plan.file];
      continue;
    }

    let merged = false;
    let mergeConflict = false;
    if (isGit && hadWorktree) {
      merged = mergeWorktree(projectRoot, branch);
      if (!merged) mergeConflict = true;
    }

    // Spot-check the plan against its SUMMARY + key files.
    const summaryPath = path.join(phaseDir, `SUMMARY-${padded}.md`);
    let expectedTaskCount = 0;
    try {
      expectedTaskCount = countPlanTasks(fs.readFileSync(plan.path, 'utf8'));
    } catch { /* ignore */ }
    const check = spotCheckPlan(phaseDir, plan.num, summaryPath, expectedTaskCount);

    let status;
    if (mergeConflict) status = 'merge-conflict';
    else if (check.passed) status = 'passed';
    else status = 'failed';

    // Clean up the worktree only on a clean merge + pass.
    if (status === 'passed' && hadWorktree) {
      try { cleanupWorktree(projectRoot, worktreePath); } catch { /* best effort */ }
    }

    planResults[plan.file] = {
      plan_num: plan.num,
      status,
      merged,
      summary_complete: check.passed,
      failed_checks: check.checks.filter(c => !c.passed).map(c => `${c.check}${c.file ? ':' + c.file : ''}`)
    };

    logEvent(devcortexDir, phaseNumber, {
      type: 'wave-plan-joined', wave: waveNum, plan: padded, status, merged
    });
  }

  const status = {
    wave: waveNum,
    phase: phaseNumber,
    joined_at: new Date().toISOString(),
    plans: planResults
  };
  writeWaveStatus(phaseDir, waveNum, status);

  const passed = Object.values(planResults).filter(p => p.status === 'passed');
  const failed = Object.values(planResults).filter(p => p.status !== 'passed');

  if (failed.length === 0) {
    // Wave complete — determine next action via the (now-updated) wave planner.
    const next = getNextWave(phaseDir);
    let nextAction, msg;
    if (next.allComplete) {
      try { syncPhaseStatus(state, 'executed', phaseNumber); writeState(devcortexDir, state); } catch { /* */ }
      nextAction = `npx devcortex review --phase ${phaseNumber}`;
      msg = `Wave ${waveNum} complete (${passed.length} plans). All waves done — review next.`;
    } else {
      nextAction = `npx devcortex execute --phase ${phaseNumber}`;
      msg = `Wave ${waveNum} complete (${passed.length} plans). Next wave ${next.currentWave} ready.`;
    }
    output({ action: 'wave-joined', wave: waveNum, passed: passed.length, failed: 0, nextAction, status }, `[devcortex] ${msg}\n${pipelineGate(nextAction)}`);
    return { action: 'wave-joined', wave: waveNum, passed: passed.length, failed: 0, nextAction, status };
  }

  // Some plans failed — re-running execute will re-queue only the failures.
  const failList = failed.map(p => `plan ${padPhaseNumber(p.plan_num)} (${p.status})`).join(', ');
  const nextAction = `npx devcortex execute --phase ${phaseNumber}`;
  const msg = `Wave ${waveNum}: ${passed.length} passed, ${failed.length} failed — ${failList}. Re-run execute to retry failed plans.`;
  output({ action: 'wave-join-failed', wave: waveNum, passed: passed.length, failed: failed.length, failures: failed, status, nextAction }, `[devcortex] ${msg}`);
  return { action: 'wave-join-failed', wave: waveNum, passed: passed.length, failed: failed.length, failures: failed, status, nextAction };
}

module.exports = { run, spotCheckPlan, countPlanTasks, countCompletedTasks, buildDebuggerSpawnInstructions, buildFailureInstructions, buildCheckpointInstructions, handleVerifyTask, buildTaskChecklist, buildPerTaskPrompt, buildPlanExecutorPrompt, handleParallelWave, handleWaveJoin, checkFilesCommitted };
