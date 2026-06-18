'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Extract detailed task information from plan content.
 * Parses <task> blocks including name, files, type, tdd, verify commands.
 * @param {string} planContent
 * @returns {Array<{name: string, files: string[], type: string, tdd: boolean, verify: string, content: string}>}
 */
function extractTasksDetailed(planContent) {
  const tasks = [];
  const taskBlockRegex = /<task[\s>][\s\S]*?<\/task>/g;
  let match;
  while ((match = taskBlockRegex.exec(planContent)) !== null) {
    const block = match[0];
    const name = (block.match(/<name>(.*?)<\/name>/) || [])[1] || `Task ${tasks.length + 1}`;
    const filesStr = (block.match(/<files>([\s\S]*?)<\/files>/) || [])[1] || '';
    const files = filesStr.split(/[,\n]/).map(f => f.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
    const type = (block.match(/type="([^"]*)"/) || [])[1] || 'auto';
    const tdd = (block.match(/tdd="([^"]*)"/) || [])[1] !== 'false';
    const verify = (block.match(/<automated>([\s\S]*?)<\/automated>/) || [])[1] || '';

    tasks.push({ name: name.trim(), files, type, tdd, verify: verify.trim(), content: block });
  }
  return tasks;
}

/**
 * Get the task-state file path for a plan.
 * @param {string} phaseDir
 * @param {number} planNum
 * @returns {string}
 */
function taskStatePath(phaseDir, planNum) {
  return path.join(phaseDir, `task-state-${padPhaseNumber(planNum)}.json`);
}

/**
 * Read task state for a plan.
 * @param {string} phaseDir
 * @param {number} planNum
 * @returns {object|null}
 */
function readTaskState(phaseDir, planNum) {
  const filePath = taskStatePath(phaseDir, planNum);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch { return null; }
}

/**
 * Write task state for a plan.
 * @param {string} phaseDir
 * @param {number} planNum
 * @param {object} state
 */
function writeTaskState(phaseDir, planNum, state) {
  state.updated_at = new Date().toISOString();
  const filePath = taskStatePath(phaseDir, planNum);
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2));
}

/**
 * Initialize task state from plan content.
 * @param {string} planContent
 * @param {number} planNum
 * @param {number|string} phase
 * @returns {object}
 */
function initTaskState(planContent, planNum, phase) {
  const tasks = extractTasksDetailed(planContent);
  return {
    phase: String(phase),
    plan: planNum,
    total: tasks.length,
    tasks: tasks.map((t, i) => ({
      num: i + 1,
      name: t.name,
      status: 'pending',
      files: t.files,
      type: t.type,
      tdd: t.tdd,
      verify: t.verify,
      commit: null,
      error: null,
      attempts: 0,
      verified_at: null
    })),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

/**
 * Mark a task as verified with its commit hash.
 * @param {object} state
 * @param {number} taskNum
 * @param {string} commitHash
 * @returns {boolean} true if task was found and updated
 */
function markTaskVerified(state, taskNum, commitHash) {
  const task = state.tasks.find(t => t.num === taskNum);
  if (!task) return false;
  task.status = 'verified';
  task.commit = commitHash || null;
  task.error = null;
  task.verified_at = new Date().toISOString();
  return true;
}

/**
 * Mark a task as failed with error context.
 * @param {object} state
 * @param {number} taskNum
 * @param {string} error
 * @returns {boolean}
 */
function markTaskFailed(state, taskNum, error) {
  const task = state.tasks.find(t => t.num === taskNum);
  if (!task) return false;
  task.status = 'failed';
  task.error = error || 'Unknown error';
  task.attempts += 1;
  return true;
}

/**
 * Get the next pending task.
 * @param {object} state
 * @returns {object|null} Task object or null if all done
 */
function getNextPendingTask(state) {
  return state.tasks.find(t => t.status === 'pending' || t.status === 'failed') || null;
}

/**
 * Check if all tasks are verified.
 * @param {object} state
 * @returns {boolean}
 */
function allTasksVerified(state) {
  return state.tasks.every(t => t.status === 'verified');
}

/**
 * Generate SUMMARY.md content from completed task state.
 * @param {object} state - Task state object
 * @param {string} planContent - Original plan content for frontmatter
 * @returns {string} SUMMARY markdown content
 */
function generateSummaryContent(state, planContent) {
  const now = new Date().toISOString();

  // Extract subsystem from plan frontmatter (prefer plan value over state)
  const phaseMatch = planContent.match(/^phase:\s*(.+)$/m);
  const phaseValue = phaseMatch ? phaseMatch[1].trim() : state.phase;
  const subsystem = phaseValue;

  // Build key files from verified tasks
  const createdFiles = [];
  const modifiedFiles = [];
  for (const task of state.tasks) {
    if (task.status === 'verified' && task.files) {
      createdFiles.push(...task.files);
    }
  }

  const lines = [
    '---',
    `phase: ${phaseValue}`,
    `plan: ${state.plan}`,
    `subsystem: ${subsystem}`,
    'tags: []',
    'requires: []',
    'provides: []',
    'affects: []',
    'key-files:',
    '  created:',
    ...createdFiles.map(f => `    - ${f}`),
    '  modified:',
    ...modifiedFiles.map(f => `    - ${f}`),
    'key-decisions: []',
    'patterns-established: []',
    'requirements-completed: []',
    'test-coverage:',
    '  new-tests: 0',
    `completed: "${now}"`,
    '---',
    '',
    '## Objective',
    '',
    `Plan ${state.plan} execution via per-task engine.`,
    '',
    '## What Was Built',
    '',
    ...state.tasks.filter(t => t.status === 'verified').map(t => `- ${t.name}`),
    '',
    '## Tasks Completed',
    '',
    '| Task | Name | Commit | Files |',
    '|------|------|--------|-------|',
    ...state.tasks.map(t => {
      const status = t.status === 'verified' ? t.commit || 'verified' : t.status;
      const files = (t.files || []).join(', ');
      return `| ${t.num} | ${t.name} | ${status} | ${files} |`;
    }),
    '',
    '## Self-Check',
    '',
    ...state.tasks.map(t => {
      if (t.status === 'verified') {
        return `- [x] Task ${t.num}: ${t.name} → commit: ${t.commit || 'verified'}, files: ${(t.files || []).join(', ')}`;
      }
      return `- [ ] Task ${t.num}: ${t.name} → NOT COMPLETED (${t.error || t.status})`;
    }),
    '',
    allTasksVerified(state) ? 'Self-Check: PASSED' : 'Self-Check: FAILED',
    '',
    '## EXECUTION COMPLETE'
  ];

  return lines.join('\n');
}

module.exports = {
  extractTasksDetailed,
  readTaskState,
  writeTaskState,
  initTaskState,
  markTaskVerified,
  markTaskFailed,
  getNextPendingTask,
  allTasksVerified,
  generateSummaryContent,
  taskStatePath
};
