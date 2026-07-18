'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { output, error, prefix } = require('../core.cjs');
const { readState, findPhaseDir } = require('../state.cjs');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { loadTemplate } = require('../templates.cjs');
const { logEvent } = require('../logger.cjs');
const { recordInvocation, estimateTokens, canSpend } = require('../cost.cjs');

/**
 * Run the debug command — standalone debugging with devcortex-debugger agent.
 * Uses 4-phase scientific method: Observe → Hypothesize → Test → Conclude.
 *
 * @param {string[]} args - CLI arguments (issue description)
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

  // Parse issue description from args
  const isList = args.includes('--list');
  if (isList) return handleList(devcortexDir);

  const isResume = args.includes('--resume');
  if (isResume) return handleResume(args, devcortexDir, state);

  const issueDescription = args.filter(a => !a.startsWith('--')).join(' ').trim();
  if (!issueDescription) {
    error('Please provide an issue description: devcortex debug "error message or symptoms"');
    return { action: 'error', error: 'no-description', recovery: 'Usage: devcortex debug "error message or symptoms"' };
  }

  return handleNewDebug(issueDescription, devcortexDir, state);
}

/**
 * Start a new debug session.
 */
function handleNewDebug(issueDescription, devcortexDir, state) {
  const debugDir = path.join(devcortexDir, 'debug');
  if (!fs.existsSync(debugDir)) {
    fs.mkdirSync(debugDir, { recursive: true });
  }

  // Create session file
  const slug = issueDescription.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  let sessionPath = path.join(debugDir, `issue-${slug}.md`);

  // Check for existing session
  if (fs.existsSync(sessionPath)) {
    let existing;
    try {
      existing = fs.readFileSync(sessionPath, 'utf8');
    } catch {
      existing = '';
    }
    if (existing.includes('## DEBUG RESOLVED')) {
      output({ action: 'already-resolved', session: sessionPath }, prefix(`This issue was already resolved. See ${sessionPath}`));
      return { action: 'already-resolved', session: sessionPath };
    }
    // Existing unresolved session with same slug — disambiguate with timestamp
    const ts = Date.now().toString(36);
    sessionPath = path.join(debugDir, `issue-${slug}-${ts}.md`);
  }

  // Get debugger agent info
  const debuggerAgent = getAgent('debugger');
  const model = resolveModel('debugger', state);

  // Build debugger prompt
  let template;
  try {
    template = loadTemplate('debugger');
  } catch {
    template = '';
  }

  const phaseDir = state.phase.current > 0
    ? findPhaseDir(devcortexDir, state.phase.current)
    : null;

  const contextFiles = [];
  if (phaseDir) {
    const files = fs.readdirSync(phaseDir).filter(f => f.endsWith('.md'));
    for (const f of files) {
      contextFiles.push(path.join(phaseDir, f));
    }
  }

  const prompt = [
    template || '# Debug Session',
    '',
    '## Issue',
    issueDescription,
    '',
    '## Session File',
    `Write your investigation to: ${sessionPath}`,
    '',
    '## Context',
    `Phase: ${state.phase.current}`,
    `Status: ${state.phase.status}`,
    contextFiles.length > 0 ? `Phase files: ${contextFiles.join(', ')}` : 'No phase files available.',
    '',
    '## Method',
    '1. **Observe**: Gather symptoms — expected vs actual, error messages, timeline, reproduction steps',
    '2. **Hypothesize**: Form max 3 hypotheses ranked by likelihood',
    '3. **Test**: Test each hypothesis systematically with targeted reads/greps',
    '4. **Conclude**: Write root cause, fix description, and affected files',
    '',
    'Write `## DEBUG RESOLVED` when the root cause is found.',
    'Write `## EXECUTION FAILED` if unresolvable after 3 hypotheses.'
  ].join('\n');

  logEvent(devcortexDir, state.phase.current, {
    type: 'debug-start',
    issue: issueDescription.slice(0, 100)
  });

  // Cost tracking: canSpend check and recordInvocation
  try {
    const inputTokens = estimateTokens(prompt);
    const outputTokens = Math.ceil(inputTokens * 0.4);
    const spendCheck = canSpend(devcortexDir, inputTokens * 0.000015 + outputTokens * 0.000075);
    if (!spendCheck.allowed) {
      error(`Budget exceeded: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
    }
    if (spendCheck.reason) {
      output({ action: 'budget-warning', reason: spendCheck.reason }, prefix(`Warning: ${spendCheck.reason}`));
    }
    recordInvocation(devcortexDir, {
      agent: 'debugger',
      phase: state.phase.current,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      model: model
    });
  } catch { /* cost tracking is non-fatal */ }

  const result = {
    action: 'spawn-debugger',
    prompt,
    model,
    session: sessionPath,
    agent: 'devcortex-debugger'
  };

  output(result, [
    prefix(`Debug session started: ${slug}`),
    prefix(`Session file: ${sessionPath}`),
    prefix(`Model: ${model}`),
    '',
    'Spawn the devcortex-debugger agent with the prompt above.',
    `Use: Agent tool with ${agentToolRef('devcortex-debugger', model)}`
  ].join('\n'));

  return result;
}

/**
 * List existing debug sessions.
 */
function handleList(devcortexDir) {
  const debugDir = path.join(devcortexDir, 'debug');
  if (!fs.existsSync(debugDir)) {
    output({ sessions: [] }, prefix('No debug sessions found.'));
    return { sessions: [] };
  }

  const files = fs.readdirSync(debugDir)
    .filter(f => f.startsWith('issue-') && f.endsWith('.md'))
    .map(f => {
      let content;
      try {
        content = fs.readFileSync(path.join(debugDir, f), 'utf8');
      } catch {
        content = '';
      }
      const resolved = content.includes('## DEBUG RESOLVED');
      return { file: f, resolved, path: path.join(debugDir, f) };
    });

  const lines = files.map(f =>
    `  ${f.resolved ? '[RESOLVED]' : '[ACTIVE]  '} ${f.file}`
  );

  output({ sessions: files }, [
    prefix(`Debug sessions: ${files.length}`),
    ...lines
  ].join('\n'));

  return { sessions: files };
}

/**
 * Resume a debug session by --resume flag.
 */
function handleResume(args, devcortexDir, state) {
  const resumeIdx = args.indexOf('--resume');
  const sessionId = args[resumeIdx + 1];

  if (!sessionId) {
    error('--resume requires a session file name. Run devcortex debug --list to see sessions.');
    return { action: 'error', error: 'no-session-id', recovery: 'Run devcortex debug --list to see sessions' };
  }

  const debugDir = path.resolve(path.join(devcortexDir, 'debug'));
  const sessionPath = path.resolve(debugDir, sessionId);
  // Guard against path traversal (uses resolved paths to handle symlinks)
  if (!sessionPath.startsWith(debugDir + path.sep) && sessionPath !== debugDir) {
    error('Invalid session path — must be inside .devcortex/debug/');
    return { action: 'error', error: 'invalid-session-path', recovery: 'Provide a session file name from .devcortex/debug/' };
  }
  if (!fs.existsSync(sessionPath)) {
    error(`Session not found: ${sessionPath}`);
    return { action: 'error', error: 'session-not-found', recovery: 'Run devcortex debug --list to see available sessions' };
  }

  return handleResumeSession(sessionPath, devcortexDir, state);
}

/**
 * Resume an existing debug session.
 */
function handleResumeSession(sessionPath, devcortexDir, state) {
  let content;
  try {
    content = fs.readFileSync(sessionPath, 'utf8');
  } catch (err) {
    error(`Cannot read session file: ${err.message}`);
    return { action: 'error', error: 'corrupt-session', session: sessionPath, recovery: 'Delete the corrupt session file and start a new debug session' };
  }
  const model = resolveModel('debugger', state);

  const prompt = [
    '# Debug Session — Continuation',
    '',
    '## Previous Investigation',
    content,
    '',
    '## Instructions',
    'Continue the investigation from where it left off.',
    'Do NOT repeat already-tested hypotheses.',
    'Write `## DEBUG RESOLVED` when the root cause is found.',
    'Write `## EXECUTION FAILED` if unresolvable after 3 hypotheses.'
  ].join('\n');

  const result = {
    action: 'resume-debugger',
    prompt,
    model,
    session: sessionPath,
    agent: 'devcortex-debugger'
  };

  output(result, [
    prefix(`Resuming debug session: ${path.basename(sessionPath)}`),
    prefix(`Model: ${model}`),
    '',
    'Spawn the devcortex-debugger agent to continue investigation.'
  ].join('\n'));

  return result;
}

module.exports = { run };
