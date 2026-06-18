// bin/lib/micro-research.cjs
'use strict';

const { getCatalogEntry } = require('./stack-catalog.cjs');

/**
 * Build a focused micro-research prompt for on-demand investigation.
 * Used by executors when they encounter unfamiliar APIs or need to
 * verify an approach mid-implementation.
 *
 * @param {object} opts
 * @param {string} opts.topic - The specific topic to investigate
 * @param {string} opts.context - Why this research is needed (current task context)
 * @param {string} [opts.framework] - Framework name for documentation lookup
 * @returns {string} Prompt text for micro-research agent
 */
function buildMicroResearchPrompt({ topic, context, framework }) {
  const entry = framework ? getCatalogEntry(framework) : null;
  const context7Id = entry?.context7Id;

  const context7Section = context7Id
    ? `\n## Documentation Lookup\nUse Context7 MCP to fetch official ${framework} docs:\n1. resolve-library-id: "${context7Id}"\n2. query-docs with topic: "${topic}"\n`
    : '';

  return [
    '# MICRO-RESEARCH: Focused Investigation',
    '',
    `## Topic: ${topic}`,
    `## Context: ${context}`,
    framework ? `## Framework: ${framework}` : '',
    '',
    '## Instructions',
    'This is a focused, time-boxed investigation. Do NOT write a full research report.',
    'Find the specific answer needed and return it concisely.',
    '',
    '1. Search the codebase for existing patterns related to this topic',
    '2. Check official documentation for the correct approach',
    '3. Identify any gotchas or version-specific behavior',
    '4. Return findings in 200-500 words',
    context7Section,
    '## Output Format',
    '```',
    '## MICRO-RESEARCH COMPLETE',
    `**Topic:** ${topic}`,
    '**Finding:** [1-2 sentence answer]',
    '**Evidence:** [source: docs/codebase/API]',
    '**Gotchas:** [any pitfalls found]',
    '```'
  ].filter(Boolean).join('\n');
}

module.exports = { buildMicroResearchPrompt };
