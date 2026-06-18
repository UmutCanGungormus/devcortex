'use strict';

/**
 * Detect which AI IDE platform is running.
 * Currently only Claude Code is supported.
 * @returns {string} Platform identifier
 */
function detectPlatform() {
  return 'claude-code';
}

module.exports = { detectPlatform };
