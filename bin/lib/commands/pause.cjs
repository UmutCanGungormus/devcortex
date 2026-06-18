'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, atomicWriteSync } = require('../state.cjs');
const { padPhaseNumber, isPhaseComplete } = require('../phase-utils.cjs');
const { output, prefix, success, error } = require('../core.cjs');

/**
 * Read CONTEXT.md from current phase directory.
 * Extracts locked decisions and specific approaches sections.
 * @param {object} state
 * @returns {string|null}
 */
function readPhaseContext(state, devcortexDir) {
  const phase = state.phase || {};
  const phaseNumber = phase.current || 0;
  if (!phaseNumber) return null;

  const padded = padPhaseNumber(phaseNumber);
  const phasesDir = path.join(devcortexDir || path.join(process.cwd(), '.devcortex'), 'phases');
  if (!fs.existsSync(phasesDir)) return null;

  const dirs = fs.readdirSync(phasesDir).filter(d => d.startsWith(padded + '-'));
  if (dirs.length === 0) return null;

  const contextPath = path.join(phasesDir, dirs[0], 'CONTEXT.md');
  if (!fs.existsSync(contextPath)) return null;

  try {
    const content = fs.readFileSync(contextPath, 'utf8');
    // Extract key sections (decisions, approaches) — truncate to keep snapshot manageable
    const lines = content.split('\n');
    const extracted = [];
    let inSection = false;
    for (const line of lines) {
      if (line.match(/^##?\s+(decision|locked|approach|specific)/i)) {
        inSection = true;
      } else if (line.match(/^##?\s+/) && inSection) {
        inSection = false;
      }
      if (inSection) extracted.push(line);
    }
    return extracted.length > 0 ? extracted.join('\n').trim() : content.slice(0, 1500);
  } catch { return null; }
}

/**
 * Read current plan's must_haves and progress from the active phase.
 * @param {object} state
 * @returns {string|null}
 */
function readCurrentPlanState(state, devcortexDir) {
  const phase = state.phase || {};
  const phaseNumber = phase.current || 0;
  if (!phaseNumber) return null;

  const padded = padPhaseNumber(phaseNumber);
  const phasesDir = path.join(devcortexDir || path.join(process.cwd(), '.devcortex'), 'phases');
  if (!fs.existsSync(phasesDir)) return null;

  const dirs = fs.readdirSync(phasesDir).filter(d => d.startsWith(padded + '-'));
  if (dirs.length === 0) return null;

  const phaseDir = path.join(phasesDir, dirs[0]);
  try {
    const files = fs.readdirSync(phaseDir);
    const planFiles = files.filter(f => f.startsWith('PLAN')).sort();
    const summaryFiles = files.filter(f => f.toUpperCase().startsWith('SUMMARY')).sort();

    const lines = [];
    lines.push(`- Phase: ${phaseNumber} (${phase.status || 'unknown'})`);
    lines.push(`- Plans: ${planFiles.length} total, ${summaryFiles.length} completed`);

    // Extract must_haves from the latest incomplete plan
    for (const planFile of planFiles) {
      const planNum = planFile.match(/PLAN-(\d+)/)?.[1];
      const hasSummary = summaryFiles.some(s => s.includes(planNum));
      if (!hasSummary && planNum) {
        const planContent = fs.readFileSync(path.join(phaseDir, planFile), 'utf8');
        // Extract truths from must_haves
        const truthMatch = planContent.match(/truths:\s*\n((?:\s+-\s+.+\n?)+)/);
        if (truthMatch) {
          lines.push(`- Active plan: ${planFile}`);
          lines.push('- Must-haves:');
          for (const truth of truthMatch[1].split('\n').filter(l => l.trim().startsWith('-'))) {
            lines.push(`  ${truth.trim()}`);
          }
        }
        break; // Only show first incomplete plan
      }
    }

    return lines.join('\n');
  } catch { return null; }
}

/**
 * Parse --note flag from args.
 * @param {string[]} args
 * @returns {string|null}
 */
function parseNote(args) {
  const idx = args.indexOf('--note');
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

/**
 * Generate continue-here.md content from state.
 * @param {object} state - devcortex.json state
 * @param {string|null} note - Optional user note
 * @returns {string} Markdown content
 */
function generateSnapshot(state, note, devcortexDir) {
  const phase = state.phase || {};
  const phases = phase.phases || [];
  const now = new Date().toISOString();

  // YAML frontmatter
  const lines = [
    '---',
    `phase: ${phase.current || 0}`,
    `status: ${phase.status || 'initialized'}`,
    `paused_at: ${now}`,
    '---',
    ''
  ];

  // Current State
  lines.push('## Current State');
  if (note) {
    lines.push(note);
  } else {
    const phaseName = phases.find(p => p.number === phase.current)?.name || 'Unknown';
    lines.push(`Phase ${phase.current} (${phaseName}): ${phase.status}`);
  }
  lines.push('');

  // Completed Work
  lines.push('## Completed Work');
  const completedPhases = phases.filter(p => isPhaseComplete(p.status));
  if (completedPhases.length > 0) {
    for (const p of completedPhases) {
      lines.push(`- Phase ${p.number} (${p.name}): ${p.plans?.done || 0}/${p.plans?.total || 0} plans`);
    }
  } else {
    lines.push('- No phases completed yet');
  }
  lines.push('');

  // Remaining Work
  lines.push('## Remaining Work');
  const remainingPhases = phases.filter(p => p.status !== 'complete');
  if (remainingPhases.length > 0) {
    for (const p of remainingPhases) {
      const remaining = (p.plans?.total || 0) - (p.plans?.done || 0);
      lines.push(`- Phase ${p.number} (${p.name}): ${remaining} plans remaining`);
    }
  } else {
    lines.push('- All phases complete');
  }
  lines.push('');

  // Decisions Made — inline actual CONTEXT.md content
  lines.push('## Decisions Made');
  const contextContent = readPhaseContext(state, devcortexDir);
  if (contextContent) {
    lines.push(contextContent);
  } else {
    lines.push('- No decisions recorded yet');
  }
  lines.push('');

  // Current Plan State
  lines.push('## Current Plan State');
  const planState = readCurrentPlanState(state, devcortexDir);
  if (planState) {
    lines.push(planState);
  } else {
    lines.push('- No active plan');
  }
  lines.push('');

  // Active Story/Task
  if (state.stories?.active?.length > 0) {
    const story = state.stories.active[0];
    lines.push('## Active Story');
    lines.push(`- Slug: ${story.slug || 'unknown'}`);
    lines.push(`- Title: ${story.title || story.slug || 'unknown'}`);
    lines.push(`- Step: ${story.step || 'unknown'}`);
    lines.push('');
  }
  if (state.tasks?.active?.length > 0) {
    const task = state.tasks.active[0];
    lines.push('## Active Task');
    lines.push(`- Slug: ${task.slug || 'unknown'}`);
    lines.push(`- Title: ${task.title || task.slug || 'unknown'}`);
    lines.push(`- Step: ${task.step || 'unknown'}`);
    lines.push('');
  }

  // Conversation Summary
  lines.push('## Conversation Summary');
  lines.push('<!-- Claude: summarize the current conversation context here when presenting to user -->');
  lines.push('');

  // Next Action
  lines.push('## Next Action');
  const { nextAction } = require('./progress.cjs');
  lines.push(nextAction(state));
  lines.push('');

  return lines.join('\n');
}

/**
 * Run the pause command.
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize" };
  }

  const note = parseNote(args);
  const snapshot = generateSnapshot(state, note, devcortexDir);
  const now = new Date().toISOString();

  // Write continue-here.md
  const snapshotPath = path.join(devcortexDir, 'continue-here.md');
  atomicWriteSync(snapshotPath, snapshot);

  // Archive to sessions/
  const sessionsDir = path.join(devcortexDir, 'sessions');
  if (!fs.existsSync(sessionsDir)) {
    fs.mkdirSync(sessionsDir, { recursive: true });
  }
  const safeFileName = now.slice(0, 19).replace(/:/g, '-') + '.md';
  fs.copyFileSync(snapshotPath, path.join(sessionsDir, safeFileName));

  // Update state — set paused status and session info
  state.session = state.session || {};
  state.session.lastPaused = now;
  state.session.snapshotPath = '.devcortex/continue-here.md';
  state.session.prePauseStatus = state.phase.status; // preserve for resume
  if (state.phase?.current) {
    try {
      const { syncPhaseStatus } = require('../state.cjs');
      syncPhaseStatus(state, 'paused', state.phase.current);
    } catch (e) {
      error(`Warning: Could not update phase status: ${e.message}`);
    }
  }
  writeState(devcortexDir, state);

  success('Session paused. Snapshot saved to .devcortex/continue-here.md');
  output(
    { paused: true, snapshot: snapshotPath, session: safeFileName },
    prefix(`Archived to .devcortex/sessions/${safeFileName}`)
  );

  return { paused: true, snapshot: snapshotPath };
}

module.exports = { run };
