'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteSync } = require('./state.cjs');

const LOCK_FILE = '.auto.lock';
const DEFAULT_STALE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Acquire the auto lock. Creates .devcortex/.auto.lock atomically.
 * If a stale lock exists, it is cleared and re-acquired.
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {object} context - { phase, plan, operation, agent }
 * @returns {{ acquired: boolean, staleRecovered: boolean, previousLock: object|null }}
 */
function acquireLock(devcortexDir, context) {
  const lockPath = path.join(devcortexDir, LOCK_FILE);
  const existing = readLock(devcortexDir);

  if (existing) {
    const { stale } = isLockStale(existing);
    if (!stale) {
      return { acquired: false, staleRecovered: false, previousLock: existing };
    }
    // Stale lock — back it up and clear
    clearStaleLock(devcortexDir);
  } else if (fs.existsSync(lockPath)) {
    // Lock file exists but readLock returned null (corrupt JSON).
    // Directly remove to prevent permanent deadlock from unreadable lock files.
    // clearStaleLock() won't work here because it also calls readLock().
    try {
      const stalePath = lockPath + '.stale';
      fs.renameSync(lockPath, stalePath);
    } catch {
      try { fs.unlinkSync(lockPath); } catch { /* last resort */ }
    }
  }

  const lockData = {
    pid: process.pid,
    sessionId: new Date().toISOString().replace(/:/g, '-').slice(0, 19),
    phase: context.phase || null,
    plan: context.plan || null,
    operation: context.operation || null,
    agent: context.agent || null,
    acquiredAt: new Date().toISOString(),
    heartbeat: new Date().toISOString()
  };

  // Use O_EXCL (exclusive create) for atomic lock acquisition — prevents TOCTOU race
  try {
    const fd = fs.openSync(lockPath, 'wx'); // O_CREAT | O_EXCL — fails if file exists
    fs.writeSync(fd, JSON.stringify(lockData, null, 2));
    fs.closeSync(fd);
  } catch (e) {
    if (e.code === 'EEXIST') {
      // Another process won the race — re-read and return failure
      const raceLock = readLock(devcortexDir);
      return { acquired: false, staleRecovered: false, previousLock: raceLock };
    }
    if (e.code === 'ENOENT') {
      // Parent directory doesn't exist — cannot acquire
      return { acquired: false, staleRecovered: false, previousLock: null };
    }
    // Any other error (EACCES, etc.) — fail safely, do NOT use atomicWriteSync fallback
    // as it would defeat mutual exclusion guarantees
    return { acquired: false, staleRecovered: false, previousLock: null };
  }

  // Post-write verification: confirm we own the lock
  const written = readLock(devcortexDir);
  if (!written || written.pid !== lockData.pid || written.sessionId !== lockData.sessionId) {
    return { acquired: false, staleRecovered: false, previousLock: written };
  }

  return { acquired: true, staleRecovered: !!existing, previousLock: existing || null };
}

/**
 * Release the lock. Only releases if PID matches current process.
 * @param {string} devcortexDir
 * @returns {boolean} true if released
 */
function releaseLock(devcortexDir) {
  const lockPath = path.join(devcortexDir, LOCK_FILE);
  const existing = readLock(devcortexDir);
  if (!existing) return false;
  if (existing.pid !== process.pid) return false;
  try {
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the current lock file without modifying it.
 * @param {string} devcortexDir
 * @returns {object|null} Lock data or null
 */
function readLock(devcortexDir) {
  try {
    const lockPath = path.join(devcortexDir, LOCK_FILE);
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Check if a lock is stale. Uses dual check: PID alive AND heartbeat fresh.
 * @param {object} lockData - Parsed lock contents
 * @param {number} [thresholdMs] - Staleness threshold (default 5 min)
 * @returns {{ stale: boolean, reason: string }}
 */
function isLockStale(lockData, thresholdMs = DEFAULT_STALE_THRESHOLD_MS) {
  if (!lockData || !lockData.pid) return { stale: true, reason: 'Invalid lock data' };

  // Check 1: Is the PID still alive?
  try {
    process.kill(lockData.pid, 0); // Signal 0 = existence check
  } catch (e) {
    if (e.code === 'ESRCH') {
      return { stale: true, reason: `PID ${lockData.pid} is not running` };
    }
    // EPERM means process exists but we can't signal it — treat as alive
  }

  // Check 2: Is the heartbeat fresh?
  if (lockData.heartbeat) {
    const heartbeatAge = Date.now() - new Date(lockData.heartbeat).getTime();
    if (heartbeatAge > thresholdMs) {
      return { stale: true, reason: `Heartbeat ${Math.round(heartbeatAge / 1000)}s old (threshold: ${Math.round(thresholdMs / 1000)}s)` };
    }
  }

  return { stale: false, reason: '' };
}

/**
 * Update heartbeat timestamp in the lock file.
 * Only updates if lock is owned by current process.
 * @param {string} devcortexDir
 * @returns {boolean} true if updated
 */
function heartbeat(devcortexDir) {
  const lockPath = path.join(devcortexDir, LOCK_FILE);
  const existing = readLock(devcortexDir);
  if (!existing || existing.pid !== process.pid) return false;
  existing.heartbeat = new Date().toISOString();
  try {
    atomicWriteSync(lockPath, JSON.stringify(existing, null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * Force-remove a stale lock. Backs up to .auto.lock.stale first.
 * @param {string} devcortexDir
 * @returns {object|null} The stale lock data that was removed
 */
function clearStaleLock(devcortexDir) {
  const lockPath = path.join(devcortexDir, LOCK_FILE);
  const stalePath = lockPath + '.stale';
  const existing = readLock(devcortexDir);
  if (!existing) return null;
  try {
    // Atomic rename — eliminates TOCTOU window between copy and unlink
    fs.renameSync(lockPath, stalePath);
  } catch { /* best effort */ }
  return existing;
}

/**
 * Check if a lock currently exists (any state).
 * @param {string} devcortexDir
 * @returns {boolean}
 */
function isLocked(devcortexDir) {
  return fs.existsSync(path.join(devcortexDir, LOCK_FILE));
}

module.exports = {
  acquireLock,
  releaseLock,
  readLock,
  isLockStale,
  heartbeat,
  clearStaleLock,
  isLocked,
  LOCK_FILE,
  DEFAULT_STALE_THRESHOLD_MS
};
