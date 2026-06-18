'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { FatalError, RecoverableError, ERROR_CODES, RECOVERY_HINTS } = require('./errors.cjs');
const { VALID_PHASE_STATUSES } = require('./state-defaults.cjs');

/**
 * Atomic write: write to temp file, then rename.
 * Prevents corruption on crash (rename is atomic on all major filesystems).
 * @param {string} filePath - Target file path
 * @param {string} content - Content to write
 */
function atomicWriteSync(filePath, content) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup error */ }
    throw err;
  }
}

/**
 * Read devcortex.json from the given directory.
 * Returns null if file does not exist.
 * Triggers migration on schema version mismatch.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object|null}
 */
function readState(devcortexDir) {
  const jsonPath = path.join(devcortexDir, 'devcortex.json');

  if (!fs.existsSync(jsonPath)) return null;

  let data;
  try {
    data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    process.stderr.write(`[devcortex] devcortex.json is corrupt (parse failed: ${err.message}). Run: devcortex health --fix\n`);
    return null;
  }

  // Schema migration if version mismatch
  const { CURRENT_SCHEMA } = require('./state-defaults.cjs');
  if (data.$schema !== CURRENT_SCHEMA) {
    try {
      const backupPath = path.join(devcortexDir, 'devcortex.json.backup');
      fs.copyFileSync(jsonPath, backupPath);

      const { migrateState } = require('./state-migration.cjs');
      data = migrateState(data);
      writeState(devcortexDir, data);
    } catch (e) {
      process.stderr.write(`[devcortex] WARNING: Migration failed: ${e.message}. Using pre-migration data. Recovery: ${RECOVERY_HINTS[ERROR_CODES.STATE_MIGRATION_FAILED]}\n`);
    }
  }

  return data;
}

/**
 * Write state to devcortex.json and STATE.md atomically.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} state - State object to write
 */
function writeState(devcortexDir, state) {
  // Validate required fields
  const required = ['$schema', 'version', 'project', 'platform', 'phase'];
  for (const field of required) {
    if (!(field in state)) {
      throw new FatalError(`State missing required field: ${field}`, {
        code: ERROR_CODES.STATE_CORRUPT,
        context: { missingField: field },
      });
    }
  }

  // Validate phase.status if present
  if (state.phase && state.phase.status && !VALID_PHASE_STATUSES.includes(state.phase.status)) {
    throw new RecoverableError(`writeState: invalid phase.status '${state.phase.status}'. Valid: ${VALID_PHASE_STATUSES.join(', ')}`, {
      code: ERROR_CODES.PHASE_INVALID_STATUS,
      context: { status: state.phase.status },
    });
  }

  // Validate and normalize per-phase statuses before writing
  const ROADMAP_STATUS_ALIASES = { 'in progress': 'executing', 'in-progress': 'executing' };
  if (Array.isArray(state.phase?.phases)) {
    for (const p of state.phase.phases) {
      if (p && p.status) {
        const lower = p.status.toLowerCase();
        const resolved = ROADMAP_STATUS_ALIASES[lower] || lower;
        if (!VALID_PHASE_STATUSES.includes(resolved)) {
          throw new RecoverableError(`writeState: invalid phases[${p.number}].status '${p.status}'`, {
            code: ERROR_CODES.PHASE_INVALID_STATUS,
            context: { phaseNumber: p.number, status: p.status },
          });
        }
        p.status = resolved;
      }
    }
  }

  // Write devcortex.json atomically
  const jsonPath = path.join(devcortexDir, 'devcortex.json');
  atomicWriteSync(jsonPath, JSON.stringify(state, null, 2));

  // Generate and write STATE.md atomically
  const { generateStateMd } = require('./state-md.cjs');
  const mdPath = path.join(devcortexDir, 'STATE.md');
  atomicWriteSync(mdPath, generateStateMd(state));

  // Heartbeat: update lock if one exists for this process
  try {
    const lockPath = path.join(devcortexDir, '.auto.lock');
    if (fs.existsSync(lockPath)) {
      const lockData = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (lockData.pid === process.pid) {
        lockData.heartbeat = new Date().toISOString();
        atomicWriteSync(lockPath, JSON.stringify(lockData, null, 2));
      }
    }
  } catch { /* heartbeat: non-fatal */ }
}

module.exports = { atomicWriteSync, readState, writeState };
