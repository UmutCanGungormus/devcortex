'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, atomicWriteSync, syncPhaseStatus, validatePhaseOrder, findPhaseDir } = require('../state.cjs');
const { loadTemplate, interpolate, loadTemplateWithOverlay } = require('../templates.cjs');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { logEvent } = require('../logger.cjs');
const { output, error, success, pipelineGate, requirePassedReview } = require('../core.cjs');
const antiPatterns = require('../anti-patterns.cjs');
const { buildDebuggerSpawnInstructions } = require('./execute.cjs');
const { isPathWithinRoot } = require('../security.cjs');
const { generateExpertise, getDetectedFramework } = require('../stack-expert.cjs');
const { recordInvocation, estimateTokens, canSpend } = require('../cost.cjs');
const { buildSpecialistContext } = require('../agent-router.cjs');

/**
 * Parse YAML-ish frontmatter from a plan file to extract must_haves.
 * This is a lightweight parser -- not a full YAML parser.
 * @param {string} content - Plan file content
 * @returns {object} { truths: string[], artifacts: object[], key_links: object[] }
 */
function extractMustHaves(content) {
  const result = { truths: [], artifacts: [], key_links: [] };

  // Extract truths (supports both quoted and unquoted YAML list items)
  const truthsMatch = content.match(/truths:\s*\n((?:\s+-\s+[^\n]+\n?)*)/);
  if (truthsMatch) {
    const lines = truthsMatch[1].match(/^\s+-\s+(.+)$/gm);
    if (lines) {
      result.truths = lines.map(l => l.replace(/^\s+-\s+/, '').replace(/^"(.*)"$/, '$1').trim());
    }
  }

  // Extract artifacts
  const artifactsMatch = content.match(/artifacts:\s*\n((?:\s+-\s+(?:path|provides|exports).*\n?)*)/);
  if (artifactsMatch) {
    const paths = artifactsMatch[1].match(/path:\s*"([^"]*)"/g);
    if (paths) {
      result.artifacts = paths.map(p => ({
        path: p.replace(/path:\s*"([^"]*)"/, '$1')
      }));
    }
  }

  // Extract key_links
  const keyLinksMatch = content.match(/key_links:\s*\n((?:\s+-\s+(?:from|to|via|pattern).*\n?)*)/);
  if (keyLinksMatch) {
    const froms = keyLinksMatch[1].match(/from:\s*"([^"]*)"/g);
    if (froms) {
      result.key_links = froms.map(f => ({
        from: f.replace(/from:\s*"([^"]*)"/, '$1')
      }));
    }
  }

  return result;
}

/**
 * Extract phase-modified file paths from PLAN and SUMMARY frontmatter.
 * @param {string[]} planFiles - Full paths to plan files
 * @param {string[]} summaryFiles - Full paths to summary files
 * @param {string} [rootDir] - Project root directory for path traversal guard
 * @returns {string[]} Deduplicated array of file paths
 */
function extractPhaseFiles(planFiles, summaryFiles, rootDir) {
  const files = new Set();

  for (const planPath of planFiles) {
    const content = fs.readFileSync(planPath, 'utf8');
    // Extract files_modified from frontmatter
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
    if (fmMatch) {
      const fm = fmMatch[1];
      const fmIdx = fm.indexOf('files_modified:');
      if (fmIdx >= 0) {
        const afterFm = fm.slice(fmIdx + 'files_modified:'.length);
        const lines = afterFm.split('\n');
        for (const line of lines) {
          const itemMatch = line.match(/^\s+-\s+(.+)/);
          if (itemMatch) {
            const filePath = itemMatch[1].trim();
            // Guard against path traversal
            if (rootDir && !isPathWithinRoot(filePath, rootDir)) continue;
            files.add(filePath);
          } else if (line.trim() && !line.match(/^\s+-/) && !line.match(/^\s*$/)) {
            break; // Hit next YAML key
          }
        }
      }
    }
  }

  for (const summaryPath of summaryFiles) {
    let content;
    try {
      content = fs.readFileSync(summaryPath, 'utf8');
    } catch {
      continue;
    }
    // Extract key-files section from SUMMARY frontmatter
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
    if (fmMatch) {
      const fm = fmMatch[1];
      const kfIdx = fm.indexOf('key-files:');
      if (kfIdx >= 0) {
        const afterKf = fm.slice(kfIdx + 'key-files:'.length);
        const lines = afterKf.split('\n');
        for (const line of lines) {
          const itemMatch = line.match(/^\s+-\s+(.+)/);
          if (itemMatch) {
            const filePath = itemMatch[1].trim().replace(/^["']|["']$/g, '');
            // Guard against path traversal
            if (rootDir && !isPathWithinRoot(filePath, rootDir)) continue;
            files.add(filePath);
          } else if (line.trim() && !line.match(/^\s+-/) && !line.match(/^\s*$/) && !line.match(/^\s+\w+:/)) {
            break;
          }
        }
      }
    }
  }

  return [...files];
}

/**
 * Format anti-pattern scan results for template interpolation.
 * @param {{ findings: object[], blockers: object[], warnings: object[] }} results
 * @returns {string} Formatted markdown string
 */
function formatAntiPatternResults(results) {
  if (results.findings.length === 0) return 'No anti-patterns detected.';
  const lines = ['### Anti-Pattern Scan Results', ''];
  lines.push(`**Blockers:** ${results.blockers.length}`);
  lines.push(`**Warnings:** ${results.warnings.length}`);
  lines.push('');
  for (const f of results.findings) {
    lines.push(`- [${f.severity}] ${f.name} in ${f.file}:${f.line}`);
  }
  return lines.join('\n');
}

/**
 * Run the verify command.
 *
 * Default: Generate verifier instructions for current phase.
 * --phase N: Target specific phase.
 * --save-results <json>: Save verification results and update state.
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

  // Check for --log-recovery mode
  const logRecoveryIdx = args.indexOf('--log-recovery');
  if (logRecoveryIdx >= 0) {
    return handleLogRecovery(args, logRecoveryIdx, devcortexDir, state);
  }

  // Check for --save-results mode
  const saveIdx = args.indexOf('--save-results');
  if (saveIdx >= 0) {
    return handleSaveResults(args, saveIdx, devcortexDir, state);
  }

  // Parse --auto-recover flag
  const autoRecover = args.includes('--auto-recover');
  // Adversarial verification is on by default; --no-adversarial disables it.
  const adversarial = !args.includes('--no-adversarial');

  // Determine phase
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0
    ? parseInt(args[phaseIdx + 1], 10)
    : state.phase.current;

  // Find phase directory
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  // Validate phase ordering (skippable with --force)
  const forceFlag = args.includes('--force');
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !forceFlag) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first" };
  }

  // Hard gate: review must be completed AND passed before verify
  const reviewCheck = requirePassedReview(phaseDir);
  if (!reviewCheck.passed) {
    error(`Review gate: ${reviewCheck.reason}`);
    output(
      { action: 'error', error: 'review-required', reviewStatus: reviewCheck.status, nextAction: '/devcortex:review', recovery: reviewCheck.reason },
      `[devcortex] BLOCKED: ${reviewCheck.reason}\n${pipelineGate('npx devcortex review --phase ' + phaseNumber)}`
    );
    return { action: 'error', error: 'review-required', reviewStatus: reviewCheck.status, recovery: reviewCheck.reason };
  }

  // Auto-detect: if VERIFICATION.md already exists with valid status in frontmatter,
  // save results automatically instead of re-spawning the verifier agent.
  // Exception: if state is verification-failed, rename old file and re-verify fresh.
  const existingVerification = path.join(phaseDir, 'VERIFICATION.md');
  const currentPhaseEntry = Array.isArray(state.phase?.phases)
    ? state.phase.phases.find(p => p.number === phaseNumber)
    : null;
  const currentPhaseStatus = (currentPhaseEntry?.status || state.phase?.status || '').toLowerCase();
  if (currentPhaseStatus === 'verification-failed' && fs.existsSync(existingVerification)) {
    // Rename old verification to allow fresh re-verification
    const prevPath = existingVerification + '.prev';
    try { fs.renameSync(existingVerification, prevPath); } catch { /* best effort */ }
  } else if (fs.existsSync(existingVerification)) {
    const verContent = fs.readFileSync(existingVerification, 'utf8').replace(/\r\n/g, '\n');
    const fmMatch = verContent.match(/^---\n([\s\S]*?)\n---/);
    if (fmMatch) {
      const statusMatch = fmMatch[1].match(/^status:\s*(passed|pass|partial|gaps_found|human_needed|failed|fail)(?:\s|$)/im);
      if (statusMatch) {
        const normalizedStatus = statusMatch[1].toLowerCase();
        const passed = normalizedStatus === 'passed' || normalizedStatus === 'pass';
        // Two-step transition: reviewed → verifying → verified (or verification-failed)
        const verCurSt = (state.phase?.status || '').toLowerCase();
        const verTarget = passed ? 'verified' : 'verification-failed';
        if (verCurSt !== 'verifying' && verCurSt !== verTarget) {
          try { syncPhaseStatus(state, 'verifying', phaseNumber); } catch { /* already past verifying */ }
        }
        if ((state.phase?.status || '').toLowerCase() !== verTarget) {
          try { syncPhaseStatus(state, verTarget, phaseNumber); } catch { /* already at target */ }
        }
        writeState(devcortexDir, state);

        logEvent(devcortexDir, phaseNumber, {
          type: 'auto-detect-verification',
          status: statusMatch[1],
          passed,
          source: 'VERIFICATION.md frontmatter'
        });

        const msg = passed
          ? `Phase ${phaseNumber} already verified (status: passed). Run /devcortex:complete.`
          : `Phase ${phaseNumber} verification: ${statusMatch[1]}. Fix gaps and re-verify.`;
        const nextAction = passed ? '/devcortex:complete' : '/devcortex:execute';
        output({ action: 'results-saved', passed, nextAction }, `[devcortex] ${msg}`);
        return { action: 'results-saved', passed, nextAction };
      }

      // Frontmatter exists but status is unrecognized -- refuse to silently re-spawn
      const rawStatus = fmMatch[1].match(/^status:\s*(.+)/im);
      const statusValue = rawStatus ? rawStatus[1].trim() : '<missing>';
      error(`VERIFICATION.md has unrecognized frontmatter status: "${statusValue}". Expected: passed, partial, gaps_found, human_needed, or failed. Fix the status and re-run.`);
      return { action: 'error', error: 'unrecognized-verification-status', status: statusValue, recovery: "Fix the status field in VERIFICATION.md to one of: passed, partial, gaps_found, human_needed, or failed" };
    }
  }

  // Scan for PLAN-*.md files and extract must_haves from each
  const files = fs.readdirSync(phaseDir);
  const planFiles = files.filter(f => /^PLAN-\d+\.md$/.test(f)).sort();

  const combinedMustHaves = { truths: [], artifacts: [], key_links: [] };

  for (const planFile of planFiles) {
    const content = fs.readFileSync(path.join(phaseDir, planFile), 'utf8');
    const mustHaves = extractMustHaves(content);
    combinedMustHaves.truths.push(...mustHaves.truths);
    combinedMustHaves.artifacts.push(...mustHaves.artifacts);
    combinedMustHaves.key_links.push(...mustHaves.key_links);
  }

  // Scan for SUMMARY-*.md files for cross-referencing
  const summaryFiles = files.filter(f => /^SUMMARY-\d+\.md$/.test(f)).sort();
  const summaryPaths = summaryFiles.map(f => path.join(phaseDir, f));

  // Extract phase-modified files for anti-pattern scanning
  const projectDir = path.dirname(devcortexDir);
  const planFullPaths = planFiles.map(f => path.join(phaseDir, f));
  const phaseFiles = extractPhaseFiles(planFullPaths, summaryPaths, projectDir);

  // Run anti-pattern scan on phase files
  const apResults = antiPatterns.scanFiles(projectDir, { files: phaseFiles });

  // Build Nyquist section based on state config
  const nyquistEnabled = state.workflow?.nyquist_validation ?? false;
  const nyquistInstructions = [
    'For each must_have truth, search test files for a matching test:',
    '- Extract key words from the truth statement (ignore stop words: can, the, a, is, are, and, or, to, in, for, with)',
    '- Search test file describe/it/test blocks for 60%+ keyword overlap',
    '- Report coverage ratio: N truths with matching tests / M total truths'
  ].join('\n');
  const nyquistSection = nyquistEnabled ? nyquistInstructions : 'Nyquist validation not enabled.';

  // Build verification output path
  const outputPath = path.join(phaseDir, 'VERIFICATION.md');

  // Get verifier agent metadata and resolve model
  const verifierAgent = getAgent('verifier');
  const model = resolveModel('verifier', state);

  // Log spawn event
  logEvent(devcortexDir, phaseNumber, {
    type: 'spawn',
    agent: 'verifier',
    truths: combinedMustHaves.truths.length,
    artifacts: combinedMustHaves.artifacts.length,
    key_links: combinedMustHaves.key_links.length
  });

  // Load verifier template with framework overlay
  const framework = getDetectedFramework(devcortexDir);
  const template = loadTemplateWithOverlay('verifier', framework);
  const mustHavesFormatted = [
    '**Truths:**',
    ...combinedMustHaves.truths.map(t => `- ${t}`),
    '',
    '**Artifacts:**',
    ...combinedMustHaves.artifacts.map(a => `- ${a.path}`),
    '',
    '**Key Links:**',
    ...combinedMustHaves.key_links.map(k => `- ${k.from}`)
  ].join('\n');

  const basePrompt = interpolate(template, {
    must_haves: mustHavesFormatted,
    output_path: outputPath,
    anti_pattern_results: formatAntiPatternResults(apResults),
    nyquist_section: nyquistSection,
    stack_expertise: generateExpertise(devcortexDir, 'verifier')
  });

  // Enrich with specialist domain context
  const phaseName = state.phase?.phases?.find(p => p.number === phaseNumber)?.name || '';
  const specialistCtx = buildSpecialistContext(devcortexDir, phaseName);
  const prompt = specialistCtx ? basePrompt + '\n\n' + specialistCtx : basePrompt;

  // Read depth config from state (defaults to 'deep' for backward compatibility)
  const depthConfig = state.depth || 'deep';
  const depthLevelCount = depthConfig === 'shallow' ? 1 : depthConfig === 'standard' ? 2 : 3;

  const depthLevelDescriptions = [
    '- **Level 1 (Exists):** File exists and is non-empty',
    '- **Level 2 (Substantive):** Contains real implementation, no stubs or TODO-only content',
    '- **Level 3 (Wired):** Properly imported and consumed by dependent modules'
  ];

  // Append depth and scoring instructions
  const depthInstruction = [
    '',
    `## Depth Levels (configured: ${depthConfig})`,
    '',
    `Apply ${depthLevelCount} verification depth level${depthLevelCount > 1 ? 's' : ''} to each artifact:`,
    ...depthLevelDescriptions.slice(0, depthLevelCount),
    '',
    '## Scoring',
    '',
    'Report results as: must_haves_verified / must_haves_total',
    'Status levels: passed (100%), gaps_found (<100%), human_needed (automated passed, human gate pending)'
  ].join('\n');

  // Append SUMMARY.md cross-reference paths
  const summarySection = summaryPaths.length > 0
    ? '\n\n## SUMMARY.md Cross-References\n\n' + summaryPaths.map(s => `- ${s}`).join('\n')
    : '';

  const fullPrompt = prompt + depthInstruction + summarySection + (adversarial ? buildAdversarialSection() : '');

  // Cost tracking: canSpend check and recordInvocation
  try {
    const inputTokens = estimateTokens(fullPrompt);
    const outputTokens = Math.ceil(inputTokens * 0.3);
    const spendCheck = canSpend(devcortexDir, inputTokens * 0.000015 + outputTokens * 0.000075);
    if (!spendCheck.allowed) {
      error(`Budget exceeded: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
    }
    if (spendCheck.reason) {
      output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
    }
    recordInvocation(devcortexDir, {
      agent: 'verifier',
      phase: phaseNumber,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      model: model
    });
  } catch { /* cost tracking is non-fatal */ }

  // Update state
  try {
    syncPhaseStatus(state, 'verifying', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  const result = {
    action: 'verify-phase',
    phase: phaseNumber,
    must_haves: combinedMustHaves,
    output_path: outputPath,
    prompt: fullPrompt,
    model,
    depth_levels: depthLevelCount,
    depth_config: depthConfig,
    scoring: true,
    adversarial,
    summary_paths: summaryPaths,
    anti_pattern_scan: apResults
  };

  // Add recovery instructions when --auto-recover is set
  if (autoRecover) {
    const recoveryInstructions = buildRecoveryInstructions(phaseNumber, devcortexDir, state);
    result.recovery = {
      enabled: true,
      max_cycles: 3,
      instructions: recoveryInstructions,
      buildDebuggerForGap: (gapSlug, errorCtx, taskCtx) =>
        buildDebuggerSpawnInstructions(gapSlug, errorCtx, taskCtx, '', state)
    };

    // Log recovery config event
    logEvent(devcortexDir, phaseNumber, {
      type: 'recovery_config',
      auto_recover: true,
      max_cycles: 3
    });
  }

  const humanLines = [
    `[devcortex] Verifier instructions generated for Phase ${phaseNumber}`,
    `[devcortex] Truths: ${combinedMustHaves.truths.length}`,
    `[devcortex] Artifacts: ${combinedMustHaves.artifacts.length}`,
    `[devcortex] Model: ${model}`,
    `[devcortex] Depth: ${depthConfig} (${depthLevelCount} level${depthLevelCount > 1 ? 's' : ''})`,
    `[devcortex] Adversarial pass: ${adversarial ? 'on (refute each must_have)' : 'off'}`,
    `[devcortex] Output: ${outputPath}`,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-verifier', model)}) to spawn the verifier. Do NOT use other agent types.`,
    '',
    fullPrompt
  ];
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Handle --save-results: write VERIFICATION.md and update state.
 */
function handleSaveResults(args, saveIdx, devcortexDir, state) {
  const resultsJson = args[saveIdx + 1];
  if (!resultsJson) {
    error('--save-results requires a JSON argument');
    return { action: 'error', error: 'missing-argument', recovery: "Provide JSON results: --save-results '{\"passed\":true,\"checks\":[...]}'" };
  }

  let results;
  try {
    results = JSON.parse(resultsJson);
  } catch {
    error('Invalid JSON for --save-results');
    return { action: 'error', error: 'invalid-json', recovery: "Ensure valid JSON syntax for --save-results argument" };
  }
  if (!results || typeof results !== 'object') {
    error('--save-results requires a JSON object');
    return { action: 'error', error: 'invalid-json', recovery: "Provide a JSON object (not null or primitive) for --save-results" };
  }

  // Validate checks array is present and non-empty
  if (!Array.isArray(results.checks) || results.checks.length === 0) {
    error('--save-results requires a "checks" array with at least one verification result');
    return { action: 'error', error: 'missing-checks', recovery: "Include a 'checks' array with verification results in the JSON argument" };
  }

  // Determine phase (support --phase flag)
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0
    ? parseInt(args[phaseIdx + 1], 10)
    : state.phase.current;
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);

  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found. Cannot save verification results.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  // Hard gate: review must be completed AND passed before saving verification results
  const reviewCheck = requirePassedReview(phaseDir);
  if (!reviewCheck.passed) {
    error(`Review gate: ${reviewCheck.reason}`);
    return { action: 'error', error: 'review-required', reviewStatus: reviewCheck.status, recovery: reviewCheck.reason };
  }

  // Determine granular status from results
  // Supported statuses: passed, partial, gaps_found, human_needed, failed
  const VALID_STATUSES = ['passed', 'partial', 'gaps_found', 'human_needed', 'failed'];
  const granularStatus = (results.status && VALID_STATUSES.includes(results.status))
    ? results.status
    : (results.passed ? 'passed' : 'failed');

  // Write VERIFICATION.md with YAML frontmatter (required by auto-detect path)
  const lines = [
    '---',
    `status: ${granularStatus}`,
    `phase: ${phaseNumber}`,
    '---',
    '',
    '# Verification Results',
    '',
    `Phase: ${phaseNumber}`,
    `Status: ${granularStatus}`,
    `Overall: ${granularStatus === 'passed' ? 'PASSED' : granularStatus.toUpperCase()}`,
    '',
    '## Checks',
    ''
  ];

  if (Array.isArray(results.checks)) {
    for (const check of results.checks) {
      if (!check || typeof check !== 'object') continue;
      lines.push(`- [${check.passed ? 'x' : ' '}] ${check.name || 'unknown'} (${check.level || '?'})`);
    }
  }

  lines.push('');

  // Map granular status to state status:
  // passed -> verified; partial/gaps_found/human_needed/failed -> verification-failed
  const newStatus = granularStatus === 'passed' ? 'verified' : 'verification-failed';
  try {
    // Two-step transition: ensure we go through 'verifying' first if needed
    try { syncPhaseStatus(state, 'verifying', phaseNumber); } catch { /* may already be verifying or later */ }
    syncPhaseStatus(state, newStatus, phaseNumber);
  } catch (e) {
    error(`State validation failed: ${e.message}`);
    return { action: 'error', error: 'state-validation-failed', recovery: 'Check devcortex.json state integrity and retry' };
  }

  // Write VERIFICATION.md BEFORE writeState so the artifact exists even if writeState crashes
  atomicWriteSync(path.join(phaseDir, 'VERIFICATION.md'), lines.join('\n'));

  writeState(devcortexDir, state);

  const STATUS_MESSAGES = {
    passed: 'Verification passed! Run /devcortex:complete to finalize.',
    partial: 'Verification partial: some checks incomplete. Fix gaps and re-verify.',
    gaps_found: 'Verification gaps found. Fix gaps and re-verify.',
    human_needed: 'Verification requires human review. Address flagged items and re-verify.',
    failed: 'Verification failed. Fix gaps and re-verify.'
  };
  const msg = STATUS_MESSAGES[granularStatus] || STATUS_MESSAGES.failed;
  const passed = granularStatus === 'passed';
  const nextAction = passed ? '/devcortex:complete' : '/devcortex:execute';
  output({ action: 'results-saved', passed, status: granularStatus, nextAction }, `[devcortex] ${msg}`);
  return { action: 'results-saved', passed, status: granularStatus, nextAction };
}

/**
 * Build recovery protocol instructions for the verifier agent.
 * These instructions tell the orchestrator how to handle gaps with debugger agents.
 *
 * @param {number} phaseNumber
 * @param {string} devcortexDir
 * @param {object} state
 * @returns {string} Markdown instruction block
 */
function buildRecoveryInstructions(phaseNumber, devcortexDir, state) {
  return [
    '## Recovery Protocol',
    '',
    'When verification finds gaps, enter autonomous recovery mode:',
    '',
    '### Recovery Loop (max 3 cycles)',
    '',
    'For each cycle (1 to 3):',
    '1. Identify all unresolved gaps from verification results',
    '2. For each gap, spawn a debugger agent using `devcortex execute --spot-check` context:',
    '   - Pass the gap description as error context',
    '   - Pass the must_have truth/artifact as task context',
    '   - The debugger will diagnose and fix the issue',
    '3. After all debuggers complete, re-verify: `devcortex verify --phase ' + phaseNumber + ' --save-results`',
    '4. Log progress: `devcortex verify --log-recovery \'{"type":"re_verify","cycle":N,"passed":false,"remaining_gaps":M}\'`',
    '',
    '### Non-Convergence Detection',
    '',
    'Track gap count between cycles. If the gap count is not decreasing between',
    'cycle N and cycle N+1 (gaps stay same or increase), trigger early escalation',
    'after cycle 2 instead of waiting for cycle 3.',
    '',
    '### Escalation',
    '',
    'After 3 failed cycles (or early escalation on non-convergence):',
    '- Output remaining gaps with descriptions',
    '- Suggest: "Run `/devcortex:plan --gaps` to create targeted fix plans for remaining gaps"',
    '- Log: `devcortex verify --log-recovery \'{"type":"recovery_escalated","cycles":N,"remaining_gaps":["gap-slug"]}\'`',
    '',
    '### JSONL Logging',
    '',
    'Log each recovery event via CLI:',
    '- `devcortex verify --log-recovery \'{"type":"recovery_start","cycle":1,"gaps":N}\'`',
    '- `devcortex verify --log-recovery \'{"type":"debugger_spawn","cycle":1,"gap":"gap-slug"}\'`',
    '- `devcortex verify --log-recovery \'{"type":"debugger_result","cycle":1,"gap":"gap-slug","status":"resolved"}\'`',
    '- `devcortex verify --log-recovery \'{"type":"re_verify","cycle":1,"passed":false,"remaining_gaps":N}\'`',
    '- `devcortex verify --log-recovery \'{"type":"recovery_complete","cycles":N,"final_status":"passed"}\'`'
  ].join('\n');
}

/**
 * Handle --log-recovery: log a recovery event to phase JSONL.
 *
 * @param {string[]} args
 * @param {number} logRecoveryIdx
 * @param {string} devcortexDir
 * @param {object} state
 * @returns {object}
 */
function handleLogRecovery(args, logRecoveryIdx, devcortexDir, state) {
  const eventJson = args[logRecoveryIdx + 1];
  if (!eventJson) {
    error('--log-recovery requires a JSON argument');
    return { action: 'error', error: 'missing-argument', recovery: "Provide JSON event data: --log-recovery '{\"type\":\"...\"}'" };
  }

  let event;
  try {
    event = JSON.parse(eventJson);
  } catch {
    error('Invalid JSON for --log-recovery');
    return { action: 'error', error: 'invalid-json', recovery: "Ensure valid JSON syntax for --log-recovery argument" };
  }

  // Determine phase
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0
    ? parseInt(args[phaseIdx + 1], 10)
    : state.phase.current;

  if (!event || typeof event !== 'object') {
    error('--log-recovery requires a JSON object, not null/primitive');
    return { action: 'error', error: 'invalid-json', recovery: "Provide a JSON object (not null or primitive) for --log-recovery" };
  }

  logEvent(devcortexDir, phaseNumber, event);
  output({ action: 'recovery-logged', event }, `[devcortex] Recovery event logged: ${event.type || 'unknown'}`);
  return { action: 'recovery-logged', event };
}

/**
 * Adversarial verification: a mandatory refutation pass appended to the
 * verifier prompt. Confirmation bias is the main way verification rubber-stamps
 * broken work; this forces the verifier to actively try to PROVE each must_have
 * is NOT met before it may mark it verified.
 * @returns {string}
 */
function buildAdversarialSection() {
  return [
    '',
    '## Adversarial Pass (MANDATORY — do this before scoring)',
    '',
    'For EACH must_have, switch stance and try to REFUTE it. Confirmation is not',
    'verification — assume the implementation is lying until the evidence forces',
    'you to conclude otherwise.',
    '',
    '1. State the strongest case that this must_have is NOT actually met.',
    '2. Hunt for the counter-evidence that would prove it:',
    '   - Is the artifact real, or a stub / TODO / empty shell / hard-coded stub return?',
    '   - Is it actually WIRED in (imported and called), or dead code nothing reaches?',
    '   - Is the behavior covered by a test that genuinely exercises it (not a test',
    '     asserting `true`, skipped, or never run)? Run the test if you can.',
    '   - Does it survive an edge/error case, or only the happy path?',
    '   - For a git-backed project: is the change COMMITTED, or just sitting unstaged?',
    '3. Only mark a must_have verified if your refutation attempt FAILS — i.e. you',
    '   could not find counter-evidence. If refutation succeeds or is inconclusive,',
    '   mark it a GAP with the specific counter-evidence you found.',
    '',
    'Record one line per must_have: `<id>: refuted | survived-refutation — <evidence>`.'
  ].join('\n');
}

module.exports = { run, buildAdversarialSection };
