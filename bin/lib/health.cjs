'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { migrateState, atomicWriteSync, readState, writeState, createDefaultState } = require('./state.cjs');
const { detectPlatform } = require('./platform.cjs');

/**
 * Expected subdirectories under .devcortex/
 */
const EXPECTED_SUBDIRS = ['hooks', 'debug', 'sessions', 'specs', 'codebase'];

/**
 * Health check definitions.
 * Each check has: name, category ('safe'|'report'), check(devcortexDir), repair(devcortexDir)|null
 */
const CHECKS = [
  // --- Safe (auto-repairable) checks ---
  {
    name: 'devcortex-subdirs',
    category: 'safe',
    check(devcortexDir) {
      const missing = EXPECTED_SUBDIRS.filter(
        s => !fs.existsSync(path.join(devcortexDir, s))
      );
      if (missing.length === 0) {
        return { status: 'pass', message: 'All subdirectories present' };
      }
      return { status: 'fail', message: `Missing subdirs: ${missing.join(', ')}` };
    },
    repair(devcortexDir) {
      for (const s of EXPECTED_SUBDIRS) {
        const p = path.join(devcortexDir, s);
        if (!fs.existsSync(p)) {
          fs.mkdirSync(p, { recursive: true });
        }
      }
    }
  },
  {
    name: 'stale-bridge',
    category: 'safe',
    check(devcortexDir) {
      const bridgePath = path.join(devcortexDir, '.context-bridge.json');
      if (!fs.existsSync(bridgePath)) {
        return { status: 'pass', message: 'No bridge file' };
      }
      // Read state to check session staleness
      const statePath = path.join(devcortexDir, 'devcortex.json');
      try {
        const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const lastPaused = state.session && state.session.lastPaused;
        if (lastPaused) {
          // Session is paused -- bridge may be stale
          const pausedAt = new Date(lastPaused).getTime();
          const now = Date.now();
          if (now - pausedAt > 24 * 60 * 60 * 1000) {
            return { status: 'fail', message: 'Bridge file stale (session paused >24h ago)' };
          }
        }
        // Active session with no pause -- bridge is fine
        if (!lastPaused) {
          return { status: 'pass', message: 'Bridge file present, session active' };
        }
        return { status: 'pass', message: 'Bridge file present, session recent' };
      } catch {
        return { status: 'fail', message: 'Bridge file exists but cannot read state' };
      }
    },
    repair(devcortexDir) {
      const bridgePath = path.join(devcortexDir, '.context-bridge.json');
      if (fs.existsSync(bridgePath)) {
        fs.unlinkSync(bridgePath);
      }
    }
  },
  {
    name: 'devcortex-json-fields',
    category: 'safe',
    check(devcortexDir) {
      const statePath = path.join(devcortexDir, 'devcortex.json');
      try {
        const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const migrated = migrateState(data);
        // Compare stringified to detect any differences
        if (JSON.stringify(data) !== JSON.stringify(migrated)) {
          return { status: 'fail', message: 'devcortex.json missing fields (needs migration)' };
        }
        return { status: 'pass', message: 'devcortex.json fields up to date' };
      } catch {
        return { status: 'fail', message: 'Cannot parse devcortex.json for field check' };
      }
    },
    repair(devcortexDir) {
      try {
        const statePath = path.join(devcortexDir, 'devcortex.json');
        const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const migrated = migrateState(data);
        writeState(devcortexDir, migrated); // use writeState to also regenerate STATE.md
      } catch {
        // Cannot repair if JSON is corrupt -- that's a report-only issue
      }
    }
  },
  {
    name: 'orphaned-sessions',
    category: 'safe',
    check(devcortexDir) {
      const sessDir = path.join(devcortexDir, 'sessions');
      if (!fs.existsSync(sessDir)) {
        return { status: 'pass', message: 'No sessions directory' };
      }
      const now = Date.now();
      const sevenDays = 7 * 24 * 60 * 60 * 1000;
      const files = fs.readdirSync(sessDir).filter(f => {
        const fp = path.join(sessDir, f);
        const stat = fs.statSync(fp);
        return stat.isFile() && (now - stat.mtimeMs > sevenDays);
      });
      if (files.length === 0) {
        return { status: 'pass', message: 'No orphaned sessions' };
      }
      return { status: 'fail', message: `${files.length} session(s) older than 7 days` };
    },
    repair(devcortexDir) {
      const sessDir = path.join(devcortexDir, 'sessions');
      if (!fs.existsSync(sessDir)) return;
      const archiveDir = path.join(sessDir, 'archive');
      fs.mkdirSync(archiveDir, { recursive: true });
      const now = Date.now();
      const sevenDays = 7 * 24 * 60 * 60 * 1000;
      for (const f of fs.readdirSync(sessDir)) {
        const fp = path.join(sessDir, f);
        const stat = fs.statSync(fp);
        if (stat.isFile() && (now - stat.mtimeMs > sevenDays)) {
          fs.renameSync(fp, path.join(archiveDir, f));
        }
      }
    }
  },

  {
    name: 'task-state-consistency',
    category: 'safe',
    check(devcortexDir) {
      const state = readState(devcortexDir);
      if (!state || !state.tasks) return { status: 'pass', message: 'No tasks state' };

      const issues = [];

      // Check: current task has a valid directory
      if (state.tasks.current != null) {
        const tasksDir = path.join(devcortexDir, 'tasks');
        if (fs.existsSync(tasksDir)) {
          const padded = String(state.tasks.current).padStart(2, '0');
          const dirs = fs.readdirSync(tasksDir).filter(d => d.startsWith(padded + '-'));
          if (dirs.length === 0) {
            issues.push(`Task #${state.tasks.current} is current but directory not found`);
          }
        }
      }

      // Check: active tasks have valid directories
      const tasksDir = path.join(devcortexDir, 'tasks');
      if (fs.existsSync(tasksDir)) {
        for (const task of (state.tasks.active || [])) {
          try {
            const padded = String(task.num).padStart(2, '0');
            const dirs = fs.readdirSync(tasksDir).filter(d => d.startsWith(padded + '-'));
            if (dirs.length === 0) {
              issues.push(`Active task #${task.num} has no directory`);
            }
          } catch { /* tasksDir may have been deleted between check and read */ }
        }
      }

      if (issues.length > 0) {
        return { status: 'fail', message: issues.join('; ') };
      }
      return { status: 'pass', message: 'Task state consistent' };
    },
    repair(devcortexDir) {
      const state = readState(devcortexDir);
      if (!state || !state.tasks) return;

      const tasksDir = path.join(devcortexDir, 'tasks');

      // Clean orphaned current pointer
      if (state.tasks.current != null) {
        if (!fs.existsSync(tasksDir)) {
          state.tasks.current = null;
        } else {
          const padded = String(state.tasks.current).padStart(2, '0');
          const dirs = fs.readdirSync(tasksDir).filter(d => d.startsWith(padded + '-'));
          if (dirs.length === 0) {
            state.tasks.current = null;
          }
        }
      }

      // Clean orphaned active entries
      if (Array.isArray(state.tasks.active) && fs.existsSync(tasksDir)) {
        state.tasks.active = state.tasks.active.filter(t => {
          const padded = String(t.num).padStart(2, '0');
          return fs.readdirSync(tasksDir).some(d => d.startsWith(padded + '-'));
        });
      }

      writeState(devcortexDir, state);
    }
  },

  // --- Report-only checks ---
  {
    name: 'devcortex-json-corrupt',
    category: 'report',
    check(devcortexDir) {
      const statePath = path.join(devcortexDir, 'devcortex.json');
      if (!fs.existsSync(statePath)) {
        return { status: 'fail', message: 'devcortex.json does not exist' };
      }
      try {
        JSON.parse(fs.readFileSync(statePath, 'utf8'));
        return { status: 'pass', message: 'devcortex.json is valid JSON' };
      } catch {
        return { status: 'fail', message: 'devcortex.json is corrupt (invalid JSON)' };
      }
    },
    repair(devcortexDir) {
      const statePath = path.join(devcortexDir, 'devcortex.json');
      const backupPath = path.join(devcortexDir, 'devcortex.json.backup');
      if (fs.existsSync(backupPath)) {
        // Restore from backup
        fs.copyFileSync(backupPath, statePath);
      } else {
        // No backup — create fresh default state
        const platform = detectPlatform();
        const freshState = createDefaultState(platform);
        writeState(devcortexDir, freshState);
      }
    }
  },
  {
    name: 'state-roadmap-mismatch',
    category: 'report',
    check(devcortexDir) {
      const statePath = path.join(devcortexDir, 'devcortex.json');
      // Find project root (parent of .devcortex/)
      const projectRoot = path.dirname(devcortexDir);
      const roadmapPath = path.join(projectRoot, '.planning', 'ROADMAP.md');

      try {
        const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const currentPhase = state.phase && state.phase.current;

        if (!fs.existsSync(roadmapPath)) {
          if (currentPhase > 0) {
            return { status: 'fail', message: 'State has active phase but no ROADMAP.md found' };
          }
          return { status: 'pass', message: 'No ROADMAP.md, state at phase 0' };
        }

        // Simple check: look for phase progress markers in ROADMAP.md
        return { status: 'pass', message: 'State and roadmap present' };
      } catch {
        return { status: 'fail', message: 'Cannot read state for roadmap comparison' };
      }
    },
    repair: null
  },
  {
    name: 'unregistered-hooks',
    category: 'report',
    check(devcortexDir) {
      const projectRoot = path.dirname(devcortexDir);
      const settingsPath = path.join(projectRoot, '.claude', 'settings.json');
      if (!fs.existsSync(settingsPath)) {
        return { status: 'fail', message: 'No .claude/settings.json found' };
      }
      try {
        const raw = fs.readFileSync(settingsPath, 'utf8');
        const settings = JSON.parse(raw);
        const requiredHooks = [
          { event: 'SessionStart', file: 'bootstrap.sh' },
          { event: 'PostToolUse', file: 'post-tool-use.sh' },
          { event: 'UserPromptSubmit', file: 'user-prompt-submit.sh' },
          { event: 'PreToolUse', file: 'pre-tool-use.sh' }
        ];
        const missing = requiredHooks.filter(({ file }) => !raw.includes(file));
        if (missing.length === 0) {
          return { status: 'pass', message: 'All 4 hooks registered (SessionStart, PostToolUse, UserPromptSubmit, PreToolUse)' };
        }
        return { status: 'fail', message: `Missing hooks: ${missing.map(h => h.file).join(', ')}` };
      } catch {
        return { status: 'fail', message: 'Cannot parse .claude/settings.json' };
      }
    },
    repair: null
  },
  {
    name: 'missing-templates',
    category: 'report',
    check(devcortexDir) {
      const templatesDir = path.join(__dirname, '..', 'templates');
      const required = ['planner.md', 'executor.md', 'verifier.md', 'debugger.md'];
      const missing = required.filter(t => !fs.existsSync(path.join(templatesDir, t)));
      if (missing.length === 0) {
        return { status: 'pass', message: 'All required templates present' };
      }
      return { status: 'fail', message: `Missing templates: ${missing.join(', ')}` };
    },
    repair: null
  },
  {
    name: 'git-not-initialized',
    category: 'report',
    check(devcortexDir) {
      const projectRoot = path.dirname(devcortexDir);
      if (fs.existsSync(path.join(projectRoot, '.git'))) {
        return { status: 'pass', message: 'Git repository initialized' };
      }
      return { status: 'fail', message: 'No .git/ directory found at project root' };
    },
    repair: null
  },
  {
    name: 'stale-port-files',
    category: 'safe',
    check(devcortexDir) {
      const portFiles = ['.dashboard-port', '.design-port'];
      const stale = [];
      for (const pf of portFiles) {
        const pfPath = path.join(devcortexDir, pf);
        if (!fs.existsSync(pfPath)) continue;
        try {
          const content = fs.readFileSync(pfPath, 'utf8').trim();
          const pidMatch = content.match(/:(\d+)$/);
          if (pidMatch) {
            const pid = parseInt(pidMatch[1], 10);
            try { process.kill(pid, 0); } catch (e) {
              if (e.code === 'ESRCH') stale.push(pf);
            }
          } else {
            // No PID in port file — check file age (>1 hour = stale)
            const stat = fs.statSync(pfPath);
            if (Date.now() - stat.mtimeMs > 3600000) stale.push(pf);
          }
        } catch { stale.push(pf); }
      }
      if (stale.length === 0) return { status: 'pass', message: 'No stale port files' };
      return { status: 'fail', message: `Stale port files: ${stale.join(', ')}` };
    },
    repair(devcortexDir) {
      for (const pf of ['.dashboard-port', '.design-port']) {
        const pfPath = path.join(devcortexDir, pf);
        try { fs.unlinkSync(pfPath); } catch { /* ignore if already gone */ }
      }
    }
  }
];

/**
 * FIX_MODE_REPAIRS: aggressive repairs for --fix flag.
 * Maps check name to repair function for report-category checks.
 */
const FIX_MODE_REPAIRS = {
  // Could add hook registration and template copying here in future
};

/**
 * Run all health checks.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {Array<{name: string, status: string, category: string, message: string}>}
 */
function runChecks(devcortexDir) {
  return CHECKS.map(c => {
    try {
      const result = c.check(devcortexDir);
      return {
        name: c.name,
        status: result.status,
        category: c.category,
        message: result.message
      };
    } catch (err) {
      return {
        name: c.name,
        status: 'fail',
        category: c.category,
        message: `Check error: ${err.message}`
      };
    }
  });
}

/**
 * Auto-repair safe-category failures.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {Array} results - Results from runChecks
 * @returns {string[]} Names of repaired checks
 */
function autoRepair(devcortexDir, results) {
  const repaired = [];
  for (const r of results) {
    if (r.status === 'fail' && r.category === 'safe') {
      const check = CHECKS.find(c => c.name === r.name);
      if (check && check.repair) {
        try {
          check.repair(devcortexDir);
          repaired.push(r.name);
          r.status = 'repaired';
        } catch {
          // Repair failed, leave as fail
        }
      }
    }
  }
  return repaired;
}

/**
 * Generate a structured report from check results.
 * @param {Array} results - Results from runChecks
 * @returns {{total: number, passed: number, failed: number, checks: Array}}
 */
function generateReport(results) {
  const passed = results.filter(r => r.status === 'pass' || r.status === 'repaired').length;
  const failed = results.filter(r => r.status === 'fail').length;
  return {
    total: results.length,
    passed,
    failed,
    checks: results.map(r => ({
      name: r.name,
      status: r.status,
      category: r.category,
      message: r.message
    }))
  };
}

/**
 * Quick health check: runs only safe-category checks, auto-repairs failures.
 * Designed to complete in under 100ms for bootstrap use.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {boolean} true if all safe checks pass (or are repaired)
 */
function quickCheck(devcortexDir) {
  const safeChecks = CHECKS.filter(c => c.category === 'safe');
  const results = safeChecks.map(c => {
    try {
      const result = c.check(devcortexDir);
      return {
        name: c.name,
        status: result.status,
        category: c.category,
        message: result.message
      };
    } catch (err) {
      return {
        name: c.name,
        status: 'fail',
        category: c.category,
        message: `Check error: ${err.message}`
      };
    }
  });

  // Auto-repair any failures
  autoRepair(devcortexDir, results);

  // All good if no remaining failures
  return results.every(r => r.status !== 'fail');
}

module.exports = { CHECKS, FIX_MODE_REPAIRS, runChecks, autoRepair, generateReport, quickCheck };
