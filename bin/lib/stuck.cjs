'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readLog, tailLog } = require('./logger.cjs');
const { writeBridge, readBridge } = require('./bridge.cjs');

/**
 * Detect progress by checking multiple signals.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @param {number} [idleThresholdSeconds] - Idle threshold in seconds (default 300)
 * @returns {{ lastActivity: string|null, idleSeconds: number, signals: object, isIdle: boolean }}
 */
function detectProgress(devcortexDir, phaseNumber, idleThresholdSeconds) {
  const now = Date.now();
  let lastActivity = null;
  const signals = { events: null, files: null, commits: null };

  // Signal 1: Last JSONL event timestamp
  const lastEventTs = getLastEventTimestamp(devcortexDir, phaseNumber);
  if (lastEventTs) {
    signals.events = lastEventTs;
    if (!lastActivity || new Date(lastEventTs) > new Date(lastActivity)) {
      lastActivity = lastEventTs;
    }
  }

  // Signal 2: Phase directory file modification times
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (phaseDir) {
    try {
      const files = fs.readdirSync(phaseDir);
      for (const f of files) {
        const stat = fs.statSync(path.join(phaseDir, f));
        const mtime = stat.mtime.toISOString();
        if (!signals.files || new Date(mtime) > new Date(signals.files)) {
          signals.files = mtime;
        }
        if (!lastActivity || new Date(mtime) > new Date(lastActivity)) {
          lastActivity = mtime;
        }
      }
    } catch { /* phase dir may not exist */ }
  }

  const idleSeconds = lastActivity ? Math.round((now - new Date(lastActivity).getTime()) / 1000) : Infinity;
  const threshold = idleThresholdSeconds ?? 300;
  const isIdle = idleSeconds > threshold;

  return { lastActivity, idleSeconds, signals, isIdle };
}

/**
 * Check timeout tiers based on elapsed time and configuration.
 * @param {string} devcortexDir
 * @param {object} state - devcortex.json state
 * @returns {{ tier: 'none'|'soft'|'idle'|'hard', elapsedMinutes: number, idleMinutes: number, message: string|null }}
 */
function checkTimeouts(devcortexDir, state) {
  const timeoutConfig = state.timeout || { soft: 20, idle: 5, hard: 45, enabled: true };

  if (!timeoutConfig.enabled) {
    return { tier: 'none', elapsedMinutes: 0, idleMinutes: 0, message: null };
  }

  const startedAt = state.phase?.execution_started_at;
  if (!startedAt) {
    return { tier: 'none', elapsedMinutes: 0, idleMinutes: 0, message: null };
  }

  const elapsedMs = Math.max(0, Date.now() - new Date(startedAt).getTime());
  const elapsedMinutes = Math.round(elapsedMs / 60000);

  // Check progress for idle detection (pass config threshold)
  const idleThresholdSec = (timeoutConfig.idle || 5) * 60;
  const progress = detectProgress(devcortexDir, state.phase?.current || 1, idleThresholdSec);
  const idleMinutes = Math.round(progress.idleSeconds / 60);

  // Hard timeout takes precedence
  if (elapsedMinutes >= timeoutConfig.hard) {
    return {
      tier: 'hard',
      elapsedMinutes,
      idleMinutes,
      message: `TIME LIMIT REACHED (${elapsedMinutes}m). Execute recovery protocol: commit all WIP, write SUMMARY with status "partial", output ## EXECUTION PARTIAL`
    };
  }

  // Idle timeout
  if (idleMinutes >= timeoutConfig.idle) {
    return {
      tier: 'idle',
      elapsedMinutes,
      idleMinutes,
      message: `No progress detected for ${idleMinutes}m. Agent may be stuck. Check output or extend timeout: devcortex config set timeout.idle ${timeoutConfig.idle * 2}`
    };
  }

  // Soft timeout
  if (elapsedMinutes >= timeoutConfig.soft) {
    return {
      tier: 'soft',
      elapsedMinutes,
      idleMinutes,
      message: `Agent running for ${elapsedMinutes}m (soft timeout: ${timeoutConfig.soft}m). Consider wrapping up current task.`
    };
  }

  // Check for loop detection (stuck even without timeout)
  const loop = detectStuckLoop(devcortexDir, state.phase?.current || 1);
  if (loop.looping) {
    return {
      tier: 'idle',
      elapsedMinutes,
      idleMinutes,
      message: `LOOP DETECTED: ${loop.details}. Agent is repeating the same action without progress.`
    };
  }

  return { tier: 'none', elapsedMinutes, idleMinutes, message: null };
}

/**
 * Detect stuck loops: same plan spawned 3+ times, or same error repeated 3+ times.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {{ looping: boolean, loopType: 'spawn-repeat'|'error-repeat'|null, details: string|null }}
 */
function detectStuckLoop(devcortexDir, phaseNumber) {
  const events = readLog(devcortexDir, phaseNumber);

  // Check 1: Same plan spawned 3+ times without passing
  const spawnsByPlan = {};
  const passedPlans = new Set();

  for (const event of events) {
    if (event.type === 'spawn' && event.agent === 'executor' && event.plan) {
      spawnsByPlan[event.plan] = (spawnsByPlan[event.plan] || 0) + 1;
    }
    if (event.type === 'spot-check' && event.passed && event.plan) {
      passedPlans.add(event.plan);
    }
  }

  for (const [plan, count] of Object.entries(spawnsByPlan)) {
    if (count >= 3 && !passedPlans.has(plan)) {
      return {
        looping: true,
        loopType: 'spawn-repeat',
        details: `Plan ${plan} attempted ${count} times without passing spot-check`
      };
    }
  }

  // Check 2: Same error message repeated 3+ times
  const errorMessages = {};
  for (const event of events) {
    if (event.type === 'error' && event.message) {
      const key = event.message.slice(0, 100); // normalize by truncating
      errorMessages[key] = (errorMessages[key] || 0) + 1;
    }
  }

  for (const [msg, count] of Object.entries(errorMessages)) {
    if (count >= 3) {
      return {
        looping: true,
        loopType: 'error-repeat',
        details: `Same error repeated ${count} times: "${msg.slice(0, 60)}..."`
      };
    }
  }

  return { looping: false, loopType: null, details: null };
}

/**
 * Check for execution non-convergence.
 * Detects: same plan attempted 3+ times, repeated spawns without spot-check pass.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {{ converging: boolean, reason: string|null, repeatCount: number }}
 */
function checkExecutionConvergence(devcortexDir, phaseNumber) {
  const events = readLog(devcortexDir, phaseNumber);

  // Count spawn events per plan
  const spawnsByPlan = {};
  const passedPlans = new Set();

  for (const event of events) {
    if (event.type === 'spawn' && event.agent === 'executor' && event.plan) {
      spawnsByPlan[event.plan] = (spawnsByPlan[event.plan] || 0) + 1;
    }
    if (event.type === 'spot-check' && event.passed && event.plan) {
      passedPlans.add(event.plan);
    }
  }

  // Check for repeated attempts on the same plan that haven't passed
  for (const [plan, count] of Object.entries(spawnsByPlan)) {
    if (count >= 3 && !passedPlans.has(plan)) {
      return {
        converging: false,
        reason: `Plan ${plan} attempted ${count} times without passing spot-check`,
        repeatCount: count
      };
    }
  }

  return { converging: true, reason: null, repeatCount: 0 };
}

/**
 * Capture diagnostic information when stuck is detected.
 * Writes to .devcortex/debug/stuck-{phase}-{timestamp}.md
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @param {object} stuckInfo - { tier, elapsedMinutes, idleMinutes, message }
 * @returns {string} Path to diagnostic file
 */
function captureDiagnostics(devcortexDir, phaseNumber, stuckInfo) {
  const debugDir = path.join(devcortexDir, 'debug');
  try { fs.mkdirSync(debugDir, { recursive: true }); } catch { /* ignore: recursive mkdir handles existing dirs */ }

  const timestamp = new Date().toISOString().replace(/:/g, '-').slice(0, 19);
  const filename = `stuck-${padPhaseNumber(phaseNumber)}-${timestamp}.md`;
  const filePath = path.join(debugDir, filename);

  const events = tailLog(devcortexDir, phaseNumber, null);
  const convergence = checkExecutionConvergence(devcortexDir, phaseNumber);
  const loop = detectStuckLoop(devcortexDir, phaseNumber);

  const content = `---
phase: ${phaseNumber}
triggered_at: ${new Date().toISOString()}
elapsed_minutes: ${stuckInfo.elapsedMinutes}
idle_minutes: ${stuckInfo.idleMinutes}
timeout_tier: ${stuckInfo.tier}
---

# Stuck Diagnostic

## Timeout Info
- Tier: ${stuckInfo.tier}
- Elapsed: ${stuckInfo.elapsedMinutes} minutes
- Idle: ${stuckInfo.idleMinutes} minutes
- Message: ${stuckInfo.message || 'none'}

## Convergence
- Converging: ${convergence.converging}
${convergence.reason ? `- Issue: ${convergence.reason}` : ''}

## Loop Detection
- Looping: ${loop.looping}
${loop.details ? `- Type: ${loop.loopType}\n- Details: ${loop.details}` : ''}

## Last ${events.length} Events
${events.map(e => `- ${e.timestamp || '?'} [${e.type || '?'}] ${JSON.stringify(e)}`).join('\n')}

## Recommendation
${stuckInfo.tier === 'hard' ? 'Agent should commit partial work and output EXECUTION PARTIAL.' : ''}
${stuckInfo.tier === 'idle' ? 'Check if agent is waiting for user input or stuck on an error.' : ''}
${!convergence.converging ? `Non-convergent: ${convergence.reason}. Consider manual intervention.` : ''}
`;

  fs.writeFileSync(filePath, content);
  return filePath;
}

/**
 * Build wrap-up instructions for injection via PostToolUse hook.
 * @param {number} phase
 * @param {string|null} plan
 * @returns {string}
 */
function buildWrapUpInstructions(phase, plan) {
  const planId = plan ? `P${phase}-${plan}` : `P${phase}`;
  return `[devcortex] TIME LIMIT REACHED. Execute the following recovery protocol:
1. Stop current task implementation
2. Commit all work in progress with message "wip(${planId}): partial - stuck timeout"
3. Write SUMMARY.md with status "partial" and list completed vs remaining tasks
4. Output ## EXECUTION PARTIAL with the same structure as EXECUTION FAILED`;
}

/**
 * Get the timestamp of the most recent JSONL event.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {string|null} ISO timestamp or null
 */
function getLastEventTimestamp(devcortexDir, phaseNumber) {
  const events = readLog(devcortexDir, phaseNumber);
  if (events.length === 0) return null;
  const last = events[events.length - 1];
  return last.timestamp || null;
}

// findPhaseDir — canonical implementation lives in phase-utils.cjs
const { findPhaseDir, padPhaseNumber } = require('./phase-utils.cjs');

/**
 * Update the stuck bridge file with current stuck detection state.
 * Called from hook-dispatcher during StatusLine.
 * @param {string} devcortexDir
 * @param {object} state
 */
function updateStuckBridge(devcortexDir, state) {
  const timeoutResult = checkTimeouts(devcortexDir, state);
  writeBridge(devcortexDir, 'stuck', {
    phase_started_at: state.phase?.execution_started_at || null,
    last_activity_at: detectProgress(devcortexDir, state.phase?.current || 1).lastActivity,
    elapsed_minutes: timeoutResult.elapsedMinutes,
    idle_minutes: timeoutResult.idleMinutes,
    timeout_tier: timeoutResult.tier,
    message: timeoutResult.message,
    wrap_up: timeoutResult.tier === 'hard'
  });
}

module.exports = {
  detectProgress,
  checkTimeouts,
  detectStuckLoop,
  checkExecutionConvergence,
  captureDiagnostics,
  buildWrapUpInstructions,
  getLastEventTimestamp,
  findPhaseDir,
  updateStuckBridge
};
