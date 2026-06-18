'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { output, prefix } = require('../core.cjs');
const { readState } = require('../state.cjs');
const { findPhaseDir } = require('../phase-utils.cjs');
const { generateExpertise } = require('../stack-expert.cjs');
const { recordInvocation } = require('../cost.cjs');
const { RecoverableError, ERROR_CODES } = require('../errors.cjs');

async function run(args = []) {
  const { values } = parseArgs({
    args,
    options: {
      phase: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false
  });

  const devcortexDir = path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);
  if (!state) throw new RecoverableError('No devcortex state found.', { code: ERROR_CODES.STATE_MISSING });

  const targetPhase = values.phase ? parseInt(values.phase, 10) : state.phase?.current;
  if (!targetPhase) throw new RecoverableError('No active phase.', { code: ERROR_CODES.COMMAND_PRECONDITION });

  const phaseDir = findPhaseDir(devcortexDir, targetPhase);
  if (!phaseDir) throw new RecoverableError(`Phase ${targetPhase} directory not found.`, { code: ERROR_CODES.PHASE_DIR_MISSING });

  // Gather context: plans, summaries, verification
  const plans = [];
  const summaries = [];
  let verification = '';

  const files = fs.readdirSync(phaseDir);
  for (const f of files) {
    const filePath = path.join(phaseDir, f);
    try { if (!fs.statSync(filePath).isFile()) continue; } catch { continue; }
    const content = fs.readFileSync(filePath, 'utf8');
    if (f.startsWith('PLAN-') && f.endsWith('.md')) plans.push(content);
    if (f.startsWith('SUMMARY-') && f.endsWith('.md')) summaries.push(content);
    if (f === 'VERIFICATION.md') verification = content;
  }

  // Get stack expertise for test framework detection
  const expertise = generateExpertise(devcortexDir, 'verifier');

  // Build test generation prompt
  const prompt = buildTestPrompt(targetPhase, plans, summaries, verification, expertise, state);

  if (values.json) {
    console.log(JSON.stringify({ action: 'add-tests', phase: targetPhase, prompt }, null, 2));
    return { action: 'add-tests', phase: targetPhase, prompt };
  }

  // Output the prompt for the agent to follow
  output({ action: 'add-tests', phase: targetPhase }, prompt);

  // Record invocation for cost tracking (non-fatal)
  try {
    recordInvocation(devcortexDir, {
      agent: 'test-generator',
      phase: targetPhase,
      model: 'inherit',
      input_tokens: Math.ceil(prompt.length / 4),
      output_tokens: Math.ceil(prompt.length / 4 * 0.5)
    });
  } catch { /* cost tracking is non-fatal */ }

  return { action: 'add-tests', phase: targetPhase, prompt };
}

function buildTestPrompt(phase, plans, summaries, verification, expertise, state) {
  const lines = [];
  lines.push(`# Test Generation for Phase ${phase}`);
  lines.push('');
  lines.push('## Stack Expertise');
  lines.push(expertise || 'No stack detection available.');
  lines.push('');

  if (plans.length > 0) {
    lines.push('## Plan Requirements');
    for (const plan of plans) {
      // Extract must_haves from plan
      const mustHaveMatch = plan.match(/must_haves?:?\s*\n([\s\S]*?)(?:\n##|\n---|\z)/i);
      if (mustHaveMatch) lines.push(mustHaveMatch[1]);
    }
    lines.push('');
  }

  if (summaries.length > 0) {
    lines.push('## Implementation Summary');
    for (const summary of summaries) {
      const excerpt = summary.slice(0, 2000);
      lines.push(excerpt);
    }
    lines.push('');
  }

  if (verification) {
    lines.push('## Verification Results');
    lines.push(verification.slice(0, 1500));
    lines.push('');
  }

  lines.push('## Instructions');
  lines.push('Generate comprehensive tests for the implementation above:');
  lines.push('1. One test file per major feature/component');
  lines.push('2. Cover all must_have requirements as individual test cases');
  lines.push('3. Include edge cases and error handling tests');
  lines.push('4. Use the detected test framework');
  lines.push('5. Place tests in the project\'s standard test directory');

  return lines.join('\n');
}

module.exports = { run };
