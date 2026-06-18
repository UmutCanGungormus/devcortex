'use strict';

// DEPRECATED: This module has zero production callers as of v3.1.3.
// Context window management is handled by hooks/statusline.sh and hooks/post-tool-use.sh.
// Kept for backward compatibility with test files. Consider removal in v4.0.

const fs = require('node:fs');
const path = require('node:path');
const { estimateTokens } = require('./tokens.cjs');
const { generateExpertise } = require('./stack-expert.cjs');

// Token budgets per agent type
const CONTEXT_BUDGETS = {
  executor: 80000,
  planner: 60000,
  verifier: 40000,
  debugger: 60000,
  researcher: 30000
};

// Priority tiers for context files
const PRIORITY_TIERS = {
  P0_PLAN: 0,
  P1_STATE: 1,
  P1_5_STACK_EXPERTISE: 1.5,
  P2_PHASE_CONTEXT: 2,
  P3_PRIOR_SUMMARIES: 3,
  P4_RESEARCH: 4,
  P5_ARCHITECTURE: 5,
  P6_ADRS: 6,
  P7_ROADMAP: 7
};

// findPhaseDir — canonical implementation lives in phase-utils.cjs
const { findPhaseDir, padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Safely read a file, returning empty string on any failure.
 * @param {string} filePath
 * @returns {string}
 */
function safeRead(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Condense a SUMMARY-NN.md to ~80 tokens.
 * Extracts: status line, key files, key decisions, provides, patterns.
 * @param {string} summaryContent
 * @returns {string}
 */
function condenseSummary(summaryContent) {
  if (!summaryContent || typeof summaryContent !== 'string') return '';

  const lines = summaryContent.split('\n');
  const parts = [];

  // Extract status from frontmatter or first heading
  const statusMatch = summaryContent.match(/status:\s*(.+)/i);
  if (statusMatch) parts.push(`Status: ${statusMatch[1].trim()}`);

  // Extract key files (lines with file paths)
  const fileLines = lines.filter(l => l.match(/^\s*-\s+.*\.(js|ts|cjs|mjs|json|md|sh|yaml|yml)\b/));
  if (fileLines.length > 0) {
    parts.push('Files: ' + fileLines.slice(0, 5).map(l => l.trim().replace(/^-\s*/, '')).join(', '));
  }

  // Extract decisions (lines under ## Decisions or ## Key Decisions)
  let inDecisions = false;
  const decisions = [];
  for (const line of lines) {
    if (line.match(/^##\s*(Key\s+)?Decisions/i)) { inDecisions = true; continue; }
    if (inDecisions && line.startsWith('## ')) { inDecisions = false; continue; }
    if (inDecisions && line.trim().startsWith('- ')) {
      decisions.push(line.trim());
    }
  }
  if (decisions.length > 0) {
    parts.push('Decisions: ' + decisions.slice(0, 3).join('; '));
  }

  // Extract provides/patterns
  const providesMatch = summaryContent.match(/provides:\s*(.+)/i);
  if (providesMatch) parts.push(`Provides: ${providesMatch[1].trim()}`);

  const patternsMatch = summaryContent.match(/patterns?:\s*(.+)/i);
  if (patternsMatch) parts.push(`Patterns: ${patternsMatch[1].trim()}`);

  const condensed = parts.join(' | ');
  // Truncate to roughly 80 tokens if needed (~320 chars)
  if (condensed.length > 320) {
    return condensed.slice(0, 317) + '...';
  }
  return condensed;
}

/**
 * Collect and condense SUMMARY-NN.md files for plans before planNum.
 * @param {string} phaseDir
 * @param {number} upToPlan - Exclusive upper bound (plans 1..upToPlan-1)
 * @returns {string} Condensed summaries block
 */
function collectPriorSummaries(phaseDir, upToPlan) {
  if (!phaseDir || upToPlan <= 1) return '';

  const summaries = [];
  for (let i = 1; i < upToPlan; i++) {
    const padded = padPhaseNumber(i);
    // Tolerant: accept both SUMMARY-01.md and SUMMARY-1.md
    const summaryPath = path.join(phaseDir, `SUMMARY-${padded}.md`);
    const altSummary = path.join(phaseDir, `SUMMARY-${i}.md`);
    const content = safeRead(summaryPath) || safeRead(altSummary);
    if (content) {
      const condensed = condenseSummary(content);
      if (condensed) {
        summaries.push(`Plan ${padded}: ${condensed}`);
      }
    }
  }
  return summaries.join('\n');
}

/**
 * Build a priority-ordered manifest of context files to include.
 * @param {string} devcortexDir
 * @param {string} phaseDir
 * @param {number} planNum
 * @returns {Array<{ tier: number, label: string, path: string, required: boolean }>}
 */
function buildContextManifest(devcortexDir, phaseDir, planNum) {
  const manifest = [];
  const padded = padPhaseNumber(planNum);

  // P0: Plan content (required) — tolerant: accept both PLAN-01.md and PLAN-1.md
  if (phaseDir) {
    const canonicalPlan = path.join(phaseDir, `PLAN-${padded}.md`);
    const altPlan = path.join(phaseDir, `PLAN-${planNum}.md`);
    manifest.push({
      tier: PRIORITY_TIERS.P0_PLAN,
      label: 'Plan',
      path: fs.existsSync(canonicalPlan) ? canonicalPlan : altPlan,
      required: true
    });
  }

  // P1: STATE.md excerpt (required)
  manifest.push({
    tier: PRIORITY_TIERS.P1_STATE,
    label: 'Project State',
    path: path.join(devcortexDir, 'STATE.md'),
    required: true
  });

  // P1.5: Stack Expertise (required, synthetic - handled separately)
  manifest.push({
    tier: PRIORITY_TIERS.P1_5_STACK_EXPERTISE,
    label: 'Stack Expertise',
    path: '__SYNTHETIC_STACK_EXPERTISE__',
    required: true
  });

  // P2: Phase CONTEXT.md decisions (required)
  if (phaseDir) {
    manifest.push({
      tier: PRIORITY_TIERS.P2_PHASE_CONTEXT,
      label: 'Phase Decisions',
      path: path.join(phaseDir, 'CONTEXT.md'),
      required: true
    });
  }

  // P3: Prior summaries (required, synthetic - handled separately)
  // Represented as a placeholder; actual content assembled by collectPriorSummaries
  manifest.push({
    tier: PRIORITY_TIERS.P3_PRIOR_SUMMARIES,
    label: 'Prior Plan Results',
    path: '__SYNTHETIC_PRIOR_SUMMARIES__',
    required: true
  });

  // P4: Phase RESEARCH.md
  if (phaseDir) {
    manifest.push({
      tier: PRIORITY_TIERS.P4_RESEARCH,
      label: 'Research',
      path: path.join(phaseDir, 'RESEARCH.md'),
      required: false
    });
  }

  // P5: codebase/ARCHITECTURE.md
  manifest.push({
    tier: PRIORITY_TIERS.P5_ARCHITECTURE,
    label: 'Architecture',
    path: path.join(devcortexDir, 'codebase', 'ARCHITECTURE.md'),
    required: false
  });

  // P6: Relevant ADRs
  const adrDir = path.join(devcortexDir, 'decisions');
  try {
    if (fs.existsSync(adrDir)) {
      const adrs = fs.readdirSync(adrDir)
        .filter(f => f.endsWith('.md'))
        .sort();
      for (const adr of adrs) {
        manifest.push({
          tier: PRIORITY_TIERS.P6_ADRS,
          label: `ADR: ${adr}`,
          path: path.join(adrDir, adr),
          required: false
        });
      }
    }
  } catch { /* ADR dir may not exist */ }

  // P7: ROADMAP.md excerpt
  manifest.push({
    tier: PRIORITY_TIERS.P7_ROADMAP,
    label: 'Roadmap',
    path: path.join(devcortexDir, 'ROADMAP.md'),
    required: false
  });

  return manifest;
}

/**
 * Calculate the available context token budget for an agent.
 * Subtracts a complexity overhead from the base budget.
 * @param {string} agentType - executor|planner|verifier|debugger|researcher
 * @param {string} planContent - Raw plan content for complexity estimation
 * @param {object} [devcortexConfig] - Optional devcortex config with budget overrides
 * @returns {number} Available token budget
 */
function calculateContextBudget(agentType, planContent, devcortexConfig) {
  const baseBudget = (devcortexConfig && devcortexConfig.context_budgets && devcortexConfig.context_budgets[agentType])
    || CONTEXT_BUDGETS[agentType]
    || CONTEXT_BUDGETS.executor;

  // Reserve tokens proportional to plan complexity
  // Larger plans need more room for the agent's own reasoning
  const planTokens = estimateTokens(planContent || '');
  const complexityOverhead = Math.min(Math.round(planTokens * 0.1), 5000);

  return baseBudget - complexityOverhead;
}

/**
 * Detect whether any manifest files have been modified after a reference timestamp.
 * @param {Array<{ path: string }>} manifest
 * @param {string} referenceTimestamp - ISO timestamp of assembly time
 * @returns {{ stale: boolean, staleFiles: string[] }}
 */
function detectStaleContext(manifest, referenceTimestamp) {
  const refTime = new Date(referenceTimestamp).getTime();
  const staleFiles = [];

  for (const entry of manifest) {
    if (entry.path === '__SYNTHETIC_PRIOR_SUMMARIES__' || entry.path === '__SYNTHETIC_STACK_EXPERTISE__') continue;
    try {
      const stat = fs.statSync(entry.path);
      if (stat.mtime.getTime() > refTime) {
        staleFiles.push(entry.path);
      }
    } catch { /* file may not exist */ }
  }

  return { stale: staleFiles.length > 0, staleFiles };
}

/**
 * Main context assembly function.
 * Reads files in priority order within token budget, returns assembled context block.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {string} phaseDir - Path to the current phase directory (or null)
 * @param {number} planNum - Current plan number
 * @param {object} [opts] - Options
 * @param {string} [opts.agentType='executor'] - Agent type for budget calculation
 * @param {object} [opts.devcortexConfig] - Devcortex config with optional budget overrides
 * @returns {{ context: string, manifest: Array, tokenEstimate: number, truncated: boolean }}
 */
function assembleTaskContext(devcortexDir, phaseDir, planNum, opts) {
  const options = opts || {};
  const agentType = options.agentType || 'executor';
  const devcortexConfig = options.devcortexConfig || null;

  const manifest = buildContextManifest(devcortexDir, phaseDir, planNum);

  // Read plan content first to calculate budget
  const planEntry = manifest.find(e => e.tier === PRIORITY_TIERS.P0_PLAN);
  const planContent = planEntry ? safeRead(planEntry.path) : '';
  const budget = calculateContextBudget(agentType, planContent, devcortexConfig);

  const sections = [];
  let totalTokens = 0;
  let truncated = false;
  const includedFiles = [];

  for (const entry of manifest) {
    let content;
    let sectionHeader;

    if (entry.path === '__SYNTHETIC_STACK_EXPERTISE__') {
      content = generateExpertise(devcortexDir, agentType);
      sectionHeader = '## Stack Expertise';
    } else if (entry.path === '__SYNTHETIC_PRIOR_SUMMARIES__') {
      content = collectPriorSummaries(phaseDir, planNum);
      sectionHeader = '## Prior Plan Results';
    } else {
      content = safeRead(entry.path);
      if (entry.tier === PRIORITY_TIERS.P0_PLAN) {
        sectionHeader = '## Current Plan';
      } else if (entry.tier === PRIORITY_TIERS.P1_STATE) {
        sectionHeader = '## Project State';
      } else if (entry.tier === PRIORITY_TIERS.P2_PHASE_CONTEXT) {
        sectionHeader = '## Phase Decisions';
      } else if (entry.tier === PRIORITY_TIERS.P4_RESEARCH) {
        sectionHeader = '## Research';
      } else if (entry.tier === PRIORITY_TIERS.P5_ARCHITECTURE) {
        sectionHeader = '## Architecture';
      } else if (entry.tier === PRIORITY_TIERS.P6_ADRS) {
        sectionHeader = `## ${entry.label}`;
      } else if (entry.tier === PRIORITY_TIERS.P7_ROADMAP) {
        sectionHeader = '## Roadmap';
      } else {
        sectionHeader = `## ${entry.label}`;
      }
    }

    if (!content) {
      if (entry.required) {
        sections.push(`${sectionHeader}\n[Not available]`);
      }
      continue;
    }

    const sectionText = `${sectionHeader}\n${content}`;
    const sectionTokens = estimateTokens(sectionText);

    if (totalTokens + sectionTokens > budget) {
      if (entry.required) {
        // Truncate required content to fit
        const remaining = budget - totalTokens;
        const charLimit = remaining * 4; // CHARS_PER_TOKEN = 4
        if (charLimit > 100) {
          const truncatedContent = content.slice(0, charLimit - 20) + '\n[...truncated]';
          sections.push(`${sectionHeader}\n${truncatedContent}`);
          totalTokens += estimateTokens(`${sectionHeader}\n${truncatedContent}`);
          truncated = true;
          includedFiles.push({ ...entry, truncated: true });
        }
      } else {
        truncated = true;
      }
      continue;
    }

    sections.push(sectionText);
    totalTokens += sectionTokens;
    includedFiles.push({ ...entry, truncated: false });
  }

  const assembledAt = new Date().toISOString();

  // Build the wrapped context block
  const metadata = [
    '## Context Metadata',
    `- Assembled: ${assembledAt}`,
    `- Token estimate: ${totalTokens}`,
    `- Truncated: ${truncated ? 'yes' : 'no'}`,
    `- Agent type: ${agentType}`,
    `- Budget: ${budget}`
  ].join('\n');

  sections.push(metadata);

  const context = [
    '---DEVCORTEX-CONTEXT-START---',
    sections.join('\n\n'),
    '---DEVCORTEX-CONTEXT-END---'
  ].join('\n');

  return {
    context,
    manifest: includedFiles,
    tokenEstimate: totalTokens,
    truncated
  };
}

module.exports = {
  assembleTaskContext,
  collectPriorSummaries,
  condenseSummary,
  buildContextManifest,
  calculateContextBudget,
  detectStaleContext,
  CONTEXT_BUDGETS,
  PRIORITY_TIERS
};
