'use strict';

const { execFileSync } = require('node:child_process');

/**
 * Check if a directory is inside a git working tree.
 * @param {string} dir - Directory to check
 * @returns {boolean}
 */
function isGitRepo(dir) {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dir,
      stdio: 'pipe'
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Initialize a git repository in the given directory.
 * Idempotent: safe to call if .git/ already exists.
 * @param {string} dir - Directory to initialize
 * @returns {boolean} true on success
 */
function gitInit(dir) {
  try {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Stage specific files and create a commit.
 * Uses execFileSync to prevent shell injection via file paths or messages.
 * @param {string} message - Commit message (e.g. 'chore: initialize devcortex')
 * @param {string[]} files - Array of file paths to stage (relative to dir)
 * @param {string} dir - Working directory
 * @returns {boolean} true on success, false on failure (empty commit, no changes)
 */
function gitCommit(message, files, dir) {
  try {
    if (!files || files.length === 0) {
      return false;
    }

    // Stage specific files - safe from shell injection
    execFileSync('git', ['add', ...files], { cwd: dir, stdio: 'pipe' });

    // Commit - safe from shell injection
    execFileSync('git', ['commit', '-m', message], {
      cwd: dir,
      stdio: 'pipe'
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * Get git status as structured data.
 * @param {string} dir - Working directory
 * @returns {Array<{status: string, file: string}>} Array of status entries
 */
function gitStatus(dir) {
  try {
    const output = execFileSync('git', ['status', '--porcelain'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });

    if (!output.trim()) {
      return [];
    }

    return output.trim().split('\n').map(line => ({
      status: line.slice(0, 2).trim(),
      file: line.slice(3)
    }));
  } catch {
    return [];
  }
}

/**
 * Create an annotated git tag.
 * Uses execFileSync to prevent shell injection via tag names or messages.
 * @param {string} tag - Tag name (e.g., 'v1.0')
 * @param {string} message - Tag annotation message
 * @param {string} dir - Working directory
 * @returns {boolean} true on success
 */
function gitTag(tag, message, dir) {
  try {
    execFileSync('git', ['tag', '-a', tag, '-m', message], {
      cwd: dir,
      stdio: 'pipe'
    });
    return true;
  } catch {
    return false;
  }
}

module.exports = { isGitRepo, gitInit, gitCommit, gitStatus, gitTag };
