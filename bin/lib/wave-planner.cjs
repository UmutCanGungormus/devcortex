'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getPhasePlans } = require('./phase-manifest.cjs');
const { agentToolRef } = require('./agents.cjs');

/**
 * Path to the wave-status sidecar that `execute --wave-join` writes after a
 * parallel wave's executors finish and their worktrees merge.
 * @param {string} phaseDir
 * @param {number} waveNum
 * @returns {string}
 */
function waveStatusPath(phaseDir, waveNum) {
  return path.join(phaseDir, `wave-status-${waveNum}.json`);
}

/**
 * Read the wave-status sidecar for a wave, or null if absent/corrupt.
 * @param {string} phaseDir
 * @param {number} waveNum
 * @returns {object|null}
 */
function readWaveStatus(phaseDir, waveNum) {
  try {
    return JSON.parse(fs.readFileSync(waveStatusPath(phaseDir, waveNum), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Write the wave-status sidecar atomically (tmp + rename). Best-effort.
 * @param {string} phaseDir
 * @param {number} waveNum
 * @param {object} status
 */
function writeWaveStatus(phaseDir, waveNum, status) {
  const dest = waveStatusPath(phaseDir, waveNum);
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(status, null, 2));
    fs.renameSync(tmp, dest);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

/**
 * Parse wave assignments from plan files in a phase directory.
 * Plans have YAML frontmatter with `wave: N` field.
 * Plans in the same wave are independent and can execute in parallel.
 *
 * Backed by the phase manifest cache: when the phase directory is unchanged,
 * this reads zero PLAN bodies (the wave numbers come from the cache).
 * @param {string} phaseDir
 * @returns {{ waves: Map<number, string[]>, planCount: number, waveCount: number }}
 */
function parseWaves(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) return { waves: new Map(), planCount: 0, waveCount: 0 };

  const plans = getPhasePlans(phaseDir);
  const waves = new Map();

  for (const plan of plans) {
    const wave = Number.isInteger(plan.wave) ? plan.wave : 1;
    if (!waves.has(wave)) waves.set(wave, []);
    waves.get(wave).push(plan.file);
  }
  for (const list of waves.values()) list.sort();

  return {
    waves,
    planCount: plans.length,
    waveCount: waves.size
  };
}

/**
 * Get the next wave to execute based on completed summaries.
 * A wave is complete when all plans in it have corresponding SUMMARY files.
 * @param {string} phaseDir
 * @returns {{ currentWave: number, plansToExecute: string[], isParallel: boolean, allComplete: boolean }}
 */
function getNextWave(phaseDir) {
  const { waves, planCount } = parseWaves(phaseDir);
  if (planCount === 0) return { currentWave: 0, plansToExecute: [], isParallel: false, allComplete: true, totalWaves: 0, completedWaves: 0 };

  // Build a file -> "is this plan genuinely complete?" lookup from the cached
  // manifest (summaryComplete = SUMMARY exists AND has Self-Check: PASSED).
  const completeByFile = new Map();
  for (const plan of getPhasePlans(phaseDir)) completeByFile.set(plan.file, plan.summaryComplete === true);

  const sortedWaves = [...waves.keys()].sort((a, b) => a - b);

  for (const waveNum of sortedWaves) {
    const plans = waves.get(waveNum);
    // A wave-status sidecar (written by `execute --wave-join`) takes precedence:
    // it records authoritative per-plan pass/fail after the join + merge step.
    const waveStatus = readWaveStatus(phaseDir, waveNum);
    const unfinished = plans.filter(f => {
      if (waveStatus && waveStatus.plans && waveStatus.plans[f]) {
        return waveStatus.plans[f].status !== 'passed';
      }
      return !completeByFile.get(f);
    });

    if (unfinished.length > 0) {
      return {
        currentWave: waveNum,
        plansToExecute: unfinished,
        isParallel: unfinished.length > 1,
        allComplete: false,
        totalWaves: sortedWaves.length,
        completedWaves: sortedWaves.indexOf(waveNum)
      };
    }
  }

  return { currentWave: sortedWaves[sortedWaves.length - 1], plansToExecute: [], isParallel: false, allComplete: true, totalWaves: sortedWaves.length, completedWaves: sortedWaves.length };
}

/**
 * Build wave execution instructions for the orchestrator.
 * @param {object} waveInfo - from getNextWave
 * @returns {string} Human-readable wave execution guidance
 */
function buildWaveInstructions(waveInfo, executorModel) {
  if (waveInfo.allComplete) return 'All plans in all waves are complete.';

  const lines = [
    `Wave ${waveInfo.currentWave} of ${waveInfo.totalWaves}:`,
    `  Plans to execute: ${waveInfo.plansToExecute.join(', ')}`
  ];

  if (waveInfo.isParallel) {
    lines.push('  Mode: PARALLEL — these plans are independent and can run simultaneously');
    lines.push(`  Use separate Agent tool calls for each plan (${agentToolRef('devcortex-executor', executorModel)})`);
  } else {
    lines.push('  Mode: SEQUENTIAL — single plan execution');
  }

  if (waveInfo.completedWaves > 0) {
    lines.push(`  Progress: ${waveInfo.completedWaves}/${waveInfo.totalWaves} waves completed`);
  }

  return lines.join('\n');
}

/**
 * Build the EXPLICIT orchestration contract for a parallel wave fan-out.
 * Unlike buildWaveInstructions (advisory prose), this spells out the exact
 * protocol the main loop must follow so parallelism is deterministic rather
 * than guessed: spawn all executors in ONE message, wait, then join.
 * @param {object} opts
 * @param {number} opts.wave
 * @param {number} opts.totalWaves
 * @param {Array<{plan_num:number, worktree_path:string|null, branch:string|null}>} opts.plans
 * @param {number} opts.phaseNumber
 * @returns {string}
 */
function buildParallelWaveContract({ wave, totalWaves, plans, phaseNumber }) {
  const joinCmd = `npx devcortex execute --wave-join ${wave} --phase ${phaseNumber}`;
  const lines = [
    '## PARALLEL WAVE ORCHESTRATION CONTRACT',
    '',
    `Wave ${wave} of ${totalWaves} has ${plans.length} INDEPENDENT plans. Execute them concurrently:`,
    '',
    `1. Spawn ${plans.length} \`devcortex-executor\` agents in a SINGLE message (one Agent tool call per`,
    '   plan, all in the same turn) so they run at the same time. Each plan\'s full executor',
    '   prompt is provided below under its "### Plan NN" heading.',
  ];
  const anyWorktree = plans.some(p => p.worktree_path);
  if (anyWorktree) {
    lines.push('2. Each plan is isolated in its own git worktree (path listed per plan). The executor for');
    lines.push('   that plan MUST do all its file edits and commits inside that worktree path.');
  } else {
    lines.push('2. Plans share the working tree (no git worktree isolation). They are file-disjoint by the');
    lines.push('   plan checker, but commit ordering may interleave — this is expected.');
  }
  lines.push('3. WAIT for all executors to finish (each ends with `## EXECUTION COMPLETE` or `## TASK COMPLETE`).');
  lines.push(`4. Then run the JOIN step to merge, spot-check, and advance the wave:`);
  lines.push(`   \`${joinCmd}\``);
  lines.push('   The join records per-plan pass/fail to wave-status and re-queues any failed plan.');
  lines.push('');
  lines.push('Do NOT run the join before every executor has completed.');
  return lines.join('\n');
}

module.exports = {
  parseWaves,
  getNextWave,
  buildWaveInstructions,
  buildParallelWaveContract,
  readWaveStatus,
  writeWaveStatus,
  waveStatusPath
};
