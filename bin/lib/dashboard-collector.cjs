'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readState, findPhaseDir } = require('./state.cjs');
const { readMetrics, checkBudget, getAgentBreakdown, getPhaseBreakdown, projectCost } = require('./cost.cjs');
const { readBridge } = require('./bridge.cjs');
const { readLock, isLockStale } = require('./lock.cjs');
const { tailLog } = require('./logger.cjs');
const { checkTimeouts, detectProgress } = require('./stuck.cjs');
const { getNextWave, readWaveStatus } = require('./wave-planner.cjs');
const { getPhasePlans } = require('./phase-manifest.cjs');
const { listWorktrees } = require('./worktree.cjs');
const { openLedger } = require('./ledger.cjs');

/**
 * Collect a full DashboardState snapshot from all data sources.
 * Safe: all reads are wrapped so a single source failure does not
 * break the entire snapshot.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object} DashboardState snapshot
 */
function collectState(devcortexDir, opts = {}) {
  const state = safeRead(() => readState(devcortexDir), null) || {};
  const metrics = safeRead(() => readMetrics(devcortexDir), { totals: {} });
  const contextBridge = readBridge(devcortexDir, 'context');
  const stuckBridge = readBridge(devcortexDir, 'stuck');
  const lock = readLock(devcortexDir);
  const currentPhase = state.phase?.current || 1;
  const events = safeRead(() => tailLog(devcortexDir, currentPhase, null), []);
  const budgetStatus = safeRead(() => checkBudget(metrics), { status: 'ok', spent: 0 });
  const timeoutStatus = safeRead(() => checkTimeouts(devcortexDir, state), { tier: 'none' });

  return {
    timestamp: new Date().toISOString(),
    project: {
      name: state.project?.name || 'Unknown',
      mode: state.mode || 'interactive',
      depth: state.depth || 'standard'
    },
    milestone: state.milestone || { current: 'v1.0' },
    phases: {
      current: currentPhase,
      total: state.phase?.total || 0,
      status: state.phase?.status || 'initialized',
      list: (state.phase?.phases || []).map(p => ({
        number: p.number || p,
        name: p.name || `Phase ${p.number || p}`,
        status: p.status || 'pending'
      }))
    },
    auto: {
      active: state.auto?.active || false,
      started_at: state.auto?.started_at || null,
      current_step: state.auto?.current_step || null,
      phases_completed: state.auto?.phases_completed || 0
    },
    timing: {
      phaseStart: state.phase?.execution_started_at || null,
      phaseElapsed: state.phase?.execution_started_at
        ? Math.round((Date.now() - new Date(state.phase.execution_started_at).getTime()) / 1000)
        : 0
    },
    context: {
      remainingPct: contextBridge?.context_remaining_pct ?? contextBridge?.remaining_pct ?? null,
      level: contextBridge?.level || 'unknown'
    },
    cost: {
      spent: metrics.totals?.estimated_cost_usd || 0,
      ceiling: state.budget?.ceiling_usd || null,
      pctUsed: budgetStatus.pct_used || 0,
      status: budgetStatus.status || 'ok'
    },
    stuck: {
      detected: stuckBridge?.timeout_tier === 'soft' ||
                stuckBridge?.timeout_tier === 'idle' ||
                stuckBridge?.timeout_tier === 'hard',
      tier: stuckBridge?.timeout_tier || timeoutStatus.tier || 'none',
      message: stuckBridge?.message || timeoutStatus.message || null,
      idleMinutes: stuckBridge?.idle_minutes || 0
    },
    lock: {
      active: !!lock,
      operation: lock?.operation || null,
      stale: lock ? isLockStale(lock).stale : false
    },
    events: events.slice(-50),
    waves: safeRead(() => collectWaves(devcortexDir, currentPhase), { current: 0, total: 0, isParallel: false, waves: [] }),
    worktrees: safeRead(() => collectWorktrees(devcortexDir), []),
    tasks: safeRead(() => collectTasks(state), { current: null, active: [] }),
    ledger: opts.skipLedger ? [] : safeRead(() => collectLedger(devcortexDir), []),
    costBreakdown: safeRead(() => getAgentBreakdown(metrics) || [], []),
    costAnalytics: safeRead(() => buildCostAnalytics(metrics, state), { series: [], byPhase: [], projection: null }),
    activeAgent: safeRead(() => deriveActiveAgent(state, lock, events), null),
    checkpoint: safeRead(() => require('./checkpoint.cjs').readFresh(devcortexDir), null),
    integrations: safeRead(() => require('./integrations.cjs').readIntegrations(devcortexDir), { sources: [], anyConfigured: false }),
    health: { stateValid: !!state.$schema }
  };
}

/**
 * Which subagent is running right now? Prefer the live lock (it names the
 * operation/agent of the in-flight step); fall back to the most recent spawn
 * event in the phase log.
 * @returns {{ agent: string, operation: string|null, since: string|null }|null}
 */
function deriveActiveAgent(state, lock, events) {
  if (lock && !isLockStale(lock).stale) {
    return { agent: lock.agent || lock.operation || 'agent', operation: lock.operation || null, since: lock.acquired_at || lock.acquiredAt || null };
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e && (e.type === 'spawn' || e.type === 'spawn-task')) {
      return { agent: e.agent || 'agent', operation: e.task_name || e.plan || null, since: e.timestamp || null };
    }
  }
  return null;
}

/**
 * Cost analytics from the metrics ledger: a cumulative spend series (downsampled),
 * per-phase breakdown, and a projection to completion.
 * @returns {{ series: Array<{t:string,c:number}>, byPhase: Array, projection: object|null, spent:number, ceiling:number|null }}
 */
function buildCostAnalytics(metrics, state) {
  const entries = Array.isArray(metrics.ledger) ? metrics.ledger : [];
  let cum = 0;
  let series = entries.map(e => { cum = Math.round((cum + (e.cost_usd || 0)) * 10000) / 10000; return { t: e.timestamp, c: cum }; });
  // Downsample to ~120 points to keep the payload small.
  if (series.length > 120) {
    const step = Math.ceil(series.length / 120);
    series = series.filter((_, i) => i % step === 0 || i === series.length - 1);
  }
  const totalPhases = state.phase?.total || state.phase?.phases?.length || 0;
  const currentPhase = state.phase?.current || 1;
  let projection = null;
  try { projection = projectCost(metrics, totalPhases, currentPhase); } catch { /* */ }
  return {
    series,
    byPhase: getPhaseBreakdown(metrics) || [],
    projection,
    spent: metrics.totals?.estimated_cost_usd || 0,
    ceiling: state.budget?.ceiling_usd || null
  };
}

/**
 * Collect wave execution state for the current phase: which wave is in flight,
 * whether it is parallel, and per-plan pass/fail (from wave-status sidecars or
 * the SUMMARY self-check marker).
 * @param {string} devcortexDir
 * @param {number} currentPhase
 * @returns {object}
 */
function collectWaves(devcortexDir, currentPhase) {
  const phaseDir = findPhaseDir(devcortexDir, currentPhase);
  if (!phaseDir) return { current: 0, total: 0, isParallel: false, inFlight: [], waves: [] };

  const next = getNextWave(phaseDir);
  const plans = getPhasePlans(phaseDir);

  const byWave = new Map();
  for (const p of plans) {
    const w = Number.isInteger(p.wave) ? p.wave : 1;
    if (!byWave.has(w)) byWave.set(w, []);
    byWave.get(w).push(p);
  }

  const waves = [...byWave.keys()].sort((a, b) => a - b).map(w => {
    const status = readWaveStatus(phaseDir, w);
    return {
      wave: w,
      plans: byWave.get(w).map(p => ({
        num: p.num,
        file: p.file,
        summaryComplete: p.summaryComplete === true,
        status: (status && status.plans && status.plans[p.file] && status.plans[p.file].status)
          || (p.summaryComplete ? 'passed' : 'pending')
      }))
    };
  });

  return {
    current: next.currentWave,
    total: next.totalWaves || waves.length,
    isParallel: next.isParallel,
    inFlight: next.plansToExecute || [],
    allComplete: next.allComplete,
    waves
  };
}

/**
 * List active devcortex-managed git worktrees (phase + parallel-task branches).
 * @param {string} devcortexDir
 * @returns {Array<{name: string, branch: string}>}
 */
function collectWorktrees(devcortexDir) {
  const projectRoot = path.dirname(devcortexDir);
  return listWorktrees(projectRoot).map(w => ({
    name: path.basename(w.path),
    branch: (w.branch || '').replace(/^refs\/heads\//, '')
  }));
}

/**
 * Surface the parallel multi-task registry (active tasks + their pipeline step).
 * @param {object} state
 * @returns {{ current: number|null, active: Array }}
 */
function collectTasks(state) {
  const t = state.tasks || {};
  const active = Array.isArray(t.active) ? t.active : [];
  return {
    current: t.current ?? null,
    active: active.map(task => ({
      number: task.number ?? task.num ?? null,
      slug: task.slug || task.title || '',
      status: task.status || 'pending',
      worktree: task.worktree || task.worktree_path || null,
      branch: task.branch || null
    }))
  };
}

/**
 * Read the most recent cross-session ledger activity for this project.
 * Opens and closes the ledger handle per snapshot (cheap; never throws).
 * @param {string} devcortexDir
 * @returns {Array}
 */
function collectLedger(devcortexDir) {
  const projectRoot = path.dirname(devcortexDir);
  let l = null;
  try {
    l = openLedger();
    const rows = l.recent(projectRoot, 12) || [];
    return rows.map(r => ({
      agent: r.agent || null,
      step: r.step || null,
      status: r.status || null,
      summary: r.summary || '',
      task: r.task ?? null,
      files: Array.isArray(r.files) ? r.files.length : 0,
      ts: r.ts || null
    }));
  } catch {
    return [];
  } finally {
    if (l) { try { l.close(); } catch { /* ignore */ } }
  }
}

/**
 * Safely invoke a reader function, returning fallback on any error.
 * @param {Function} fn - Reader function
 * @param {*} fallback - Value to return on failure
 * @returns {*}
 */
function safeRead(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

/**
 * Discover devcortex projects across the system. Combines two sources so it
 * works even when the activity ledger is empty:
 *   1. Ledger-known project paths (cross-session, authoritative when present).
 *   2. A bounded filesystem scan of common code roots for `.devcortex/devcortex.json`.
 * Roots can be overridden with DEVCORTEX_DASHBOARD_ROOTS (colon-separated).
 * @param {object} [opts]
 * @param {string[]} [opts.extraRoots] - additional roots to scan
 * @returns {string[]} absolute project root paths (deduped, existing)
 */
function discoverProjects(opts = {}) {
  const home = os.homedir();
  const envRoots = (process.env.DEVCORTEX_DASHBOARD_ROOTS || '')
    .split(path.delimiter).filter(Boolean);
  const roots = [
    ...envRoots,
    ...(opts.extraRoots || []),
    ...['code', 'Code', 'projects', 'Projects', 'dev', 'Dev', 'work', 'Work', 'src', 'repos', 'Sites']
      .map(d => path.join(home, d))
  ];

  // Dedupe by a case-normalized key on case-insensitive filesystems (macOS,
  // Windows) so e.g. ~/code and ~/Code don't yield the same project twice.
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
  const byKey = new Map();
  const add = (p) => {
    const rp = real(p);
    const key = caseInsensitive ? rp.toLowerCase() : rp;
    if (!byKey.has(key)) byKey.set(key, rp);
  };

  // 1. Ledger-known projects (their `project` field is a realpath).
  safeRead(() => {
    const { openLedger } = require('./ledger.cjs');
    const l = openLedger();
    try {
      for (const p of l.projects() || []) {
        if (p.project && hasDevcortex(p.project)) add(p.project);
      }
    } finally { try { l.close(); } catch { /* */ } }
  }, null);

  // 2. Filesystem scan: <root>/<proj> and <root>/<group>/<proj> (depth 1–2).
  for (const root of roots) {
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries.slice(0, 200)) {
      if (!e.isDirectory()) continue;
      const lvl1 = path.join(root, e.name);
      if (hasDevcortex(lvl1)) { add(lvl1); continue; }
      let sub;
      try { sub = fs.readdirSync(lvl1, { withFileTypes: true }); } catch { continue; }
      for (const s of sub.slice(0, 100)) {
        if (!s.isDirectory()) continue;
        const lvl2 = path.join(lvl1, s.name);
        if (hasDevcortex(lvl2)) add(lvl2);
      }
    }
  }

  return [...byKey.values()];
}

function hasDevcortex(projectRoot) {
  try { return fs.existsSync(path.join(projectRoot, '.devcortex', 'devcortex.json')); } catch { return false; }
}

function real(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

/**
 * Is this project in an actively-running state? (used for the live tab dot)
 * @param {object} snap - a collectState snapshot
 * @returns {boolean}
 */
function isActiveSnapshot(snap) {
  const running = ['executing', 'planning', 'discussing', 'reviewing', 'verifying'];
  if (snap.phases && running.includes(String(snap.phases.status))) return true;
  // A standalone new-task pipeline drives task.status, not phases.status — a
  // session grinding on a task must still light the live dot.
  if (snap.tasks && Array.isArray(snap.tasks.active) &&
      snap.tasks.active.some(t => running.includes(String(t.status)))) return true;
  if (snap.auto && snap.auto.active) return true;
  if (snap.lock && snap.lock.active && !snap.lock.stale) return true;
  return false;
}

/**
 * Collect a multi-project snapshot for the global (tabbed) dashboard.
 * Each project gets a full state snapshot (ledger panel skipped for speed),
 * plus a lightweight summary used to render and sort the tab strip.
 * @param {object} [opts]
 * @param {number} [opts.limit] - max projects (default 24)
 * @returns {{ projects: Array, snapshots: Object<string,object> }}
 */
function collectAllProjects(opts = {}) {
  const limit = opts.limit || 24;
  const roots = discoverProjects(opts);

  const items = [];
  for (const projectRoot of roots) {
    const devcortexDir = path.join(projectRoot, '.devcortex');
    const snap = safeRead(() => collectState(devcortexDir, { skipLedger: true }), null);
    if (!snap) continue;
    let mtime = 0;
    try { mtime = fs.statSync(path.join(devcortexDir, 'devcortex.json')).mtimeMs; } catch { /* */ }
    items.push({ projectRoot, snap, mtime, active: isActiveSnapshot(snap) });
  }

  // Sort: active first, then most-recently-touched.
  items.sort((a, b) => (b.active - a.active) || (b.mtime - a.mtime));
  const top = items.slice(0, limit);

  const snapshots = {};
  const projects = top.map(it => {
    snapshots[it.projectRoot] = it.snap;
    return {
      path: it.projectRoot,
      name: it.snap.project?.name || path.basename(it.projectRoot),
      status: it.snap.phases?.status || 'unknown',
      phaseCurrent: it.snap.phases?.current || 0,
      phaseTotal: it.snap.phases?.total || 0,
      cost: it.snap.cost?.spent || 0,
      budgetPct: it.snap.cost?.pctUsed || 0,
      budgetStatus: it.snap.cost?.status || 'ok',
      stuck: !!(it.snap.stuck && it.snap.stuck.detected),
      awaitingInput: !!it.snap.checkpoint,
      activeAgent: it.snap.activeAgent ? it.snap.activeAgent.agent : null,
      milestone: it.snap.milestone?.current || null,
      active: it.active
    };
  });

  return { projects, snapshots };
}

module.exports = { collectState, discoverProjects, collectAllProjects, isActiveSnapshot, collectLedger };
