'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { output, prefix } = require('../core.cjs');
const { readState } = require('../state.cjs');
const { collectState } = require('../dashboard-collector.cjs');
const { isPhaseComplete } = require('../phase-utils.cjs');

/**
 * devcortex dashboard command.
 * Modes: TUI (default), --browser (deferred), --json, --stop, --status.
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir override)
 * @returns {object} Action result
 */
async function run(args = [], opts = {}) {
  const { values } = parseArgs({
    args,
    options: {
      browser: { type: 'boolean', default: false },
      stop: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      port: { type: 'string' },
      json: { type: 'boolean', default: false },
      watch: { type: 'boolean', default: false },
      global: { type: 'boolean', default: false }
    },
    strict: false
  });

  // In --global mode the dashboard spans every devcortex project on the system,
  // so it is not tied to one project. Bookkeeping (the .dashboard-port file)
  // lives in the global ~/.devcortex store instead of a project dir.
  let devcortexDir;
  if (values.global) {
    const { ledgerDir } = require('../ledger.cjs');
    devcortexDir = ledgerDir();
    try { fs.mkdirSync(devcortexDir, { recursive: true }); } catch { /* */ }
  } else {
    devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  }
  const state = readState(devcortexDir);

  if (values.stop) return handleStop(devcortexDir);
  if (values.status) return handleStatus(devcortexDir);

  if (values.browser) {
    const { startDashboardServer } = require('../dashboard-server.cjs');
    const port = values.port ? parseInt(values.port, 10) : undefined;
    const result = await startDashboardServer(devcortexDir, port, true, { global: values.global });
    console.log(prefix(`Dashboard server running at ${result.url}${values.global ? ' (global — all projects)' : ''}`));
    console.log(prefix('Press Ctrl+C to stop'));

    process.on('SIGINT', () => {
      const { stopDashboardServer } = require('../dashboard-server.cjs');
      stopDashboardServer(devcortexDir);
      process.exit(0);
    });

    return new Promise(() => {}); // Keep alive
  }

  if (values.watch) {
    return watchMode(devcortexDir, values);
  }

  // Default: TUI mode
  return renderTUI(devcortexDir, state, values);
}

/**
 * Render a text-based dashboard to stdout.
 * @param {string} devcortexDir
 * @param {object} state
 * @param {object} options - Parsed CLI flags
 * @returns {object} Action result with snapshot data
 */
function renderTUI(devcortexDir, state, options) {
  const snapshot = collectState(devcortexDir);

  if (options.json) {
    // Always output JSON regardless of TTY (bypass output() which uses humanFormat on TTY)
    process.stdout.write(JSON.stringify({ action: 'dashboard-json', data: snapshot }, null, 2) + '\n');
    return { action: 'dashboard-json', data: snapshot };
  }

  const lines = [];
  const { styleText } = require('node:util');

  lines.push(prefix('') + styleText('bold', ' Dashboard') + '                                     ' + new Date().toLocaleString());
  lines.push('\u2500'.repeat(72));

  // Project info
  lines.push(`Project: ${styleText('bold', snapshot.project.name)} (${snapshot.project.mode}, ${snapshot.project.depth})` +
    (snapshot.milestone?.current ? `    Milestone: ${snapshot.milestone.current}` : ''));
  lines.push('');

  // Phase progress
  lines.push(`Phase Progress [${snapshot.phases.current}/${snapshot.phases.total}]`);
  for (const phase of snapshot.phases.list) {
    const isCurrent = phase.number === snapshot.phases.current;
    const bar = renderProgressBar(phase.status);
    const marker = isCurrent ? '  <--' : '';
    const statusColor = isPhaseComplete(phase.status) ? 'green' : (isCurrent ? 'yellow' : 'dim');
    lines.push(`  ${String(phase.number).padStart(2, ' ')}. ${phase.name.padEnd(16)} ${bar}  ${styleText(statusColor, phase.status)}${marker}`);
  }
  lines.push('');

  // Timing
  if (snapshot.timing.phaseElapsed > 0) {
    const elapsed = formatDuration(snapshot.timing.phaseElapsed);
    lines.push(`Timing: ${elapsed} elapsed`);
  }

  // Context + Cost
  const contextStr = snapshot.context.remainingPct !== null
    ? `Context: ${snapshot.context.remainingPct}% (${snapshot.context.level})`
    : 'Context: unknown';
  let costStr = '';
  if (snapshot.cost.spent > 0) {
    costStr = ` | Cost: $${snapshot.cost.spent.toFixed(2)}`;
    if (snapshot.cost.ceiling) costStr += `/$${snapshot.cost.ceiling}`;
    costStr += ` (${snapshot.cost.status})`;
  }
  lines.push(contextStr + costStr);
  lines.push('');

  // Recent events
  if (snapshot.events.length > 0) {
    lines.push('Recent Events:');
    const recent = snapshot.events.slice(-5);
    for (const evt of recent) {
      const time = evt.timestamp ? new Date(evt.timestamp).toLocaleTimeString().slice(0, 5) : '??:??';
      lines.push(`  ${time}  ${(evt.type || '?').padEnd(12)} ${evt.plan ? 'plan-' + evt.plan : ''} ${evt.agent || ''}`);
    }
    lines.push('');
  }

  // Health / Stuck / Lock
  const healthStr = snapshot.health.stateValid ? 'OK' : 'ERROR';
  const stuckStr = snapshot.stuck.detected ? styleText('red', `YES (${snapshot.stuck.tier})`) : 'No';
  const lockStr = snapshot.lock.active ? (snapshot.lock.stale ? styleText('red', 'stale') : 'active (auto)') : 'none';
  lines.push(`Health: ${healthStr} | Stuck: ${stuckStr} | Lock: ${lockStr}`);

  const text = lines.join('\n');
  console.log(text);
  return { action: 'dashboard-tui', data: snapshot };
}

/**
 * Render an ASCII progress bar based on phase status.
 * @param {string} status
 * @returns {string} 22-char progress bar like [====          ]
 */
function renderProgressBar(status) {
  const s = (status || '').toLowerCase();
  const pct = isPhaseComplete(status) ? 100 :
    s === 'verified' ? 90 :
    s === 'executing' ? 55 :
    s === 'planning' ? 25 :
    s === 'discussing' ? 10 : 0;
  const filled = Math.round(pct / 5);
  const empty = 20 - filled;
  return '[' + '='.repeat(filled) + ' '.repeat(empty) + ']';
}

/**
 * Format seconds into human-readable "Xm Ys" string.
 * @param {number} seconds
 * @returns {string}
 */
function formatDuration(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s}s`;
}

/**
 * Handle --stop: remove dashboard server port file.
 * @param {string} devcortexDir
 * @returns {object}
 */
function handleStop(devcortexDir) {
  const portFile = path.join(devcortexDir, '.dashboard-port');
  if (!fs.existsSync(portFile)) {
    return { action: 'dashboard-not-running', message: 'No dashboard server running.' };
  }
  // Try to read PID from port file (format: "port:pid" or just "port")
  try {
    const content = fs.readFileSync(portFile, 'utf8').trim();
    const parts = content.split(':');
    if (parts.length >= 2) {
      const pid = parseInt(parts[1], 10);
      if (pid > 0) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* process may already be gone */ }
      }
    }
  } catch { /* ignore read errors */ }
  try { fs.unlinkSync(portFile); } catch { /* cleanup: ignore if already removed */ }
  return { action: 'dashboard-stopped' };
}

/**
 * Handle --status: check if a dashboard server is running.
 * @param {string} devcortexDir
 * @returns {object}
 */
function handleStatus(devcortexDir) {
  const portFile = path.join(devcortexDir, '.dashboard-port');
  if (fs.existsSync(portFile)) {
    const port = fs.readFileSync(portFile, 'utf8').trim();
    return { action: 'dashboard-status', running: true, url: `http://localhost:${port}` };
  }
  return { action: 'dashboard-status', running: false };
}

/**
 * Watch mode: re-render TUI every 3 seconds.
 * @param {string} devcortexDir
 * @param {object} options - Parsed CLI flags
 */
async function watchMode(devcortexDir, options) {
  const INTERVAL = 3000;
  const render = () => {
    // Clear screen using ANSI escape codes
    process.stdout.write('\x1B[2J\x1B[H');
    const state = readState(devcortexDir);
    renderTUI(devcortexDir, state, options);
    console.log('\nPress Ctrl+C to exit watch mode');
  };

  render(); // Initial render
  const timer = setInterval(render, INTERVAL);

  // Handle Ctrl+C gracefully
  process.on('SIGINT', () => {
    clearInterval(timer);
    console.log('\nWatch mode stopped.');
    process.exit(0);
  });

  // Keep process alive
  return new Promise(() => {}); // Never resolves — runs until SIGINT
}

module.exports = { run };
