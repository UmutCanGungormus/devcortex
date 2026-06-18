'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { styleText } = require('node:util');

const isTTY = !!process.stdout.isTTY;

/**
 * Output data in appropriate format for the current terminal.
 * TTY: human-readable text. Pipe/non-TTY: JSON.
 * @param {*} data - Structured data to output
 * @param {string} [humanFormat] - Human-readable string for TTY output
 */
function output(data, humanFormat) {
  if (isTTY) {
    console.log(humanFormat || formatHuman(data));
  } else {
    console.log(JSON.stringify(data));
  }
}

/**
 * Default human formatting for data objects.
 * @param {*} data
 * @returns {string}
 */
function formatHuman(data) {
  if (data === null || data === undefined) return String(data);
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return data.join('\n');
  return Object.entries(data)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

/**
 * Prefix a message with the [devcortex] tag.
 * Uses cyan coloring on TTY.
 * @param {string} msg
 * @returns {string}
 */
function prefix(msg) {
  const tag = isTTY ? styleText('cyan', '[devcortex]') : '[devcortex]';
  return `${tag} ${msg}`;
}

/**
 * Write an error message to stderr with red [devcortex] prefix.
 * @param {string} msg
 */
function error(msg) {
  const tag = isTTY ? styleText('red', '[devcortex]') : '[devcortex]';
  console.error(`${tag} ${msg}`);
}

/**
 * Write a success message to stdout with green [devcortex] prefix.
 * @param {string} msg
 */
function success(msg) {
  const tag = isTTY ? styleText('green', '[devcortex]') : '[devcortex]';
  console.log(`${tag} ${msg}`);
}

/**
 * Generate a pipeline gate marker for command output.
 * This is a visual signal telling Claude the exact next command to run.
 * @param {string} nextCommand - The exact command to run next
 * @returns {string}
 */
function pipelineGate(nextCommand) {
  return [
    '',
    '--- PIPELINE GATE ---',
    `NEXT COMMAND (mandatory): ${nextCommand}`,
    'Do NOT skip this command. Do NOT improvise. Do NOT start coding.',
    'Copy and run the command above.',
    '--- END GATE ---'
  ].join('\n');
}

/**
 * Gate: require a passed code review before proceeding.
 * Checks REVIEW.md exists AND has status: passed in YAML frontmatter.
 * @param {string} dir - Directory containing REVIEW.md
 * @returns {{ passed: boolean, status: string|null, reason: string }}
 */
function requirePassedReview(dir) {
  const reviewPath = path.join(dir, 'REVIEW.md');
  if (!fs.existsSync(reviewPath)) {
    return { passed: false, status: null, reason: 'No REVIEW.md found. Run code review first.' };
  }
  try {
    const content = fs.readFileSync(reviewPath, 'utf8').replace(/\r\n/g, '\n');
    const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---/);
    // Search frontmatter first, then fall back to body (tighter regex for body to avoid false positives)
    const searchBlock = fmMatch ? fmMatch[1] : content;
    const statusRegex = fmMatch
      ? /^status:\s*(pass(?:ed)?|needs-work|critical)/im                // frontmatter: flexible match
      : /^status:\s*(pass(?:ed)?|needs-work|critical)\s*$/im;         // body: require line to be ONLY the status
    const statusMatch = searchBlock.match(statusRegex);
    if (!statusMatch) {
      return { passed: false, status: null, reason: 'REVIEW.md has no valid status field. Expected: status: passed | needs-work | critical' };
    }
    const status = statusMatch[1].toLowerCase() === 'pass' ? 'passed' : statusMatch[1].toLowerCase();
    if (status === 'passed') {
      return { passed: true, status: 'passed', reason: 'Review passed.' };
    }
    return { passed: false, status, reason: `Review status is "${status}". Fix issues and re-review.` };
  } catch {
    return { passed: false, status: null, reason: 'Could not read REVIEW.md.' };
  }
}

module.exports = { isTTY, output, prefix, error, success, pipelineGate, requirePassedReview };
