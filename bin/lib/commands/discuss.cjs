'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, atomicWriteSync, syncPhaseStatus, validatePhaseOrder } = require('../state.cjs');
const { resolveModel, agentToolRef } = require('../agents.cjs');
const { padPhaseNumber } = require('../phase-utils.cjs');
const { parseRoadmap } = require('../roadmap.cjs');
const { loadTemplate, interpolate } = require('../templates.cjs');
const { output, error, success, prefix, pipelineGate } = require('../core.cjs');
const { generateExpertise } = require('../stack-expert.cjs');
const { resolveResearchEvidence } = require('../research-gate.cjs');

/**
 * Find the phase directory under .devcortex/phases/ matching a phase number.
 * Looks for directories starting with "NN-" (zero-padded).
 * Creates the directory if it doesn't exist.
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {number} phaseNumber
 * @param {string} phaseName
 * @returns {string} Path to phase directory
 */
function ensurePhaseDir(devcortexDir, phaseNumber, phaseName) {
  const phasesDir = path.join(devcortexDir, 'phases');
  if (!fs.existsSync(phasesDir)) {
    fs.mkdirSync(phasesDir, { recursive: true });
  }

  const padded = padPhaseNumber(phaseNumber);

  // Look for existing directory with this number prefix
  const existing = fs.readdirSync(phasesDir).find(d => d.startsWith(`${padded}-`));
  if (existing) {
    return path.join(phasesDir, existing);
  }

  // Create new directory
  const dirName = `${padded}-${phaseName}`;
  const dirPath = path.join(phasesDir, dirName);
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

/**
 * Try to find the best available research evidence for a phase.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {object|null}
 */
function findResearchEvidence(devcortexDir, phaseNumber) {
  const phasesDir = path.join(devcortexDir, 'phases');
  if (!fs.existsSync(phasesDir)) return null;

  const padded = padPhaseNumber(phaseNumber);
  const dirs = fs.readdirSync(phasesDir).filter(d => d.startsWith(`${padded}-`));

  for (const dir of dirs) {
    const evidence = resolveResearchEvidence(path.join(phasesDir, dir));
    if (evidence) return evidence;
  }
  return null;
}

/**
 * Run the discuss command.
 *
 * Analyze mode (default): Output gray-area analysis instructions for Claude.
 * Save mode (--save --decisions <json>): Persist decisions to CONTEXT.md.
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
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const isSave = args.includes('--save');

  if (isSave) {
    return handleSave(args, devcortexDir, state);
  }

  return handleAnalyze(args, devcortexDir, state);
}

/**
 * Handle analyze mode: output gray-area analysis instructions.
 */
function handleAnalyze(args, devcortexDir, state) {
  // Parse phase number: supports both `discuss 1` and `discuss --phase 1`
  const phaseIdx = args.indexOf('--phase');
  let phaseNumber;
  if (phaseIdx >= 0) {
    phaseNumber = parseInt(args[phaseIdx + 1], 10);
  } else {
    // Check for positional argument (first non-flag arg)
    const positional = args.find(a => !a.startsWith('--') && !isNaN(parseInt(a, 10)));
    phaseNumber = positional ? parseInt(positional, 10) : state.phase.current;
  }

  // Read roadmap for phase details
  const roadmap = parseRoadmap(devcortexDir);
  const phase = roadmap.phases.find(p => p.number === phaseNumber);

  if (!phase) {
    const available = roadmap.phases.map(p => p.number).join(', ') || 'none';
    error(`Phase ${phaseNumber} not found in roadmap. Available phases: ${available}. Run /devcortex:progress to see current state.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  // Validate phase ordering (skippable with --force)
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !args.includes('--force')) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  // Check for research evidence
  const researchEvidence = findResearchEvidence(devcortexDir, phaseNumber);

  // Load and interpolate template
  const template = loadTemplate('discuss');
  const researchSection = researchEvidence
    ? `**Research Evidence (${researchEvidence.sourceLabel}):**\n${researchEvidence.content}`
    : '_No research summary available for this phase._';

  // Load prior decisions if re-discussing (CONTEXT.md already exists)
  // Use read-only lookup (findPhaseDir) — not ensurePhaseDir which creates dirs as side effect
  let priorDecisionsSection = '';
  const existingPhaseDir = (() => {
    const phasesDir = path.join(devcortexDir, 'phases');
    if (!fs.existsSync(phasesDir)) return null;
    const padded = padPhaseNumber(phaseNumber);
    const match = fs.readdirSync(phasesDir).find(d => d.startsWith(`${padded}-`));
    return match ? path.join(phasesDir, match) : null;
  })();
  if (existingPhaseDir) {
    try {
      const contextPath = path.join(existingPhaseDir, 'CONTEXT.md');
      if (fs.existsSync(contextPath)) {
        const prior = fs.readFileSync(contextPath, 'utf8');
        priorDecisionsSection = `## Prior Decisions (from previous discussion)\n\nThe following decisions were already made. Build on these — don't re-ask resolved questions. Look for NEW gray areas that these decisions reveal.\n\n${prior}`;
      }
    } catch { /* ignore read errors */ }
  }

  const prompt = interpolate(template, {
    phase_number: phaseNumber,
    phase_name: phase.name,
    phase_goal: phase.goal,
    phase_requirements: (Array.isArray(phase.requirements) ? phase.requirements.join(', ') : '') || 'None specified',
    research_section: researchSection,
    prior_decisions_section: priorDecisionsSection,
    stack_expertise: generateExpertise(devcortexDir, 'planner')
  });

  // Update status
  try {
    syncPhaseStatus(state, 'discussing', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  const result = {
    action: 'discuss-phase',
    phase: phaseNumber,
    goal: phase.goal,
    requirements: phase.requirements,
    research_summary: researchEvidence ? researchEvidence.content : null,
    prompt,
    nextAction: '/devcortex:plan'
  };

  // Human-readable output
  const humanLines = [
    `[devcortex] Discussion analysis for Phase ${phaseNumber}: ${phase.name}`,
    '',
    `IMPORTANT: If you need to explore the codebase, use the Agent tool (${agentToolRef('devcortex-researcher', resolveModel('researcher', state))}). Do NOT use other agent types.`,
    '',
    prompt
  ];
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Handle save mode: create CONTEXT.md with decisions.
 */
function handleSave(args, devcortexDir, state) {
  const decisionsIdx = args.indexOf('--decisions');
  if (decisionsIdx < 0 || !args[decisionsIdx + 1]) {
    error('--save requires --decisions <json>');
    return { action: 'error', error: 'missing-decisions', recovery: 'Provide decisions JSON: --save --decisions \'{"decisions":["..."]}\'' };
  }

  let decisionsData;
  try {
    decisionsData = JSON.parse(args[decisionsIdx + 1]);
  } catch {
    error('Invalid JSON for --decisions');
    return { action: 'error', error: 'invalid-json', recovery: 'Ensure --decisions value is valid JSON' };
  }

  // Support --phase flag to save to a specific phase (not just current)
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0
    ? parseInt(args[phaseIdx + 1], 10)
    : state.phase.current;
  // Validate phase ordering (skippable with --force, symmetric with handleAnalyze)
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !args.includes('--force')) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  const roadmap = parseRoadmap(devcortexDir);
  const phase = roadmap.phases.find(p => p.number === phaseNumber);
  const phaseName = phase ? phase.name : `Phase-${phaseNumber}`;

  // Ensure phase directory exists
  const phaseDir = ensurePhaseDir(devcortexDir, phaseNumber, phaseName);

  // Build CONTEXT.md content
  const decisions = decisionsData.decisions || [];
  const specifics = decisionsData.specifics || [];
  const deferred = decisionsData.deferred || [];

  const lines = [
    `# Phase ${phaseNumber}: ${phaseName} -- Context`,
    '',
    '<decisions>',
    '',
    '## Locked Decisions',
    '',
    ...decisions.map(d => `- ${d}`),
    '',
    '</decisions>',
    '',
    '<specifics>',
    '',
    '## Specific Approaches',
    '',
    ...specifics.map(s => `- ${s}`),
    '',
    '</specifics>',
    '',
    '<deferred>',
    '',
    '## Deferred Ideas',
    '',
    ...deferred.map(d => `- ${d}`),
    '',
    '</deferred>',
    ''
  ];

  const contextPath = path.join(phaseDir, 'CONTEXT.md');
  atomicWriteSync(contextPath, lines.join('\n'));

  // Update state
  try {
    syncPhaseStatus(state, 'discussed', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  const result = {
    action: 'context-saved',
    phase: phaseNumber,
    path: contextPath,
    nextAction: '/devcortex:plan'
  };

  const humanLines = [
    prefix('Context captured.'),
    pipelineGate(`npx devcortex plan --phase ${phaseNumber}`)
  ].join('\n');
  output(result, humanLines);

  return result;
}

module.exports = { run };
