'use strict';

const path = require('node:path');
const { readState, writeState } = require('../state.cjs');
const { parseRoadmap, writeRoadmap, insertPhase, removePhase, reorderPhases } = require('../roadmap.cjs');
const { output, error, success } = require('../core.cjs');

/**
 * Parse a named flag value from args array.
 * @param {string[]} args
 * @param {string} flag - Flag name (e.g. '--after')
 * @returns {string|null}
 */
function getFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx === args.length - 1) return null;
  return args[idx + 1];
}

/**
 * Check if a flag exists in args (boolean flag).
 * @param {string[]} args
 * @param {string} flag
 * @returns {boolean}
 */
function hasFlag(args, flag) {
  return args.includes(flag);
}

/**
 * Map phase status to a display indicator type.
 * @param {string} status
 * @returns {string} 'done' | 'current' | 'pending'
 */
function statusIndicator(status) {
  const s = (status || '').toLowerCase();
  if (s === 'complete' || s === 'completed' || s === 'done') return 'done';
  if (s === 'in progress' || s === 'executing' || s === 'current') return 'current';
  return 'pending';
}

/**
 * Format phase number for display.
 * @param {number} n
 * @returns {string}
 */
function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Check if a phase is completed (read-only).
 * @param {{ status: string }} phase
 * @returns {boolean}
 */
function isComplete(phase) {
  return statusIndicator(phase.status) === 'done';
}

/**
 * Handle the 'list' subcommand.
 */
function handleList(roadmap) {
  const phases = roadmap.phases.map(p => ({
    number: p.number,
    name: p.name,
    goal: p.goal,
    status: p.status,
    indicator: statusIndicator(p.status),
    dependsOn: p.dependsOn,
    requirements: p.requirements
  }));

  // Human-readable table
  const indicatorSymbol = { done: '[x]', current: '[>]', pending: '[ ]' };
  const lines = ['Phases:', ''];
  for (const p of phases) {
    const sym = indicatorSymbol[p.indicator];
    lines.push(`  ${sym} Phase ${fmtNum(p.number)}: ${p.name} (${p.status})`);
  }

  output({ phases }, lines.join('\n'));
  return { phases };
}

/**
 * Handle the 'add' subcommand.
 */
function handleAdd(args, roadmap, devcortexDir) {
  const name = getFlag(args, '--name');
  const goal = getFlag(args, '--goal');
  const after = getFlag(args, '--after');

  // If no name/goal provided, output instructions for Claude to ask user
  if (!name || !goal) {
    const questions = [
      { id: 'name', question: 'What is the name of the new phase?' },
      { id: 'goal', question: 'What is the goal of this phase?' },
      { id: 'after', question: `After which phase should it be added? (current phases: ${roadmap.phases.map(p => `${fmtNum(p.number)}: ${p.name}`).join(', ')})` },
      { id: 'requirements', question: 'Any requirements to assign? (comma-separated, or skip)' }
    ];

    const result = {
      action: 'ask-user',
      command: 'phase add',
      questions,
      instructions: 'Use AskUserQuestion to ask each question, then call: devcortex phase add --name "<name>" --goal "<goal>" --after <N>'
    };
    output(result, 'To add a phase, please provide: name, goal, position, and optional requirements.');
    return result;
  }

  // Name and goal provided -- execute the add
  const afterNum = after ? parseFloat(after) : roadmap.phases[roadmap.phases.length - 1]?.number || 0;
  const reqStr = getFlag(args, '--requirements');
  const requirements = reqStr ? reqStr.split(',').map(s => s.trim()) : [];

  const updatedRoadmap = insertPhase(roadmap, afterNum, { name, goal, requirements });
  writeRoadmap(devcortexDir, updatedRoadmap);

  // Find the newly created phase
  const newPhase = updatedRoadmap.phases.find(p => p.name === name);

  // Update state
  const state = readState(devcortexDir);
  if (state) {
    if (!state.phase) state.phase = { current: 0, status: 'initialized', total: 0, phases: [] };
    state.phase.total = updatedRoadmap.phases.length;
    writeState(devcortexDir, state);
  }

  success(`Phase ${fmtNum(newPhase.number)}: ${name} added.`);
  return { action: 'added', phase: newPhase };
}

/**
 * Handle the 'insert' subcommand.
 */
function handleInsert(args, roadmap, devcortexDir) {
  const after = getFlag(args, '--after');
  if (!after) {
    error('Missing --after flag. Usage: devcortex phase insert --after <N>');
    return { action: 'error', error: 'missing-flag', message: 'Missing --after flag', recovery: 'Usage: devcortex phase insert --after <N> --name "..." --goal "..."' };
  }

  const afterNum = parseFloat(after);
  const afterPhase = roadmap.phases.find(p => p.number === afterNum);
  if (!afterPhase) {
    error(`Phase ${after} not found.`);
    return { action: 'error', error: 'not-found', message: `Phase ${after} not found`, recovery: "Run 'devcortex phase list' to see available phases" };
  }

  const name = getFlag(args, '--name');
  const goal = getFlag(args, '--goal');

  // If no name/goal, output instructions for Claude
  if (!name || !goal) {
    const result = {
      action: 'ask-user',
      command: 'phase insert',
      insertAfter: afterNum,
      questions: [
        { id: 'name', question: 'What is the name of the new phase?' },
        { id: 'goal', question: 'What is the goal of this phase?' },
        { id: 'requirements', question: 'Any requirements to assign? (comma-separated, or skip)' }
      ],
      instructions: `Use AskUserQuestion to ask each question, then call: devcortex phase insert --after ${after} --name "<name>" --goal "<goal>"`
    };
    output(result, `To insert a phase after ${fmtNum(afterNum)}, please provide: name, goal, and optional requirements.`);
    return result;
  }

  // Execute the insert
  const reqStr = getFlag(args, '--requirements');
  const requirements = reqStr ? reqStr.split(',').map(s => s.trim()) : [];

  const updatedRoadmap = insertPhase(roadmap, afterNum, { name, goal, requirements });
  writeRoadmap(devcortexDir, updatedRoadmap);

  const newPhase = updatedRoadmap.phases.find(p => p.name === name);

  // Update state
  const state = readState(devcortexDir);
  if (state) {
    if (!state.phase) state.phase = { current: 0, status: 'initialized', total: 0, phases: [] };
    state.phase.total = updatedRoadmap.phases.length;
    writeState(devcortexDir, state);
  }

  success(`Phase ${fmtNum(newPhase.number)}: ${name} inserted after phase ${fmtNum(afterNum)}.`);
  return { action: 'inserted', phase: newPhase };
}

/**
 * Handle the 'remove' subcommand.
 */
function handleRemove(args, roadmap, devcortexDir) {
  const phaseStr = getFlag(args, '--phase');
  if (!phaseStr) {
    error('Missing --phase flag. Usage: devcortex phase remove --phase <N>');
    return { action: 'error', error: 'missing-flag', message: 'Missing --phase flag', recovery: 'Usage: devcortex phase remove --phase <N>' };
  }

  const phaseNum = parseFloat(phaseStr);
  const targetPhase = roadmap.phases.find(p => p.number === phaseNum);

  if (!targetPhase) {
    error(`Phase ${phaseStr} not found.`);
    return { action: 'error', error: 'not-found', message: `Phase ${phaseStr} not found`, recovery: "Run 'devcortex phase list' to see available phases" };
  }

  // Completed phases are read-only
  if (isComplete(targetPhase)) {
    error(`Phase ${fmtNum(phaseNum)}: ${targetPhase.name} is complete and read-only. Create a new gap closure phase instead.`);
    return {
      action: 'error',
      error: 'read-only',
      message: `Phase ${fmtNum(phaseNum)} is complete and cannot be modified. Create a new gap closure phase instead.`,
      recovery: 'Create a new gap closure phase with: devcortex phase add --name "..." --goal "..."'
    };
  }

  const confirm = hasFlag(args, '--confirm');

  // First call: show orphaned requirements and ask for confirmation
  if (!confirm) {
    const { orphanedRequirements } = removePhase(roadmap, phaseNum);
    const result = {
      action: 'ask-user',
      command: 'phase remove',
      phaseToRemove: phaseNum,
      phaseName: targetPhase.name,
      orphanedRequirements,
      questions: orphanedRequirements.length > 0
        ? orphanedRequirements.map(req => ({
            id: `requirement-${req}`,
            question: `Requirement ${req} will be orphaned. Reassign to another phase / Delete / Hold as unassigned?`
          }))
        : [],
      instructions: orphanedRequirements.length > 0
        ? `Phase ${fmtNum(phaseNum)} has ${orphanedRequirements.length} orphaned requirement(s). Ask user about each, then call: devcortex phase remove --phase ${phaseStr} --confirm`
        : `Phase ${fmtNum(phaseNum)} has no requirements. Confirm removal: devcortex phase remove --phase ${phaseStr} --confirm`
    };
    output(result, `Phase ${fmtNum(phaseNum)}: ${targetPhase.name} will be removed.`);
    return result;
  }

  // Confirmed: execute removal
  const { roadmap: updatedRoadmap, orphanedRequirements } = removePhase(roadmap, phaseNum);
  writeRoadmap(devcortexDir, updatedRoadmap);

  // Update state
  const state = readState(devcortexDir);
  if (state) {
    if (!state.phase) state.phase = { current: 0, status: 'initialized', total: 0, phases: [] };
    state.phase.total = updatedRoadmap.phases.length;
    writeState(devcortexDir, state);
  }

  success(`Phase ${fmtNum(phaseNum)} removed. Dependencies updated.`);
  return { action: 'removed', removed: phaseNum, orphanedRequirements };
}

/**
 * Handle the 'reorder' subcommand.
 */
function handleReorder(args, roadmap, devcortexDir) {
  const orderStr = getFlag(args, '--order');

  // No order provided: show current order and ask
  if (!orderStr) {
    const currentOrder = roadmap.phases.map(p => ({
      number: p.number,
      name: p.name,
      status: p.status,
      indicator: statusIndicator(p.status)
    }));

    const result = {
      action: 'ask-user',
      command: 'phase reorder',
      currentOrder,
      instructions: `Current order: ${currentOrder.map(p => `${fmtNum(p.number)}: ${p.name}`).join(', ')}. Ask user for new order, then call: devcortex phase reorder --order "N,N,N,..."`
    };
    output(result, 'Current phase order:\n' + currentOrder.map(p => `  ${fmtNum(p.number)}: ${p.name} (${p.status})`).join('\n'));
    return result;
  }

  // Parse new order
  const newOrder = orderStr.split(',').map(s => parseFloat(s.trim()));

  // Validate: completed phases must remain in their original position
  // Find completed phases and check they are in the same relative position
  const completedPhases = roadmap.phases.filter(p => isComplete(p));
  for (const cp of completedPhases) {
    const originalIdx = roadmap.phases.indexOf(cp);
    const newIdx = newOrder.indexOf(cp.number);
    if (newIdx !== originalIdx) {
      error(`Phase ${fmtNum(cp.number)}: ${cp.name} is complete and cannot be moved. Completed phases are read-only.`);
      return {
        action: 'error',
        error: 'read-only',
        message: `Phase ${fmtNum(cp.number)} is complete and cannot be moved. Completed phases are read-only.`,
        recovery: 'Completed phases must remain in their original position'
      };
    }
  }

  const updatedRoadmap = reorderPhases(roadmap, newOrder);
  writeRoadmap(devcortexDir, updatedRoadmap);

  // Update state
  const state = readState(devcortexDir);
  if (state) {
    if (!state.phase) state.phase = { current: 0, status: 'initialized', total: 0, phases: [] };
    state.phase.total = updatedRoadmap.phases.length;
    writeState(devcortexDir, state);
  }

  success('Phases reordered. Dependencies updated.');
  return { action: 'reordered', newOrder: updatedRoadmap.phases.map(p => ({ number: p.number, name: p.name })) };
}

/**
 * Run the phase management command.
 * @param {string[]} args - CLI arguments (subcommand + flags)
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const subcommand = args[0] || 'list';

  // Read roadmap
  let roadmap;
  try {
    roadmap = parseRoadmap(devcortexDir);
  } catch (e) {
    error(`Cannot read roadmap: ${e.message}`);
    return { action: 'error', error: 'no-roadmap', message: e.message, recovery: "Run 'devcortex story --continue' or 'devcortex plan' to create a roadmap" };
  }

  switch (subcommand) {
    case 'list':
      return handleList(roadmap);

    case 'add':
      return handleAdd(args, roadmap, devcortexDir);

    case 'insert':
      return handleInsert(args, roadmap, devcortexDir);

    case 'remove':
      return handleRemove(args, roadmap, devcortexDir);

    case 'reorder':
      return handleReorder(args, roadmap, devcortexDir);

    default:
      error(`Unknown subcommand: '${subcommand}'. Use: list, add, insert, remove, reorder`);
      return { action: 'error', error: 'unknown-subcommand', message: `Unknown subcommand: ${subcommand}`, recovery: 'Valid subcommands: list, add, insert, remove, reorder' };
  }
}

module.exports = { run };
