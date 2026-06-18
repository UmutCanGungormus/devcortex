'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, atomicWriteSync } = require('../state.cjs');
const { detectProject } = require('../detect.cjs');
const { output, error } = require('../core.cjs');
const { readDetection } = require('../story-helpers.cjs');

/**
 * Build detailed detection breakdown lines for human display.
 * @param {object} detection
 * @returns {string[]}
 */
function buildDetectionDetails(detection) {
  if (!detection || detection.type === 'greenfield') return [];

  const lines = [];
  const stack = detection.stack || {};
  const primary = stack.primary || {};
  const frontend = stack.frontend || {};

  if (primary.language || primary.framework) {
    const parts = [primary.language, primary.framework, primary.runtime].filter(Boolean);
    lines.push(`[devcortex]   Stack: ${parts.join(' + ')}`);
  }
  if (frontend.framework) {
    lines.push(`[devcortex]   Frontend: ${frontend.framework}${frontend.bundler ? ' (' + frontend.bundler + ')' : ''}`);
  }
  if (detection.features && detection.features.length > 0) {
    lines.push(`[devcortex]   Features: ${detection.features.slice(0, 6).join(', ')}`);
  }
  if (detection.signals) {
    if (detection.signals.codeFiles) {
      lines.push(`[devcortex]   Source files: ${detection.signals.codeFiles}`);
    }
    if (detection.signals.commitCount) {
      lines.push(`[devcortex]   Git commits: ${detection.signals.commitCount}`);
    }
  }

  return lines;
}

/**
 * Run the new-project command.
 * Simplified 2-step flow:
 *   (no flags)         -> Step 1: Detect project + ask goal
 *   --answers <json>   -> Step 2: Finalize project setup
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir override for testing, rootDir for testing)
 * @returns {object} Structured result for Claude to act on
 */
function run(args = [], opts = {}) {
  const devcortexDir = (opts && opts.devcortexDir) || path.join(process.cwd(), '.devcortex');
  const rootDir = (opts && opts.rootDir) || process.cwd();

  // Parse flags
  const answersIdx = args.indexOf('--answers');

  if (answersIdx >= 0) {
    const answersJson = args[answersIdx + 1];
    if (!answersJson) {
      error('--answers requires a JSON argument. Usage: devcortex new-project --answers \'{"goal":"...","name":"..."}\'');
      return { action: 'error', error: 'missing-argument' };
    }
    return stepFinalize(devcortexDir, answersJson);
  }

  // Default: Step 1 - Detect + Ask Goal
  return stepQuestions(devcortexDir, rootDir);
}

/**
 * Step 1: Detect project type, output a single goal question.
 */
function stepQuestions(devcortexDir, rootDir) {
  // Check project not already initialized
  const state = readState(devcortexDir);
  if (state && state.project && state.project.initialized === true) {
    return {
      action: 'error',
      message: 'Project already initialized. Use /devcortex:story to start a new body of work.'
    };
  }

  // Detect project type
  const detection = detectProject(rootDir);

  // Persist detection for later steps
  fs.mkdirSync(devcortexDir, { recursive: true });
  atomicWriteSync(
    path.join(devcortexDir, 'detection.json'),
    JSON.stringify(detection, null, 2)
  );

  // For brownfield: suggest mapping
  const mapperInstructions = detection.type === 'brownfield'
    ? 'Run devcortex map to scan your codebase.'
    : null;

  // Ask single goal question
  const question = {
    question: detection.type === 'brownfield'
      ? `I detected ${detection.summary}. What do you want to do?`
      : 'What do you want to build?',
    options: [
      { value: 'story', label: 'Start a story (multi-phase feature or milestone)' },
      { value: 'task', label: 'Work on a specific task' },
      { value: 'quick', label: 'Quick fix or small change' },
      { value: 'init', label: 'Just initialize (detect & setup, decide later)' }
    ]
  };

  const detectionSummary = detection.type === 'brownfield'
    ? `Devcortex detected your existing ${detection.summary}.`
    : 'No existing code detected — starting fresh.';

  // Build detailed detection breakdown
  const detailLines = buildDetectionDetails(detection);

  const humanText = [
    `[devcortex] ${detectionSummary}`,
    ...detailLines,
    '',
    'IMPORTANT: Use the AskUserQuestion tool NOW to ask the user what they want to do.',
    'Do NOT print the options as text. Use AskUserQuestion with these exact parameters:',
    '',
    `  question: "${detectionSummary} What do you want to do?"`,
    '  options:',
    '    - "Story — Start a story (multi-phase feature or milestone)"',
    '    - "Task — Work on a specific task"',
    '    - "Quick — Quick fix or small change"',
    '    - "Init — Just initialize (detect & setup, decide later)"',
    '',
    'After the user selects, run:',
    '  npx devcortex new-project --answers \'{"goal":"story|task|quick|init","name":"ProjectName"}\''
  ];

  const result = {
    action: 'ask-goal',
    detection,
    question,
    mapperInstructions,
    tool: 'AskUserQuestion',
    askUserQuestion: {
      question: `${detectionSummary} What do you want to do?`,
      options: [
        'Story — Start a story (multi-phase feature or milestone)',
        'Task — Work on a specific task',
        'Quick — Quick fix or small change',
        'Init — Just initialize (detect & setup, decide later)'
      ]
    },
    instruction: 'Use the AskUserQuestion tool with the askUserQuestion parameters above. Do NOT show options as text.'
  };

  output(result, humanText.join('\n'));
  return result;
}

/**
 * Step 2: Finalize - write lean PROJECT.md, update state, suggest next step.
 */
function stepFinalize(devcortexDir, answersJson) {
  let answers;
  try {
    answers = JSON.parse(answersJson);
  } catch (e) {
    return { action: 'error', message: 'Invalid JSON for --answers: ' + e.message };
  }
  if (!answers || typeof answers !== 'object') {
    return { action: 'error', message: '--answers requires a JSON object, not null/primitive' };
  }

  const state = readState(devcortexDir);
  if (!state) {
    return { action: 'error', message: 'No devcortex.json found. Run devcortex init first.' };
  }

  const detection = readDetection(devcortexDir);

  // Write lean PROJECT.md
  const projectMd = [
    '# Project',
    '',
    '## Name',
    answers.name || (detection && detection.stack && detection.stack.primary && detection.stack.primary.framework) || 'My Project',
    '',
    '## Type',
    (detection && detection.type) || 'greenfield',
    '',
    '## Stack',
    (detection && detection.summary) || 'Not detected',
    '',
    '## Goal',
    answers.goal || 'TBD'
  ].join('\n');

  atomicWriteSync(path.join(devcortexDir, 'PROJECT.md'), projectMd);

  // Update state
  state.project.name = answers.name || 'project';
  state.project.initialized = true;
  state.project.projectType = (detection && detection.type) || 'greenfield';
  writeState(devcortexDir, state);

  // Suggest next step based on goal
  let nextAction = '/devcortex:story';
  if (answers.goal === 'task') nextAction = '/devcortex:new-task';
  if (answers.goal === 'quick') nextAction = '/devcortex:quick';
  if (answers.goal === 'init') nextAction = '/devcortex:progress';

  const humanText = [
    '[devcortex] Project ready!',
    '',
    `Project "${state.project.name}" initialized.`,
    detection ? `Project type: ${detection.type}` : '',
    '',
    `Next: ${nextAction}`
  ].filter(Boolean);

  const result = {
    action: 'project-ready',
    projectName: state.project.name,
    projectType: (detection && detection.type) || 'greenfield',
    nextAction,
    message: `Project ready! Next: ${nextAction}`
  };

  output(result, humanText.join('\n'));
  return result;
}

module.exports = { run };
