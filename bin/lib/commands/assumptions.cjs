'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { output, prefix } = require('../core.cjs');
const { readState } = require('../state.cjs');
const { findPhaseDir } = require('../phase-utils.cjs');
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
  if (!targetPhase) {
    return { action: 'error', error: 'no-active-phase', recovery: 'Start a story or task first' };
  }

  // Gather context
  const context = gatherPhaseContext(devcortexDir, targetPhase, state);

  // Build assumptions prompt
  const prompt = buildAssumptionsPrompt(targetPhase, context, state);

  if (values.json) {
    console.log(JSON.stringify({ action: 'assumptions', phase: targetPhase, prompt }, null, 2));
    return { action: 'assumptions', phase: targetPhase, prompt };
  }

  output({ action: 'assumptions', phase: targetPhase }, prompt);

  // Record invocation for cost tracking (non-fatal)
  try {
    recordInvocation(devcortexDir, {
      agent: 'assumptions',
      phase: targetPhase || 0,
      model: 'inherit',
      input_tokens: Math.ceil(prompt.length / 4),
      output_tokens: Math.ceil(prompt.length / 4 * 0.5)
    });
  } catch { /* cost tracking is non-fatal */ }

  return { action: 'assumptions', phase: targetPhase, prompt };
}

function gatherPhaseContext(devcortexDir, targetPhase, state) {
  const context = { contextMd: '', phaseGoal: '', requirements: '' };

  const phaseDir = findPhaseDir(devcortexDir, targetPhase);
  if (phaseDir) {
    const contextPath = path.join(phaseDir, 'CONTEXT.md');
    if (fs.existsSync(contextPath)) context.contextMd = fs.readFileSync(contextPath, 'utf8');

    const reqPath = path.join(phaseDir, 'REQUIREMENTS.md');
    if (fs.existsSync(reqPath)) context.requirements = fs.readFileSync(reqPath, 'utf8');
  }

  // Get phase goal from state
  if (Array.isArray(state.phase?.phases)) {
    const phase = state.phase.phases.find(p => p.number === targetPhase);
    if (phase) context.phaseGoal = phase.name || '';
  }

  return context;
}

function buildAssumptionsPrompt(phase, context, state) {
  const lines = [];
  lines.push(`# Assumptions Surface — Phase ${phase}`);
  lines.push('');
  lines.push('Before planning begins, list ALL assumptions about this phase:');
  lines.push('');
  lines.push('## Categories to Check');
  lines.push('');
  lines.push('### 1. Implementation Approach');
  lines.push('- What architecture pattern will be used?');
  lines.push('- Which existing code will be modified vs. new code created?');
  lines.push('- What abstraction level is appropriate?');
  lines.push('');
  lines.push('### 2. Dependencies & Prerequisites');
  lines.push('- What must be installed/configured before starting?');
  lines.push('- Which phases must be complete first?');
  lines.push('- Are there external service dependencies?');
  lines.push('');
  lines.push('### 3. Scope Boundaries');
  lines.push('- What is explicitly OUT of scope?');
  lines.push('- What edge cases will NOT be handled?');
  lines.push('- Which platforms/browsers/versions are targeted?');
  lines.push('');
  lines.push('### 4. Risk Areas');
  lines.push('- What could go wrong?');
  lines.push('- What are the performance implications?');
  lines.push('- Are there security considerations?');
  lines.push('');

  if (context.phaseGoal) {
    lines.push(`## Phase Goal: ${context.phaseGoal}`);
    lines.push('');
  }

  if (context.contextMd) {
    lines.push('## Phase Context');
    lines.push(context.contextMd.slice(0, 2000));
    lines.push('');
  }

  if (context.requirements) {
    lines.push('## Requirements');
    lines.push(context.requirements.slice(0, 2000));
    lines.push('');
  }

  lines.push('## Output Format');
  lines.push('List each assumption with:');
  lines.push('- **Assumption:** What you\'re assuming');
  lines.push('- **Risk if wrong:** What breaks if this assumption is incorrect');
  lines.push('- **Validation:** How to verify this assumption');

  return lines.join('\n');
}

module.exports = { run };
