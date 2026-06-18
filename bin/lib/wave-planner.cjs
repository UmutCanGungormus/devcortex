'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Parse wave assignments from plan files in a phase directory.
 * Plans have YAML frontmatter with `wave: N` field.
 * Plans in the same wave are independent and can execute in parallel.
 * @param {string} phaseDir
 * @returns {{ waves: Map<number, string[]>, planCount: number, waveCount: number }}
 */
function parseWaves(phaseDir) {
  if (!fs.existsSync(phaseDir)) return { waves: new Map(), planCount: 0, waveCount: 0 };

  const planFiles = fs.readdirSync(phaseDir)
    .filter(f => /^PLAN-\d+\.md$/i.test(f))
    .sort();

  const waves = new Map();

  for (const file of planFiles) {
    let content;
    try {
      content = fs.readFileSync(path.join(phaseDir, file), 'utf8');
    } catch {
      continue; // skip unreadable/deleted plan files
    }
    const waveMatch = content.match(/^wave:\s*(\d+)/m);
    const wave = waveMatch ? parseInt(waveMatch[1], 10) : 1; // default wave 1

    if (!waves.has(wave)) waves.set(wave, []);
    waves.get(wave).push(file);
  }

  return {
    waves,
    planCount: planFiles.length,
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

  const sortedWaves = [...waves.keys()].sort((a, b) => a - b);

  for (const waveNum of sortedWaves) {
    const plans = waves.get(waveNum);
    const unfinished = plans.filter(f => {
      const numMatch = f.match(/PLAN-(\d+)/i);
      if (!numMatch) return true; // treat unmatched as unfinished
      const planNum = parseInt(numMatch[1], 10);
      const padded = padPhaseNumber(planNum);
      // Tolerant: accept both SUMMARY-01.md (canonical) and SUMMARY-1.md (agent may omit leading zero)
      const summaryPath = path.join(phaseDir, `SUMMARY-${padded}.md`);
      const altSummaryPath = path.join(phaseDir, `SUMMARY-${planNum}.md`);
      if (!fs.existsSync(summaryPath) && !fs.existsSync(altSummaryPath)) return true;
      const actualSummaryPath = fs.existsSync(summaryPath) ? summaryPath : altSummaryPath;
      // Validate SUMMARY has Self-Check marker to prevent partial summaries
      try {
        const content = fs.readFileSync(actualSummaryPath, 'utf8');
        return !/self-check:\s*(?:pass|passed)(?:\s|$)/i.test(content);
      } catch {
        return true; // unreadable summary treated as incomplete
      }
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
function buildWaveInstructions(waveInfo) {
  if (waveInfo.allComplete) return 'All plans in all waves are complete.';

  const lines = [
    `Wave ${waveInfo.currentWave} of ${waveInfo.totalWaves}:`,
    `  Plans to execute: ${waveInfo.plansToExecute.join(', ')}`
  ];

  if (waveInfo.isParallel) {
    lines.push('  Mode: PARALLEL — these plans are independent and can run simultaneously');
    lines.push('  Use separate Agent tool calls for each plan (subagent_type: "devcortex-executor")');
  } else {
    lines.push('  Mode: SEQUENTIAL — single plan execution');
  }

  if (waveInfo.completedWaves > 0) {
    lines.push(`  Progress: ${waveInfo.completedWaves}/${waveInfo.totalWaves} waves completed`);
  }

  return lines.join('\n');
}

module.exports = { parseWaves, getNextWave, buildWaveInstructions };
