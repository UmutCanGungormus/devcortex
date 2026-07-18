'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { loadTemplate, interpolate } = require('../templates.cjs');
const { readState } = require('../state.cjs');
const { scanFiles } = require('../security.cjs');
const { recordInvocation, estimateTokens, canSpend } = require('../cost.cjs');
const { output, error, prefix } = require('../core.cjs');

/**
 * Focus area to output file mapping.
 * Each mapper focus produces specific structured documents.
 */
const FOCUS_OUTPUT_MAP = {
  tech: ['STACK.md', 'INTEGRATIONS.md'],
  arch: ['ARCHITECTURE.md', 'STRUCTURE.md'],
  quality: ['CONVENTIONS.md', 'TESTING.md'],
  concerns: ['CONCERNS.md']
};

/**
 * Run the /devcortex:map command.
 * Generates mapper agent spawn instructions for codebase analysis.
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options
 * @param {string} [opts.devcortexDir] - Path to .devcortex/ directory
 * @returns {object} Spawn instructions or error
 */
function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error('No .devcortex directory found. Run `devcortex init` first.');
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const mapper = getAgent('mapper');
  const codebaseRoot = process.cwd();
  const outputDir = path.join(codebaseRoot, '.devcortex', 'codebase');

  // Parse --focus flag
  let focusAreas = mapper.focus;
  const focusIdx = args.indexOf('--focus');
  if (focusIdx !== -1 && args[focusIdx + 1]) {
    const requested = args[focusIdx + 1];
    if (!FOCUS_OUTPUT_MAP[requested]) {
      error(`Unknown focus: ${requested}. Valid: ${Object.keys(FOCUS_OUTPUT_MAP).join(', ')}`);
      return { action: 'error', error: 'invalid-focus', message: `Unknown focus: ${requested}. Valid: ${Object.keys(FOCUS_OUTPUT_MAP).join(', ')}`, recovery: `Valid focus areas: ${Object.keys(FOCUS_OUTPUT_MAP).join(', ')}` };
    }
    focusAreas = [requested];
  }

  // Load mapper template
  let template;
  try {
    template = loadTemplate(mapper.template);
  } catch {
    error('Could not load mapper template.');
    return { action: 'error', error: 'template-missing', message: 'Could not load mapper template', recovery: "Run 'devcortex update' to restore missing template files" };
  }

  // Build spawn instructions for each focus area
  const focusAgents = focusAreas.map(focus => {
    const prompt = interpolate(template, {
      focus,
      codebase_root: codebaseRoot,
      output_dir: outputDir
    });

    const model = resolveModel('mapper', state);

    return {
      focus,
      prompt,
      model,
      output_files: FOCUS_OUTPUT_MAP[focus]
    };
  });

  // Cost tracking: canSpend check and recordInvocation for each focus agent
  try {
    for (const fa of focusAgents) {
      const inputTokens = estimateTokens(fa.prompt);
      const outputTokens = Math.ceil(inputTokens * 0.5);
      const spendCheck = canSpend(devcortexDir, inputTokens * 0.000015 + outputTokens * 0.000075);
      if (!spendCheck.allowed) {
        error(`Budget exceeded: ${spendCheck.reason}`);
        return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
      }
      recordInvocation(devcortexDir, {
        agent: 'mapper',
        phase: 0,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        model: fa.model
      });
    }
  } catch { /* cost tracking is non-fatal */ }

  // Read parallelization setting
  const parallel = state.workflow?.mapper_parallelization ?? true;

  // Run security scan on output directory
  let scan_results = null;
  try {
    if (fs.existsSync(outputDir)) {
      scan_results = scanFiles(outputDir);
    }
  } catch {
    // Scan failure is non-fatal; leave scan_results as null
  }

  const result = {
    action: 'spawn-mapper',
    focus_agents: focusAgents,
    parallel,
    scan_results,
    security_note: 'Security scan runs on .devcortex/codebase/ output directory. On first run scan_results will be null since mapper agents have not produced output yet.'
  };

  const humanLines = [
    prefix(`Mapper ready: ${focusAgents.length} focus area(s) — ${focusAreas.join(', ')}`),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-mapper', resolveModel('mapper', state))}) to spawn the mapper. Do NOT use other agent types.`
  ].join('\n');
  output(result, humanLines);
  return result;
}

module.exports = { run };
