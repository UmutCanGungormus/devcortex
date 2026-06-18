'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Check whether rootDir is inside a git work tree.
 * @param {string} rootDir
 * @returns {boolean}
 */
function isGitRepo(rootDir) {
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: rootDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
    });
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Add a git worktree at worktreePath on a new branch (falling back to an
 * existing branch of the same name). Shared by phase and task worktrees.
 * @param {string} rootDir
 * @param {string} branch
 * @param {string} worktreePath
 * @returns {{ worktreePath: string, branch: string }}
 */
function addWorktree(rootDir, branch, worktreePath) {
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  try {
    execFileSync('git', ['worktree', 'add', '-b', branch, worktreePath], {
      cwd: rootDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (err) {
    // Branch may already exist — try adding a worktree to the existing branch.
    try {
      execFileSync('git', ['worktree', 'add', worktreePath, branch], {
        cwd: rootDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err2) {
      throw new Error(`Failed to create worktree: ${err2.message}`);
    }
  }
  return { worktreePath, branch };
}

/**
 * Create a git worktree for isolated phase execution.
 * @param {string} rootDir - Project root directory (must be a git repo)
 * @param {string} phaseName - Phase identifier for branch name
 * @returns {{ worktreePath: string, branch: string }}
 */
function createWorktree(rootDir, phaseName) {
  return addWorktree(
    rootDir,
    `devcortex/phase-${phaseName}`,
    path.join(rootDir, '.devcortex', 'worktrees', phaseName)
  );
}

/**
 * Create a git worktree for isolated TASK execution (parallel multi-task).
 * Each parallel task gets its own branch + working tree so concurrent
 * executors never collide on the same files.
 * @param {string} rootDir - Project root (must be a git repo)
 * @param {number|string} taskNum
 * @param {string} slug
 * @returns {{ worktreePath: string, branch: string, name: string }}
 */
function createTaskWorktree(rootDir, taskNum, slug) {
  const name = `task-${padPhaseNumber(taskNum)}-${slug}`;
  const res = addWorktree(
    rootDir,
    `devcortex/${name}`,
    path.join(rootDir, '.devcortex', 'worktrees', name)
  );
  return { ...res, name };
}

/**
 * Clean up a git worktree after phase completion.
 * @param {string} rootDir - Project root directory
 * @param {string} worktreePath - Path to worktree to remove
 */
function cleanupWorktree(rootDir, worktreePath) {
  // Guard against path traversal: worktree path must be within .devcortex/worktrees/
  const expectedBase = path.resolve(rootDir, '.devcortex', 'worktrees');
  const resolved = path.resolve(worktreePath);
  if (!resolved.startsWith(expectedBase + path.sep) && resolved !== expectedBase) {
    throw new Error(`Refusing to clean up worktree outside .devcortex/worktrees/: ${worktreePath}`);
  }

  try {
    execFileSync('git', ['worktree', 'remove', worktreePath, '--force'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch {
    // Force remove if normal remove fails
    try {
      fs.rmSync(worktreePath, { recursive: true, force: true });
      execFileSync('git', ['worktree', 'prune'], {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch { /* best effort */ }
  }
}

/**
 * Merge a worktree branch back to the current branch.
 * @param {string} rootDir - Project root directory
 * @param {string} branch - Branch to merge from
 * @returns {boolean} True if merge succeeded
 */
function mergeWorktree(rootDir, branch) {
  try {
    execFileSync('git', ['merge', branch, '--no-edit'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * List active worktrees.
 * @param {string} rootDir - Project root directory
 * @returns {Array<{ path: string, branch: string }>}
 */
function listWorktrees(rootDir) {
  try {
    const output = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const worktrees = [];
    let current = {};
    for (const line of output.split('\n')) {
      if (line.startsWith('worktree ')) {
        if (current.path) worktrees.push(current);
        current = { path: line.slice(9) };
      } else if (line.startsWith('branch ')) {
        current.branch = line.slice(7);
      }
    }
    if (current.path) worktrees.push(current);

    // Filter to devcortex-managed worktrees only (phase + task branches)
    return worktrees.filter(w => w.branch && /devcortex\/(phase-|task-)/.test(w.branch));
  } catch {
    return [];
  }
}

module.exports = {
  isGitRepo, addWorktree, createWorktree, createTaskWorktree,
  cleanupWorktree, mergeWorktree, listWorktrees
};
