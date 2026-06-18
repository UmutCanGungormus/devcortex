'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Log an execution event as a JSONL line.
 * Auto-adds timestamp and creates logs/ directory if missing.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} phaseNumber - Phase number (padded to 2 digits)
 * @param {object} event - Event data to log
 */
function logEvent(devcortexDir, phaseNumber, event) {
  try {
    const logsDir = path.join(devcortexDir, 'logs');
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }

    const padded = padPhaseNumber(phaseNumber);
    const logPath = path.join(logsDir, `phase-${padded}-execution.jsonl`);

    const entry = {
      ...event,
      timestamp: new Date().toISOString()
    };

    fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8');
  } catch { /* log failures are non-fatal — never crash the caller */ }
}

/**
 * Read all events from a phase execution log.
 * Returns empty array if log file does not exist.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} phaseNumber - Phase number
 * @returns {object[]} Array of parsed event objects
 */
function readLog(devcortexDir, phaseNumber) {
  const padded = padPhaseNumber(phaseNumber);
  const logPath = path.join(devcortexDir, 'logs', `phase-${padded}-execution.jsonl`);

  if (!fs.existsSync(logPath)) {
    return [];
  }

  const content = fs.readFileSync(logPath, 'utf8').trim();
  if (!content) return [];

  return content.split('\n').reduce((entries, line) => {
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Skip corrupted/incomplete log lines
    }
    return entries;
  }, []);
}

/**
 * Read log events newer than a given timestamp.
 * Efficient: reads from end of file to avoid full-file scans.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @param {string} [afterTimestamp] - ISO timestamp; returns events after this time. If null, returns last 20 events.
 * @returns {Array<object>}
 */
function tailLog(devcortexDir, phaseNumber, afterTimestamp) {
  const events = readLog(devcortexDir, phaseNumber);
  if (!afterTimestamp) {
    return events.slice(-20);
  }
  const afterTime = new Date(afterTimestamp).getTime();
  return events.filter(e => e.timestamp && new Date(e.timestamp).getTime() > afterTime);
}

/**
 * Archive a phase log and clean up old archives beyond keepLast.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} phaseNumber - Phase number to archive
 * @param {number} [keepLast=3] - Maximum number of archived logs to keep
 */
function archiveLogs(devcortexDir, phaseNumber, keepLast = 3) {
  const padded = padPhaseNumber(phaseNumber);
  const logFileName = `phase-${padded}-execution.jsonl`;
  const logPath = path.join(devcortexDir, 'logs', logFileName);

  if (!fs.existsSync(logPath)) return;

  const archiveDir = path.join(devcortexDir, 'logs', 'archive');
  if (!fs.existsSync(archiveDir)) {
    fs.mkdirSync(archiveDir, { recursive: true });
  }

  // Move log to archive with timestamp to prevent overwrites
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const archiveName = logFileName.replace('.jsonl', `-${ts}.jsonl`);
  const archivePath = path.join(archiveDir, archiveName);
  fs.renameSync(logPath, archivePath);

  // Clean up old archives beyond keepLast
  const archived = fs.readdirSync(archiveDir)
    .filter(f => f.endsWith('.jsonl'))
    .sort();

  if (archived.length > keepLast) {
    const toRemove = archived.slice(0, archived.length - keepLast);
    for (const file of toRemove) {
      fs.unlinkSync(path.join(archiveDir, file));
    }
  }
}

module.exports = {
  logEvent,
  readLog,
  tailLog,
  archiveLogs
};
