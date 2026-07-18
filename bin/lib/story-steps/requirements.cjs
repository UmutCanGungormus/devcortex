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
const {
  readDetection, buildCodebaseContext,
  generateRequirementsMd, extractFeatures
} = require('../story-helpers.cjs');

/**
 * Generate requirements for a story (programmatic fallback or agent-based).
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {string} storyDir - Path to story directory
 * @param {object} storyMeta - Story metadata
 * @param {object} state - Application state
 * @returns {object} Result with action and requirements data
 */
function stepRequirements(devcortexDir, storyDir, storyMeta, state) {
  // Read PROJECT.md
  const projectMd = fs.readFileSync(path.join(storyDir, 'PROJECT.md'), 'utf8');

  // Read research summary if available
  const summaryPath = path.join(storyDir, 'research', 'SUMMARY.md');
  let summaryContent = '';
  if (fs.existsSync(summaryPath)) {
    summaryContent = fs.readFileSync(summaryPath, 'utf8');
  }

  // No research -> use programmatic fallback
  const skipResearch = storyMeta.noResearch === true || !summaryContent;
  if (skipResearch) {
    const features = extractFeatures(projectMd);
    const { requirementsMd, categories } = generateRequirementsMd(features, summaryContent);
    atomicWriteSync(path.join(storyDir, 'REQUIREMENTS.md'), requirementsMd);

    storyMeta.status = 'requirements';
    atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

    const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
    if (activeIdx >= 0) state.stories.active[activeIdx].status = 'requirements';
    writeState(devcortexDir, state);

    logEvent(devcortexDir, 0, { type: 'story-requirements', story: storyMeta.num, categories: categories.length });

    const humanLines = [
      prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
      prefix('Step: Requirements Generated (programmatic fallback)'),
      '',
      prefix(`REQUIREMENTS.md written with ${categories.length} categories:`),
      ...categories.map(c => prefix(`  - ${c.name} (${c.items.length} requirements)`)),
      '',
      prefix('Review REQUIREMENTS.md and confirm.'),
      prefix('Then run: devcortex story --continue')
    ].join('\n');

    const result = {
      action: 'requirements-generated',
      content: requirementsMd,
      categories,
      instruction: 'Review and confirm'
    };

    output(result, humanLines);
    return result;
  }

  // Research exists -> spawn requirements-generator agent
  const outputPath = path.join(storyDir, 'REQUIREMENTS.md');
  const framework = getDetectedFramework(devcortexDir);
  const template = loadTemplateWithOverlay('requirements-generator', framework);
  const stackExpertise = generateExpertise(devcortexDir, 'general');
  const detection = readDetection(devcortexDir);
  const codebaseContext = detection ? buildCodebaseContext(detection) : '';

  // Build feedback section if retrying
  let feedbackSection = '';
  if (storyMeta.requirementsFeedback && storyMeta.requirementsFeedback.length > 0) {
    feedbackSection = '\n\n## PREVIOUS ATTEMPT FEEDBACK\n\n' +
      'Your previous output was rejected for these quality issues:\n' +
      storyMeta.requirementsFeedback.map(i => `- ${i}`).join('\n') +
      '\n\nFix ALL these issues in your next attempt.';
  }

  const prompt = interpolate(template, {
    project_md: projectMd,
    summary_content: summaryContent,
    stack_expertise: stackExpertise || '',
    codebase_context: codebaseContext || '_No codebase context available._',
    output_path: outputPath
  }) + feedbackSection;

  const model = resolveModel('requirements-generator', state);

  // Update status
  storyMeta.status = 'requirements-generating';
  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'requirements-generating';
  writeState(devcortexDir, state);

  // Cost tracking: recordInvocation for requirements-generator spawn
  try {
    const inputTokens = estimateTokens(prompt);
    const outputTokens = Math.ceil(inputTokens * 0.5);
    recordInvocation(devcortexDir, {
      agent: 'requirements-generator',
      phase: 0,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      model: model
    });
  } catch { /* cost tracking is non-fatal */ }

  logEvent(devcortexDir, 0, { type: 'story-requirements-spawn', story: storyMeta.num, retry: storyMeta.requirementsRetries || 0 });

  const humanLines = [
    prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
    prefix('Step: Spawning Requirements Generator Agent'),
    storyMeta.requirementsRetries ? prefix(`Retry: ${storyMeta.requirementsRetries}/2`) : '',
    '',
    prefix('The agent will read your research summary and project context'),
    prefix('to generate detailed, specific requirements with acceptance criteria.'),
    '',
    prefix(`Output: ${outputPath}`),
    prefix(`Model: ${model}`),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-requirements-generator', model)}) to spawn the requirements generator. Do NOT use other agent types.`,
    '',
    'After agent completes, run: devcortex story --continue',
    '',
    prompt
  ].filter(Boolean).join('\n');

  const result = {
    action: 'spawn-requirements-agent',
    prompt,
    model,
    outputPath,
    retry: storyMeta.requirementsRetries || 0,
    instruction: 'Spawn requirements-generator agent, then run --continue'
  };

  output(result, humanLines);
  return result;
}

module.exports = { stepRequirements };
