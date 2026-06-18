'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, syncPhaseStatus } = require('../state.cjs');
const { logEvent } = require('../logger.cjs');
const { output, error, prefix, success } = require('../core.cjs');
const { padPhaseNumber } = require('../phase-utils.cjs');
const { cleanupWorktree } = require('../worktree.cjs');

const VALID_TYPES = ['task', 'story', 'quick'];

/**
 * Find an entity's directory and metadata by type and number.
 * @param {string} devcortexDir
 * @param {object} state
 * @param {string} type - 'task' | 'story' | 'quick'
 * @param {number} num
 * @returns {{ dir: string, meta: object } | null}
 */
function findEntity(devcortexDir, state, type, num) {
  if (type === 'task') {
    const tasksDir = path.join(devcortexDir, 'tasks');
    if (!fs.existsSync(tasksDir)) return null;
    const padded = padPhaseNumber(num);
    const match = fs.readdirSync(tasksDir).find(d => d.startsWith(`${padded}-`));
    if (!match) return null;
    const dir = path.join(tasksDir, match);
    const metaPath = path.join(dir, 'task.json');
    let meta = { num, description: match };
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { /* use default */ }
    return { dir, meta };
  }

  if (type === 'story') {
    // Find dirName from state arrays
    const allStories = [...(state.stories?.active || []), ...(state.stories?.history || [])];
    const storyEntry = allStories.find(s => s.num === num);
    if (storyEntry && storyEntry.dirName) {
      const dir = path.join(devcortexDir, 'stories', storyEntry.dirName);
      let meta = { num, title: storyEntry.title || storyEntry.dirName, dirName: storyEntry.dirName };
      const metaPath = path.join(dir, 'story.json');
      try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { /* use default */ }
      return { dir, meta };
    }
    // Fallback: scan story directories
    const storiesDir = path.join(devcortexDir, 'stories');
    if (!fs.existsSync(storiesDir)) return null;
    for (const d of fs.readdirSync(storiesDir)) {
      const metaPath = path.join(storiesDir, d, 'story.json');
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta.num === num) return { dir: path.join(storiesDir, d), meta };
      } catch { continue; }
    }
    return null;
  }

  if (type === 'quick') {
    const quickDir = path.join(devcortexDir, 'quick');
    if (!fs.existsSync(quickDir)) return null;
    const match = fs.readdirSync(quickDir).find(d => d.startsWith(`${num}-`));
    if (!match) return null;
    const dir = path.join(quickDir, match);
    let meta = { num, description: match };
    const metaPath = path.join(dir, 'task.json');
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { /* use default */ }
    return { dir, meta };
  }

  return null;
}

/**
 * Run the remove command.
 * @param {string[]} args - [type, number, --confirm, --force]
 * @param {object} [opts]
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  // Parse args
  const type = args[0];
  const numStr = args[1];
  const confirm = args.includes('--confirm');
  const force = args.includes('--force');

  if (!type) {
    error('Usage: devcortex remove <task|story|quick> <number> [--confirm] [--force]');
    return { action: 'error', error: 'missing-type', recovery: 'Usage: devcortex remove <task|story|quick> <number> [--confirm]' };
  }

  if (!VALID_TYPES.includes(type)) {
    error(`Invalid type "${type}". Must be one of: ${VALID_TYPES.join(', ')}`);
    return { action: 'error', error: 'invalid-type', recovery: `Valid types: ${VALID_TYPES.join(', ')}` };
  }

  const num = parseInt(numStr, 10);
  if (!numStr || isNaN(num) || num < 1) {
    error(`Invalid number "${numStr}". Must be a positive integer.`);
    return { action: 'error', error: 'invalid-number', recovery: 'Provide a positive integer as the item number' };
  }

  // Find entity
  const entity = findEntity(devcortexDir, state, type, num);
  const dirExists = entity && fs.existsSync(entity.dir);

  // Also check state arrays for entries without directory
  const stateEntry = findStateEntry(state, type, num);

  if (!entity && !stateEntry) {
    error(`${type} #${num} not found.`);
    return { action: 'error', error: 'not-found', recovery: `Run 'devcortex progress' to see available ${type}s` };
  }

  const meta = entity?.meta || stateEntry || { num };
  // Merge promoted_to_phase from state if disk meta is missing it (corrupt task.json)
  if (!meta.promoted_to_phase && stateEntry?.promoted_to_phase) {
    meta.promoted_to_phase = stateEntry.promoted_to_phase;
  }
  const entityDir = entity?.dir || null;

  // Determine if this is the current active item
  const isCurrent = isCurrentItem(state, type, num, meta);

  // Safety checks
  const safety = checkSafety(state, type, num, meta, force);

  // Preview mode (no --confirm) — show preview even if blocked
  if (!confirm) {
    const description = meta.description || meta.title || meta.slug || `#${num}`;
    const warnings = [];
    if (isCurrent) warnings.push(`This is the current active ${type}`);
    if (safety.blocked) warnings.push(`BLOCKED: ${safety.message}`);
    if (safety.warnings) warnings.push(...safety.warnings);

    const humanLines = [
      prefix(`Remove ${type} #${num}: ${description}`),
      dirExists ? prefix(`Directory: ${entityDir}`) : prefix('Directory: not found on disk'),
      isCurrent ? prefix('WARNING: This is the current active item') : '',
      safety.blocked ? prefix(`BLOCKED: ${safety.message}`) : '',
      ...warnings.filter(w => !w.startsWith('BLOCKED:')).map(w => prefix(`WARNING: ${w}`)),
      '',
      safety.blocked ? '' : prefix(`To confirm: devcortex remove ${type} ${num} --confirm`),
      type === 'story' && safety.blocked && safety.code === 'story-phases-active' ? prefix('To force: devcortex remove story ' + num + ' --confirm --force') : ''
    ].filter(Boolean).join('\n');

    const result = {
      action: 'preview-remove',
      type,
      num,
      description,
      directory: entityDir,
      isCurrent,
      warnings,
      instructions: `devcortex remove ${type} ${num} --confirm`
    };

    output(result, humanLines);
    return result;
  }

  // Block execution if safety check fails
  if (safety.blocked) {
    error(safety.message);
    return { action: 'error', error: safety.code, message: safety.message, recovery: 'Use --force to override safety checks if appropriate' };
  }

  // Execute removal
  return executeRemove(devcortexDir, state, type, num, meta, entityDir, isCurrent);
}

/**
 * Find an entity in state arrays (without reading disk).
 */
function findStateEntry(state, type, num) {
  if (type === 'task') {
    return (state.tasks?.active || []).find(t => t.num === num)
      || (state.tasks?.history || []).find(t => t.num === num)
      || null;
  }
  if (type === 'story') {
    return (state.stories?.active || []).find(s => s.num === num)
      || (state.stories?.history || []).find(s => s.num === num)
      || null;
  }
  return null; // Quick tasks have no state arrays
}

/**
 * Check if the item is the currently active one.
 */
function isCurrentItem(state, type, num, meta) {
  if (type === 'task') return state.tasks?.current === num;
  if (type === 'story') return state.stories?.current === (meta.dirName || null);
  return false; // Quick tasks have no "current" concept
}

/**
 * Run safety checks per entity type.
 * @returns {{ blocked: boolean, code?: string, message?: string, warnings?: string[] }}
 */
function checkSafety(state, type, num, meta, force) {
  const warnings = [];

  if (type === 'task') {
    if (meta.promoted_to_phase) {
      return {
        blocked: true,
        code: 'promoted-task',
        message: `Cannot remove task #${num}: promoted to Phase ${meta.promoted_to_phase}. Remove the phase first.`
      };
    }
  }

  if (type === 'story') {
    const isCurrent = state.stories?.current === (meta.dirName || null);
    if (isCurrent && Array.isArray(state.phase?.phases)) {
      const hasActivePhases = state.phase.phases.some(p =>
        p.status !== 'complete' && p.status !== 'completed');
      if (hasActivePhases) {
        if (!force) {
          return {
            blocked: true,
            code: 'story-phases-active',
            message: `Cannot remove story #${num}: it is the current story with non-complete phases. Use --force to override.`
          };
        }
        warnings.push('Story has non-complete phases (forced removal)');
      }
    }
  }

  return { blocked: false, warnings };
}

/**
 * Execute the actual removal.
 */
function executeRemove(devcortexDir, state, type, num, meta, entityDir, isCurrent) {
  const description = meta.description || meta.title || meta.slug || `#${num}`;

  // Parallel tasks own a git worktree — tear it down before deleting metadata
  // so we don't orphan `.devcortex/worktrees/` entries. Best-effort: a missing or
  // already-removed worktree must not block removal.
  let worktreeRemoved = null;
  if (type === 'task' && meta.worktree) {
    try {
      cleanupWorktree(path.dirname(devcortexDir), meta.worktree);
      worktreeRemoved = meta.worktree;
    } catch { /* best effort — orphaned worktree can be pruned with 'git worktree prune' */ }
  }

  // Delete directory if it exists
  if (entityDir && fs.existsSync(entityDir)) {
    fs.rmSync(entityDir, { recursive: true, force: true });
  }

  // Update state per type
  if (type === 'task') {
    if (state.tasks) {
      state.tasks.active = (state.tasks.active || []).filter(t => t.num !== num);
      state.tasks.history = (state.tasks.history || []).filter(t => t.num !== num);
      if (state.tasks.current === num) state.tasks.current = null;
    }
  } else if (type === 'story') {
    if (state.stories) {
      const dirName = meta.dirName || null;
      state.stories.active = (state.stories.active || []).filter(s => s.num !== num);
      state.stories.history = (state.stories.history || []).filter(s => s.num !== num);
      if (state.stories.current === dirName) {
        state.stories.current = null;
        // Reset phase state owned by the removed story
        if (state.phase) {
          const prevPhase = state.phase.current;
          state.phase.current = 0;
          if (prevPhase && typeof prevPhase === 'number') {
            syncPhaseStatus(state, 'initialized', prevPhase, { force: true });
          } else {
            state.phase.status = 'initialized';
          }
          state.phase.total = 0;
          state.phase.phases = [];
          state.phase.execution_started_at = null;
          state.phase.stuck_count = 0;
          state.phase.last_stuck_at = null;
        }
      }
    }
  }
  // Quick tasks: no state arrays to update (count is never decremented)

  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, {
    type: `${type}-removed`,
    num,
    description,
    directory: entityDir ? path.basename(entityDir) : null
  });

  const humanLines = [
    prefix(`Removed ${type} #${num}: ${description}`),
    entityDir ? prefix(`Directory deleted: ${path.basename(entityDir)}`) : prefix('No directory to delete'),
    worktreeRemoved ? prefix(`Worktree removed: ${worktreeRemoved}`) : '',
    isCurrent ? prefix('Cleared as current active item') : ''
  ].filter(Boolean).join('\n');

  const result = {
    action: 'removed',
    type,
    num,
    description,
    directory: entityDir,
    worktree: worktreeRemoved
  };

  output(result, humanLines);
  return result;
}

module.exports = { run };
