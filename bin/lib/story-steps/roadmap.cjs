'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeState, atomicWriteSync } = require('../state.cjs');
const { output, prefix } = require('../core.cjs');
const { logEvent } = require('../logger.cjs');
const { loadTemplateWithOverlay, interpolate } = require('../templates.cjs');
const { resolveModel, agentToolRef } = require('../agents.cjs');
const { generateExpertise, getDetectedFramework } = require('../stack-expert.cjs');
const { recordInvocation, estimateTokens } = require('../cost.cjs');

/**
 * Generate roadmap for a story (agent-based or programmatic fallback).
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {string} storyDir - Path to story directory
 * @param {object} storyMeta - Story metadata
 * @param {object} state - Application state
 * @returns {object} Result with action and roadmap data
 */
function stepRoadmap(devcortexDir, storyDir, storyMeta, state) {
  // Read REQUIREMENTS.md
  const reqPath = path.join(storyDir, 'REQUIREMENTS.md');
  const reqContent = fs.readFileSync(reqPath, 'utf8');

  // Read research summary if available
  const summaryPath = path.join(storyDir, 'research', 'SUMMARY.md');
  let summaryContent = '';
  if (fs.existsSync(summaryPath)) {
    summaryContent = fs.readFileSync(summaryPath, 'utf8');
  }

  // No research -> use programmatic fallback
  const skipResearch = storyMeta.noResearch === true || !summaryContent;
  if (skipResearch) {
    return stepRoadmapProgrammatic(devcortexDir, storyDir, storyMeta, state, reqContent);
  }

  // Research exists -> spawn roadmap-architect agent
  const projectMd = fs.readFileSync(path.join(storyDir, 'PROJECT.md'), 'utf8');
  const outputPath = path.join(storyDir, 'ROADMAP.md');
  const framework = getDetectedFramework(devcortexDir);
  const template = loadTemplateWithOverlay('roadmap-architect', framework);
  const stackExpertise = generateExpertise(devcortexDir, 'general');

  const prompt = interpolate(template, {
    requirements_content: reqContent,
    summary_content: summaryContent,
    project_md: projectMd,
    stack_expertise: stackExpertise || '',
    output_path: outputPath,
    story_version: storyMeta.version || '',
    story_title: storyMeta.title || ''
  });

  const model = resolveModel('roadmap-architect', state);

  // Update status
  storyMeta.status = 'roadmap-generating';
  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'roadmap-generating';
  writeState(devcortexDir, state);

  // Cost tracking: recordInvocation for roadmap-architect spawn
  try {
    const inputTokens = estimateTokens(prompt);
    const outputTokens = Math.ceil(inputTokens * 0.5);
    recordInvocation(devcortexDir, {
      agent: 'roadmap-architect',
      phase: 0,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      model: model
    });
  } catch { /* cost tracking is non-fatal */ }

  logEvent(devcortexDir, 0, { type: 'story-roadmap-spawn', story: storyMeta.num });

  const humanLines = [
    prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
    prefix('Step: Spawning Roadmap Architect Agent'),
    '',
    prefix('The agent will analyze requirements and research findings'),
    prefix('to create a strategically-phased roadmap with real dependencies.'),
    '',
    prefix(`Output: ${outputPath}`),
    prefix(`Model: ${model}`),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-roadmap-architect', model)}) to spawn the roadmap architect. Do NOT use other agent types.`,
    '',
    'After agent completes, run: devcortex story --continue',
    '',
    prompt
  ].join('\n');

  const result = {
    action: 'spawn-roadmap-agent',
    prompt,
    model,
    outputPath,
    instruction: 'Spawn roadmap-architect agent, then run --continue'
  };

  output(result, humanLines);
  return result;
}

/**
 * Programmatic fallback for roadmap generation (no research).
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {string} storyDir - Path to story directory
 * @param {object} storyMeta - Story metadata
 * @param {object} state - Application state
 * @param {string} reqContent - REQUIREMENTS.md content
 * @returns {object} Result with action and phase data
 */
function stepRoadmapProgrammatic(devcortexDir, storyDir, storyMeta, state, reqContent) {
  // Parse categories from REQUIREMENTS.md headings
  const categoryRegex = /## (.+)\n([\s\S]*?)(?=\n## |$)/g;
  const phases = [];
  let catMatch;
  let phaseNum = 1;

  while ((catMatch = categoryRegex.exec(reqContent)) !== null) {
    const catName = catMatch[1].trim();
    if (catName === 'Requirements' || catName.toLowerCase() === 'requirements') continue;
    if (catName === 'Traceability' || catName.toLowerCase() === 'traceability') continue;

    const catBody = catMatch[2];
    const reqIds = [];
    const reqLineRegex = /- \*\*(\d+\.\d+)\*\*/g;
    let reqMatch;
    while ((reqMatch = reqLineRegex.exec(catBody)) !== null) {
      reqIds.push(reqMatch[1]);
    }

    const dependsOn = phaseNum > 1 ? [phaseNum - 1] : [];

    phases.push({
      number: phaseNum,
      name: catName,
      goal: `Implement ${catName.toLowerCase()} requirements`,
      dependsOn,
      requirements: reqIds,
      plans: '',
      status: 'Pending'
    });

    phaseNum++;
  }

  if (phases.length === 0) {
    phases.push({
      number: 1,
      name: storyMeta.title,
      goal: `Implement ${storyMeta.title}`,
      dependsOn: [],
      requirements: [],
      plans: '',
      status: 'Pending'
    });
  }

  const roadmapLines = [
    '# Roadmap',
    '',
    `Story: ${storyMeta.version} ${storyMeta.title}`,
    '',
    '## Phases',
    ''
  ];

  for (const phase of phases) {
    roadmapLines.push(`### Phase ${phase.number}: ${phase.name}`);
    roadmapLines.push('');
    roadmapLines.push(`- **Goal:** ${phase.goal}`);
    roadmapLines.push(`- **Depends on:** ${phase.dependsOn.length === 0 ? 'None' : phase.dependsOn.join(', ')}`);
    roadmapLines.push(`- **Requirements:** ${phase.requirements.length === 0 ? 'None' : phase.requirements.join(', ')}`);
    roadmapLines.push(`- **Status:** ${phase.status}`);
    roadmapLines.push('');
  }

  roadmapLines.push('## Progress');
  roadmapLines.push('');
  roadmapLines.push('| Phase | Status | Plans |');
  roadmapLines.push('|-------|--------|-------|');
  for (const phase of phases) {
    roadmapLines.push(`| ${phase.number} | ${phase.status} | 0/0 |`);
  }
  roadmapLines.push('');

  const roadmapMd = roadmapLines.join('\n');
  atomicWriteSync(path.join(storyDir, 'ROADMAP.md'), roadmapMd);

  storyMeta.status = 'roadmap';
  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'roadmap';
  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, { type: 'story-roadmap', story: storyMeta.num, phases: phases.length });

  const humanLines = [
    prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
    prefix('Step: Roadmap Generated (programmatic fallback)'),
    '',
    prefix(`ROADMAP.md written with ${phases.length} phases:`),
    ...phases.map(p => prefix(`  Phase ${p.number}: ${p.name} (depends on: ${p.dependsOn.length === 0 ? 'none' : p.dependsOn.join(', ')})`)),
    '',
    prefix('Review ROADMAP.md and confirm.'),
    prefix('Then run: devcortex story --continue')
  ].join('\n');

  const result = {
    action: 'roadmap-generated',
    phases,
    instruction: 'Review and confirm'
  };

  output(result, humanLines);
  return result;
}

module.exports = { stepRoadmap };
