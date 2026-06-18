'use strict';

// task-registry.cjs — concurrency-safe access to state.tasks in devcortex.json.
//
// In parallel multi-task mode, several `devcortex new-task --continue N`
// processes can run at once (one per worktree). The per-STEP pipeline status
// lives in each task's own task.json (atomic, no contention). But the shared
// registry — state.tasks.{current,count,active,history} in devcortex.json — is a
// classic read-modify-write hotspot: two processes that both readState() →
// mutate → writeState() would clobber each other (last-writer-wins).
//
// withRegistry() serializes ONLY those boundary mutations (create / complete /
// remove / merge / switch) behind a short-held O_EXCL lock, re-reading state
// inside the critical section so each mutation sees the latest committed copy.

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState } = require('./state.cjs');

const REGISTRY_LOCK = '.tasks.lock';
const LOCK_STALE_MS = 30 * 1000;   // a registry mutation is sub-second; 30s = crashed holder
const ACQUIRE_TIMEOUT_MS = 10 * 1000;
const RETRY_MS = 50;

function lockPath(devcortexDir) {
  return path.join(devcortexDir, REGISTRY_LOCK);
}

function lockIsStale(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.pid) {
      try { process.kill(data.pid, 0); } catch (e) { if (e.code === 'ESRCH') return true; }
    }
    return Date.now() - new Date(data.acquiredAt).getTime() > LOCK_STALE_MS;
  } catch {
    // Unreadable lock. This can be a genuinely corrupt holder, OR another
    // process mid-acquire (the lock file briefly exists empty). Only declare
    // stale if it is ALSO old — a fresh unreadable lock means "wait, someone
    // is writing it right now", never "steal it".
    try {
      const age = Date.now() - fs.statSync(file).mtimeMs;
      return age > LOCK_STALE_MS;
    } catch {
      return true; // vanished between read and stat — safe to retry the create
    }
  }
}

function sleep(ms) {
  // Synchronous spin-free wait via Atomics — no busy loop, no async churn.
  const sab = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(sab, 0, 0, ms);
}

/**
 * Acquire the registry lock, recovering a stale holder if needed.
 * @param {string} devcortexDir
 * @returns {boolean} true once held
 */
function acquire(devcortexDir) {
  const file = lockPath(devcortexDir);
  const deadline = Date.now() + ACQUIRE_TIMEOUT_MS;
  for (;;) {
    // Atomic, fully-formed publish: write a temp file, then hard-link it into
    // place. linkSync fails with EEXIST if the lock already exists (exclusive),
    // and the lock file is never observable in a half-written/empty state —
    // which is exactly the create-then-write window that O_EXCL+write leaves open.
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }));
      fs.linkSync(tmp, file);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (lockIsStale(file)) {
        try { fs.unlinkSync(file); } catch { /* someone else cleared it */ }
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`Could not acquire task registry lock within ${ACQUIRE_TIMEOUT_MS}ms (held by another devcortex process).`);
      }
      sleep(RETRY_MS);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* already linked/removed */ }
    }
  }
}

function release(devcortexDir) {
  try {
    const data = JSON.parse(fs.readFileSync(lockPath(devcortexDir), 'utf8'));
    if (data.pid === process.pid) fs.unlinkSync(lockPath(devcortexDir));
  } catch { /* best effort */ }
}

/**
 * Run `mutator(state)` under the registry lock with a fresh read of state,
 * then persist. The mutator may return a value, which is returned to the caller.
 * @param {string} devcortexDir
 * @param {(state: object) => any} mutator
 * @returns {any}
 */
function withRegistry(devcortexDir, mutator) {
  acquire(devcortexDir);
  try {
    const state = readState(devcortexDir);
    if (!state) throw new Error('No devcortex state found.');
    state.tasks = state.tasks || { current: null, count: 0, active: [], history: [] };
    if (!Array.isArray(state.tasks.active)) state.tasks.active = [];
    if (!Array.isArray(state.tasks.history)) state.tasks.history = [];
    const result = mutator(state);
    writeState(devcortexDir, state);
    return result;
  } finally {
    release(devcortexDir);
  }
}

/** Find an active registry entry by task number. */
function findActive(state, num) {
  return (state.tasks.active || []).find(t => t.num === num) || null;
}

/** Upsert an active entry's fields (status/worktree/branch/etc) in place. */
function upsertActive(state, num, fields) {
  const idx = state.tasks.active.findIndex(t => t.num === num);
  if (idx >= 0) Object.assign(state.tasks.active[idx], fields);
  else state.tasks.active.push({ num, ...fields });
  return findActive(state, num);
}

/** Move a task from active to history. */
function moveToHistory(state, num, extra = {}) {
  const entry = findActive(state, num);
  state.tasks.active = state.tasks.active.filter(t => t.num !== num);
  state.tasks.history.push({ num, ...(entry || {}), ...extra });
  if (state.tasks.current === num) state.tasks.current = null;
}

module.exports = {
  withRegistry, findActive, upsertActive, moveToHistory,
  REGISTRY_LOCK, LOCK_STALE_MS, ACQUIRE_TIMEOUT_MS
};
