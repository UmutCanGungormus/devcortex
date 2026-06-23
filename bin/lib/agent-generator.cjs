'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getCatalogEntry } = require('./stack-catalog.cjs');
const { findFrameworkPattern } = require('./stack-expert.cjs');

/**
 * Generate specialist agent markdown files from the stack catalog.
 * Creates devcortex-stack-* agent definitions in .claude/agents/ based on
 * the detected framework's catalog entry.
 *
 * @param {string} cwd - Project working directory
 * @param {object} detection - Detection result from detectProject()
 * @returns {{ generated: string[], framework: string|null }}
 */
function generateSpecialistAgents(cwd, detection) {
  const framework = detection?.stack?.framework || detection?.stack?.primary?.framework;
  if (!framework) return { generated: [], framework: null };

  const entry = getCatalogEntry(framework);
  if (!entry || !entry.agents || entry.agents.length === 0) return { generated: [], framework };

  // Pull the deep framework knowledge so specialists carry real guardrails,
  // not just their one-line focus.
  const fw = findFrameworkPattern(framework) || {};

  const agentsDir = path.join(cwd, '.claude', 'agents');
  try {
    fs.mkdirSync(agentsDir, { recursive: true });
  } catch (e) {
    process.stderr.write(`[devcortex] Warning: Could not create agents directory: ${e.message}\n`);
    return { generated: [], framework };
  }

  const generated = [];
  for (const agentDef of entry.agents) {
    const agentName = `devcortex-stack-${agentDef.name}`;
    const filePath = path.join(agentsDir, `${agentName}.md`);

    // Skip if file already exists (don't overwrite user modifications)
    if (fs.existsSync(filePath)) {
      continue;
    }

    // Verify resolved path stays within agents directory (prevent symlink escape)
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(path.resolve(agentsDir) + path.sep)) {
      continue;
    }

    const content = [
      '---',
      `name: ${agentName}`,
      `description: ${framework} specialist — ${agentDef.focus}`,
      `tools: ${agentDef.tools}`,
      'color: cyan',
      '---',
      '',
      `You are a ${framework} specialist agent for the Devcortex workflow.`,
      '',
      '## Expertise',
      `${agentDef.focus}`,
      '',
      `## Framework: ${framework}`,
      `Language: ${entry.language}`,
      '',
      '## Rules',
      `- Follow ${framework} official best practices and conventions`,
      '- Use the project\'s existing patterns (read existing code first)',
      '- Write tests for all new code',
      '- Do NOT modify files outside your scope unless explicitly asked',
      '',
      ...(fw.antiPatterns ? ['## Anti-patterns — AVOID', fw.antiPatterns, ''] : []),
      ...(Array.isArray(fw.commonBugs) && fw.commonBugs.length
        ? ['## Common bugs to guard against', ...fw.commonBugs.map(b => `- ${b}`), ''] : []),
      ...(Array.isArray(fw.verificationRules) && fw.verificationRules.length
        ? ['## Before declaring done, verify', ...fw.verificationRules.map(r => `- ${r}`), ''] : []),
      '## Completion Marker',
      '```',
      '## SPECIALIST COMPLETE',
      `**Focus:** ${agentDef.focus}`,
      '**Files modified:** [list]',
      '```'
    ].join('\n');

    try {
      fs.writeFileSync(filePath, content);
      generated.push(agentName);
    } catch (e) {
      process.stderr.write(`[devcortex] Warning: Could not write ${agentName}: ${e.message}\n`);
    }
  }

  return { generated, framework };
}

/**
 * Remove all devcortex-stack-* agent files from .claude/agents/.
 * Only removes files matching the devcortex-stack- prefix to avoid
 * deleting user-created or other devcortex agents.
 *
 * @param {string} cwd - Project working directory
 * @returns {number} Number of agent files removed
 */
function cleanSpecialistAgents(cwd) {
  const agentsDir = path.join(cwd, '.claude', 'agents');
  if (!fs.existsSync(agentsDir)) return 0;

  let removed = 0;
  for (const file of fs.readdirSync(agentsDir)) {
    if (file.startsWith('devcortex-stack-') && file.endsWith('.md')) {
      try { fs.unlinkSync(path.join(agentsDir, file)); removed++; } catch { /* removal is best-effort */ }
    }
  }
  return removed;
}

module.exports = { generateSpecialistAgents, cleanSpecialistAgents };
