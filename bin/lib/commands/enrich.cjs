'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, atomicWriteSync } = require('../state.cjs');
const { output, error, prefix } = require('../core.cjs');
const { detectProject } = require('../detect.cjs');
const { getCatalogEntry } = require('../stack-catalog.cjs');
const { generateSpecialistAgents, cleanSpecialistAgents } = require('../agent-generator.cjs');
const { generateStackSkills, cleanStackSkills } = require('../skill-builder.cjs');

/**
 * Enrich command — generates specialist agents, stack profile,
 * and Context7 lookup instructions based on detected project technology.
 *
 * @param {string[]} args - CLI arguments
 * @param {object} opts - Options (devcortexDir)
 * @returns {object} Command result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const cwd = path.dirname(devcortexDir);
  const state = readState(devcortexDir);
  if (!state) {
    error('No devcortex project found. Run devcortex init first.');
    return { action: 'error', error: 'no-state' };
  }

  const isClean = args.includes('--clean');

  if (isClean) {
    const removed = cleanSpecialistAgents(cwd);
    const skillsRemoved = cleanStackSkills(cwd);
    const cachePath = path.join(devcortexDir, 'stack');
    if (fs.existsSync(cachePath)) {
      fs.rmSync(cachePath, { recursive: true, force: true });
    }
    return output(
      { action: 'enrich-cleaned', removed, skills_removed: skillsRemoved },
      prefix(`Cleaned ${removed} specialist agents, ${skillsRemoved} skills, and stack cache.`)
    );
  }

  // Detect project technologies
  const detection = detectProject(cwd);
  const framework = detection?.stack?.framework || detection?.stack?.primary?.framework;

  if (!framework) {
    return output(
      { action: 'enrich-skip', reason: 'no-framework' },
      prefix('No framework detected. Nothing to enrich.')
    );
  }

  const entry = getCatalogEntry(framework);

  // Generate specialist agents
  let agentResult;
  try {
    agentResult = generateSpecialistAgents(cwd, detection);
  } catch (e) {
    error(`Agent generation failed: ${e.message}`);
    return { action: 'error', error: 'agent-generation-failed', recovery: 'Check .claude/agents/ directory permissions' };
  }

  // Generate model-triggered stack Skills (auto-load framework guardrails)
  let skillResult = { generated: [] };
  try {
    skillResult = generateStackSkills(cwd, detection);
  } catch (e) {
    // Non-fatal: skills are an enhancement, not required for the pipeline.
    process.stderr.write(`[devcortex] Warning: skill generation failed: ${e.message}\n`);
  }

  // Create stack cache directory
  const stackDir = path.join(devcortexDir, 'stack');
  try {
    fs.mkdirSync(stackDir, { recursive: true });
  } catch (e) {
    error(`Could not create stack directory: ${e.message}`);
    return { action: 'error', error: 'stack-dir-failed', recovery: 'Check .devcortex/ directory permissions' };
  }

  // Write stack profile
  const profile = {
    framework,
    language: entry?.language || detection?.stack?.language || 'unknown',
    capabilities: entry?.capabilities || [],
    context7Id: entry?.context7Id || null,
    version: detection?.stack?.version || null,
    enrichedAt: new Date().toISOString(),
    agents: agentResult.generated,
    skills: skillResult.generated
  };

  atomicWriteSync(path.join(stackDir, 'profile.json'), JSON.stringify(profile, null, 2));

  // Build Context7 lookup instruction for the AI agent
  const context7Instruction = entry?.context7Id
    ? `To fetch official ${framework} docs, use Context7 MCP:\n1. resolve-library-id: "${entry.context7Id}"\n2. query-docs with the resolved ID and your specific topic`
    : `No Context7 mapping for ${framework}. Use WebSearch for official docs.`;

  const humanLines = [
    prefix(`Enriched project for ${framework}`),
    prefix(`Specialist agents: ${agentResult.generated.length > 0 ? agentResult.generated.join(', ') : 'none (no catalog entry)'}`),
    prefix(`Model-triggered skills: ${skillResult.generated.length > 0 ? skillResult.generated.join(', ') : (skillResult.skipped ? 'already present' : 'none')}`),
    prefix(`Capabilities: ${profile.capabilities.join(', ') || 'generic'}`),
    prefix(`Context7 ID: ${profile.context7Id || 'not mapped'}`),
    '',
    context7Instruction
  ];

  return output({
    action: 'enriched',
    framework,
    profile,
    agents: agentResult.generated,
    context7: { id: entry?.context7Id, instruction: context7Instruction }
  }, humanLines.join('\n'));
}

module.exports = { run };
