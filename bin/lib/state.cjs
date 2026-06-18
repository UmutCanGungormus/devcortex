'use strict';

// state.cjs — backward-compatible re-export facade
// Actual implementations live in state-*.cjs modules

const { atomicWriteSync, readState, writeState } = require('./state-io.cjs');
const { migrateState } = require('./state-migration.cjs');
const { syncPhaseStatus, validatePhaseOrder, VALID_PHASE_STATUSES, VALID_TRANSITIONS } = require('./state-transitions.cjs');
const { generateStateMd } = require('./state-md.cjs');
const { createDefaultState } = require('./state-defaults.cjs');
const { findPhaseDir } = require('./phase-utils.cjs');

module.exports = {
  atomicWriteSync,
  readState,
  writeState,
  generateStateMd,
  createDefaultState,
  migrateState,
  syncPhaseStatus,
  validatePhaseOrder,
  findPhaseDir,
  VALID_PHASE_STATUSES,
  VALID_TRANSITIONS
};
