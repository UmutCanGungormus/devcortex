'use strict';

const fs = require('node:fs');

const CHARS_PER_TOKEN = 4;

/**
 * Estimate token count from text content.
 * Uses chars/4 heuristic (~15-20% accuracy for English + code).
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Estimate token count from a file on disk.
 * @param {string} filePath - Absolute path to file
 * @returns {number} Estimated tokens, 0 if file missing
 */
function estimateFileTokens(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return estimateTokens(content);
  } catch {
    return 0;
  }
}

module.exports = { estimateTokens, estimateFileTokens, CHARS_PER_TOKEN };
