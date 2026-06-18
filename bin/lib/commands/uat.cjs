'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { output, error, prefix, pipelineGate } = require('../core.cjs');
const { readState, writeState, findPhaseDir } = require('../state.cjs');
const { logEvent } = require('../logger.cjs');

/**
 * Conversational UAT — user acceptance testing through interactive criteria validation.
 * Reads must_haves from PLAN files and presents each as a yes/no acceptance question.
 * @param {string[]} args
 * @param {object} [opts]
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);
  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;

  if (isNaN(phaseNumber)) {
    error('--phase requires a valid phase number.');
    return { action: 'error', error: 'invalid-phase-number', recovery: 'Usage: devcortex uat --phase <number>' };
  }

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  // Extract must_haves from PLAN files
  const files = fs.readdirSync(phaseDir).filter(f => /^PLAN-\d+\.md$/.test(f)).sort();
  const truths = [];
  for (const f of files) {
    const content = fs.readFileSync(path.join(phaseDir, f), 'utf8');
    const truthMatch = content.match(/truths:\s*\n((?:\s+-\s+[^\n]+\n?)*)/);
    if (truthMatch) {
      const lines = truthMatch[1].match(/^\s+-\s+(.+)$/gm);
      if (lines) {
        truths.push(...lines.map(l => l.replace(/^\s+-\s+/, '').replace(/^["']|["']$/g, '').trim()));
      }
    }
  }

  // Check if UAT.md already exists BEFORE truths check (UAT may have passed even if plans were modified)
  const uatPath = path.join(phaseDir, 'UAT.md');
  if (fs.existsSync(uatPath)) {
    const existing = fs.readFileSync(uatPath, 'utf8');
    const fmMatch = existing.match(/^---\n([\s\S]*?)\n---/);
    if (fmMatch && /^status:\s*PASSED\s*$/im.test(fmMatch[1])) {
      output(
        { action: 'uat-already-passed', phase: phaseNumber, nextAction: '/devcortex:complete' },
        [
          prefix(`Phase ${phaseNumber} UAT already passed.`),
          '',
          pipelineGate(`npx devcortex complete --phase ${phaseNumber}`)
        ].join('\n')
      );
      return { action: 'uat-already-passed', phase: phaseNumber, nextAction: '/devcortex:complete' };
    }
  }

  if (truths.length === 0) {
    error('No must_have truths found in plan files. Run /devcortex:plan first.');
    return { action: 'error', error: 'no-truths', nextAction: '/devcortex:plan', recovery: "Run '/devcortex:plan' to create plan files with must_have truths" };
  }

  // UAT path already resolved above

  logEvent(devcortexDir, phaseNumber, { type: 'uat-start', truths: truths.length });

  // Build UAT prompt — agent will use AskUserQuestion for each truth
  const uatPrompt = [
    `# User Acceptance Test — Phase ${phaseNumber}`,
    '',
    `You must verify ${truths.length} acceptance criteria with the user.`,
    'For EACH criterion below, ask the user to confirm it works as expected.',
    'Use AskUserQuestion for each one. Do NOT skip any.',
    '',
    '## Acceptance Criteria',
    '',
    ...truths.map((t, i) => `${i + 1}. ${t}`),
    '',
    '## Process',
    'For each criterion:',
    '1. Present the criterion clearly to the user',
    '2. Ask: "Does this work as expected? (yes/no/partial)"',
    '3. Record the answer',
    '4. If "no" or "partial": ask for details about what fails',
    '',
    '## Output',
    `Write results to: ${uatPath}`,
    '',
    'Format:',
    '```',
    '---',
    'phase: N',
    'status: PASSED | FAILED | PARTIAL',
    'passed: X/Y',
    '---',
    '',
    '## Results',
    '- [x] Criterion 1 — user confirmed',
    '- [ ] Criterion 2 — user reported: "description of issue"',
    '```',
    '',
    'Status rules:',
    '- ALL pass → status: PASSED',
    '- Any fail → status: FAILED',
    '- Mix of pass/partial → status: PARTIAL',
    '',
    'After writing UAT.md:',
    '- If PASSED: run `/devcortex:complete --phase N`',
    '- If FAILED/PARTIAL: run `/devcortex:execute` to fix issues, then re-run `/devcortex:uat`'
  ].join('\n');

  const result = {
    action: 'spawn-uat',
    phase: phaseNumber,
    truths: truths.length,
    prompt: uatPrompt,
    uatPath,
    nextAction: '/devcortex:complete'
  };

  output(result, [
    prefix(`UAT started for Phase ${phaseNumber}: ${truths.length} acceptance criteria`),
    prefix('Use AskUserQuestion to verify each criterion with the user.'),
    '',
    uatPrompt,
    '',
    pipelineGate(`npx devcortex complete --phase ${phaseNumber}`)
  ].join('\n'));

  return result;
}

module.exports = { run };
