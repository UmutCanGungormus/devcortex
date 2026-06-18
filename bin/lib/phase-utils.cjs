'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Pad a phase number to 2 digits with leading zero.
 * Replaces 22+ scattered padStart(2, '0') calls.
 * @param {number|string} phaseNumber
 * @returns {string} e.g. "01", "02", "12"
 */
function padPhaseNumber(phaseNumber) {
  return String(phaseNumber).padStart(2, '0');
}

/**
 * Find a phase directory under .devcortex/phases/ matching a phase number.
 * Canonical implementation — replaces 3 duplicate copies in state.cjs, context.cjs, stuck.cjs.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} phaseNumber
 * @returns {string|null} Full path to phase directory, or null if not found
 */
function findPhaseDir(devcortexDir, phaseNumber) {
  const phasesDir = path.join(devcortexDir, 'phases');
  if (!fs.existsSync(phasesDir)) return null;
  const padded = padPhaseNumber(phaseNumber);
  const match = fs.readdirSync(phasesDir).find(d => d.startsWith(`${padded}-`));
  return match ? path.join(phasesDir, match) : null;
}

/**
 * Parse a phase directory name into its components.
 * @param {string} dirName - e.g. "02-authentication" or "2.1-hotfix"
 * @returns {{ number: number|string, name: string }|null}
 */
function parsePhaseDirName(dirName) {
  const match = dirName.match(/^(\d+(?:\.\d+)?)-(.+)$/);
  if (!match) return null;
  const num = match[1].includes('.') ? match[1] : parseInt(match[1], 10);
  return { number: num, name: match[2] };
}

/**
 * Check if a phase status represents completion.
 * Centralizes the toLowerCase() + multi-value check used across 12+ call sites.
 * @param {string} status - Phase status string (any casing)
 * @returns {boolean}
 */
function isPhaseComplete(status) {
  const s = (status || '').toLowerCase();
  return s === 'complete' || s === 'completed';
}

module.exports = { padPhaseNumber, findPhaseDir, parsePhaseDirName, isPhaseComplete };
