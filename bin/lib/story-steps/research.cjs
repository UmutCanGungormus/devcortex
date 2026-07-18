'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeState, atomicWriteSync } = require('../state.cjs');
const { output, prefix } = require('../core.cjs');
const { logEvent } = require('../logger.cjs');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { generateExpertise } = require('../stack-expert.cjs');
const { recordInvocation, estimateTokens } = require('../cost.cjs');
const {
  RESEARCH_AREAS, readDetection, buildCodebaseContext
} = require('../story-helpers.cjs');
const { loadTemplate } = require('../templates.cjs');
const { scoreSynthesis } = require('../research-scorer.cjs');

/**
 * Get research areas with optional framework-specific additions.
 * @param {Array} baseAreas - Default RESEARCH_AREAS
 * @param {object|null} detection - Detection result
 * @returns {Array} Research areas (may include framework-specific one)
 */
function getResearchAreas(baseAreas, detection) {
  const areas = [...baseAreas];
  const framework = detection?.stack?.primary?.framework || detection?.stack?.framework;
  if (!framework) return areas;

  const fwLower = framework.toLowerCase().replace(/[^a-z]/g, '-');

  // Add framework-specific research area
  areas.push({
    name: `${framework} Patterns`,
    area: `${framework} best practices`,
    description: `${framework}-specific patterns, conventions, ecosystem tools, and common pitfalls`,
    file: `${fwLower}-patterns.md`
  });

  // Enrich architecture area with framework context
  const archIdx = areas.findIndex(a => a.area && a.area.toLowerCase().includes('architecture'));
  if (archIdx >= 0) {
    areas[archIdx] = {
      ...areas[archIdx],
      description: `${framework} architecture patterns and ${areas[archIdx].description}`
    };
  }

  return areas;
}

/**
 * Spawn research agents for a story.
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {string} storyDir - Path to story directory
 * @param {object} storyMeta - Story metadata
 * @param {object} state - Application state
 * @returns {object} Result with action and agent definitions
 */
function stepResearch(devcortexDir, storyDir, storyMeta, state) {
  // Read PROJECT.md for context
  const projectMd = fs.readFileSync(path.join(storyDir, 'PROJECT.md'), 'utf8');

  // Create research directory
  const researchDir = path.join(storyDir, 'research');
  fs.mkdirSync(researchDir, { recursive: true });

  // Build researcher agent prompts with framework-aware areas
  const detection = readDetection(devcortexDir);
  const researchAreas = getResearchAreas(RESEARCH_AREAS, detection);
  const stackContext = generateExpertise(devcortexDir, 'general');

  // Load researcher template for methodology guidance
  let researcherTemplateGuidance = '';
  try {
    researcherTemplateGuidance = loadTemplate('researcher');
  } catch { /* template loading is non-fatal — inline prompt is sufficient */ }

  const agents = researchAreas.map(area => {
    const agentDef = getAgent('researcher');
    const model = resolveModel('researcher', state);
    const inlinePrompt = [
      `# Research Focus: ${area.area}`,
      '',
      stackContext ? `## Stack Context\n${stackContext}\n` : '',
      `You are a ${area.description} researcher.`,
      '',
      '## Project Context',
      projectMd,
      '',
      `## Your Focus Area: ${area.area}`,
      '',
      `Research and document findings about ${area.description} for this project.`,
      'Be specific, actionable, and concise.',
      '',
      `Write your findings to: ${area.file}`
    ].join('\n');

    const prompt = researcherTemplateGuidance
      ? inlinePrompt + '\n\n## Research Methodology\n\n' + researcherTemplateGuidance
      : inlinePrompt;

    return {
      name: area.name,
      file: path.join(researchDir, area.file),
      area: area.area,
      description: area.description,
      model,
      prompt
    };
  });

  // Cost tracking: recordInvocation for each researcher spawn
  try {
    for (const agent of agents) {
      const inputTokens = estimateTokens(agent.prompt);
      const outputTokens = Math.ceil(inputTokens * 0.5);
      recordInvocation(devcortexDir, {
        agent: 'researcher',
        phase: 0,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        model: agent.model
      });
    }
  } catch { /* cost tracking is non-fatal */ }

  // Check brownfield and build mapper agents if codebase not yet mapped
  const isBrownfield = detection && detection.type === 'brownfield';
  const codebaseDir = path.join(devcortexDir, 'codebase');
  const codebaseMapped = fs.existsSync(codebaseDir) &&
    fs.readdirSync(codebaseDir).filter(f => f.endsWith('.md')).length > 0;

  let mapperAgents = [];
  if (isBrownfield && !codebaseMapped) {
    const mapperDef = getAgent('mapper');
    const mapperModel = resolveModel('mapper', state);
    const codebaseContext = buildCodebaseContext(detection);

    mapperAgents = (mapperDef.focus || ['tech', 'arch', 'quality', 'concerns']).map(focus => ({
      name: `mapper-${focus}`,
      file: path.join(codebaseDir, `${focus}.md`),
      focus,
      model: mapperModel,
      prompt: [
        `# Codebase Mapping: ${focus}`,
        '',
        codebaseContext,
        '',
        `Map the codebase focusing on: ${focus}`,
        `Write output to: codebase/${focus}.md`
      ].join('\n')
    }));

    fs.mkdirSync(codebaseDir, { recursive: true });
  }

  // Cost tracking: recordInvocation for each mapper spawn
  try {
    for (const ma of mapperAgents) {
      const inputTokens = estimateTokens(ma.prompt);
      const outputTokens = Math.ceil(inputTokens * 0.5);
      recordInvocation(devcortexDir, {
        agent: 'mapper',
        phase: 0,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        model: ma.model
      });
    }
  } catch { /* cost tracking is non-fatal */ }

  // Update story status
  storyMeta.status = 'researching';
  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'researching';
  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, { type: 'story-research', story: storyMeta.num, agents: agents.length, mappers: mapperAgents.length });

  const humanLines = [
    prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
    prefix('Step: Research'),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-researcher', model)}) to spawn the researcher. Do NOT use other agent types.`,
    '',
    prefix(`Spawning ${agents.length} research agents:`),
    ...agents.map(a => prefix(`  - ${a.name}: ${a.area}`)),
    ...(mapperAgents.length > 0 ? [
      '',
      prefix(`Spawning ${mapperAgents.length} mapper agents:`),
      ...mapperAgents.map(a => prefix(`  - ${a.name}: ${a.focus}`))
    ] : []),
    '',
    prefix('After research completes, run: devcortex story --continue')
  ].join('\n');

  const result = {
    action: 'spawn-researchers',
    agents,
    mapperAgents
  };

  output(result, humanLines);
  return result;
}

/**
 * Synthesize research files into a unified SUMMARY.md.
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {string} storyDir - Path to story directory
 * @param {object} storyMeta - Story metadata
 * @param {object} state - Application state
 * @returns {object} Result with action and synthesis prompt
 */
function stepSynthesize(devcortexDir, storyDir, storyMeta, state) {
  const researchDir = path.join(storyDir, 'research');

  // List research files
  const researchFiles = fs.readdirSync(researchDir)
    .filter(f => f.endsWith('.md') && f !== 'SUMMARY.md')
    .map(f => ({
      name: f,
      path: path.join(researchDir, f),
      area: f.replace('.md', '').replace(/-/g, ' ')
    }));

  // Build synthesis prompt
  const synthAgent = getAgent('synthesizer');
  const model = resolveModel('synthesizer', state);

  // Load synthesis template for methodology guidance
  let synthesisTemplateGuidance = '';
  try {
    synthesisTemplateGuidance = loadTemplate('synthesis');
  } catch { /* template loading is non-fatal — inline prompt is sufficient */ }

  const inlineSynthPrompt = [
    '# Research Synthesis',
    '',
    'Synthesize findings from all research agents into a unified SUMMARY.md.',
    '',
    '## Research Files',
    ...researchFiles.map(f => `- ${f.name} (${f.area})`),
    '',
    '## Instructions',
    '1. Read all research files in the research/ directory',
    '2. Identify common themes, conflicts, and priorities',
    '3. Create a unified SUMMARY.md with:',
    '   - Key recommendations (prioritized)',
    '   - Technology decisions',
    '   - Architecture patterns to follow',
    '   - Risks and mitigations',
    '   - Testing strategy summary',
    '',
    `Write to: ${path.join(researchDir, 'SUMMARY.md')}`
  ].join('\n');

  const prompt = synthesisTemplateGuidance
    ? inlineSynthPrompt + '\n\n## Synthesis Methodology\n\n' + synthesisTemplateGuidance
    : inlineSynthPrompt;

  // Update status
  storyMeta.status = 'synthesizing';
  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'synthesizing';
  writeState(devcortexDir, state);

  // Cost tracking: recordInvocation for synthesizer spawn
  try {
    const inputTokens = estimateTokens(prompt);
    const outputTokens = Math.ceil(inputTokens * 0.6);
    recordInvocation(devcortexDir, {
      agent: 'synthesizer',
      phase: 0,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      model: model
    });
  } catch { /* cost tracking is non-fatal */ }

  logEvent(devcortexDir, 0, { type: 'story-synthesize', story: storyMeta.num, files: researchFiles.length });

  const humanLines = [
    prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
    prefix('Step: Synthesize Research'),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-synthesizer', model)}) to spawn the synthesizer. Do NOT use other agent types.`,
    '',
    prefix(`Found ${researchFiles.length} research files to synthesize:`),
    ...researchFiles.map(f => prefix(`  - ${f.name}`)),
    '',
    prefix('After synthesis completes, run: devcortex story --continue')
  ].join('\n');

  const result = {
    action: 'spawn-synthesis',
    prompt,
    model,
    researchFiles,
    scoringEnabled: true,
    scorerModule: 'research-scorer.cjs'
  };

  // Score will be checked by research gate before planning proceeds
  const scoringNote = prefix('Research gate will score synthesis output before planning is allowed.');

  output(result, humanLines + '\n' + scoringNote);
  return result;
}

module.exports = { stepResearch, stepSynthesize, getResearchAreas };
