'use strict';

// ledger.cjs — cross-session activity ledger, scoped by project path + task.
//
// Records what every subagent did (which step, which files, a short summary,
// token cost, outcome) so a fresh Claude Code session can answer "where does
// this task resume and what was already done" without re-reading every
// artifact. Stores POINTERS and SUMMARIES, never full transcripts — the heavy
// content stays in the .md artifacts on disk.
//
// Two backends, auto-selected to preserve devcortex's zero-dependency promise:
//   - 'sqlite' : Node's built-in node:sqlite (Node >= ~23.4 unflagged, or 22.5+
//                with --experimental-sqlite). Indexed, WAL — safe for parallel
//                tasks writing concurrently.
//   - 'jsonl'  : append-only ~/.devcortex/ledger.jsonl with a bounded reverse scan.
//                Used when node:sqlite is unavailable (older / flagged Node).
//
// The rest of the codebase calls ledger.record() / ledger.resume() and never
// cares which backend is live.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SCHEMA_VERSION = 1;
const JSONL_SCAN_LIMIT = 5000; // max lines scanned from end in fallback resume()

/**
 * Default ledger location — global so one store spans every project.
 * Override with DEVCORTEX_LEDGER_DIR (mainly for tests).
 * @returns {string} directory that holds ledger.db / ledger.jsonl
 */
function ledgerDir() {
  return process.env.DEVCORTEX_LEDGER_DIR || path.join(os.homedir(), '.devcortex');
}

/**
 * Attempt to load node:sqlite, suppressing only its ExperimentalWarning.
 * @returns {object|null} the node:sqlite module, or null if unavailable
 */
function loadSqlite() {
  if (process.env.DEVCORTEX_LEDGER_BACKEND === 'jsonl') return null;
  const origEmit = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const text = typeof warning === 'string' ? warning : (warning && warning.message) || '';
    const type = (rest[0] && rest[0].type) || rest[0] || (warning && warning.name);
    if (String(type).includes('Experimental') && /sqlite/i.test(text)) return;
    return origEmit.call(process, warning, ...rest);
  };
  try {
    return require('node:sqlite');
  } catch {
    return null; // not present, or present-but-flagged (require throws without flag)
  } finally {
    process.emitWarning = origEmit;
  }
}

/**
 * Normalize a project path to a stable absolute key.
 * @param {string} p
 * @returns {string}
 */
function projectKey(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p || process.cwd()); }
}

/**
 * Turn a free-form user query into a safe FTS5 MATCH expression: each token is
 * double-quoted (so punctuation can't inject FTS syntax) and given a prefix `*`
 * so partial words match. Tokens are implicitly AND-ed.
 * @param {string} q
 * @returns {string}
 */
function ftsMatchExpr(q) {
  const tokens = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return '""';
  return tokens.map(t => `"${t.replace(/"/g, '')}"*`).join(' ');
}

// ---------------------------------------------------------------------------
// SQLite backend
// ---------------------------------------------------------------------------

class SqliteLedger {
  constructor(sqlite, dir) {
    this.backend = 'sqlite';
    fs.mkdirSync(dir, { recursive: true });
    this.location = path.join(dir, 'ledger.db');
    this.db = new sqlite.DatabaseSync(this.location);
    // WAL + busy_timeout: lets parallel task processes write concurrently
    // without the "everyone rewrites one JSON file" contention.
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this._migrate();
  }

  _migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS activity (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        project     TEXT NOT NULL,
        task        INTEGER,
        phase       TEXT,
        agent       TEXT,
        step        TEXT,
        action      TEXT,
        files       TEXT,          -- JSON array of paths
        summary     TEXT,
        tokens_in   INTEGER DEFAULT 0,
        tokens_out  INTEGER DEFAULT 0,
        status      TEXT,
        ts          TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_project_task ON activity(project, task);
      CREATE TABLE IF NOT EXISTS artifacts (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        project     TEXT NOT NULL,
        task        INTEGER,
        kind        TEXT,          -- research | plan | summary | verification | context
        path        TEXT,
        digest      TEXT,
        ts          TEXT NOT NULL,
        UNIQUE(project, task, kind, path)
      );
    `);
    this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)')
      .run('schema_version', String(SCHEMA_VERSION));
    this._setupFts();
  }

  // Full-text index over the human-readable activity columns. FTS5 may not be
  // compiled into the bundled SQLite; if the DDL throws we set hasFts=false and
  // search() transparently falls back to LIKE. External-content table + insert
  // trigger keep the index in sync going forward; a one-time rebuild backfills
  // rows that predate the index.
  _setupFts() {
    this.hasFts = false;
    try {
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS activity_fts USING fts5(
        summary, action, step, content='activity', content_rowid='id');`);
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS activity_fts_ai AFTER INSERT ON activity BEGIN
        INSERT INTO activity_fts(rowid, summary, action, step)
        VALUES (new.id, new.summary, new.action, new.step);
      END;`);
      const aCount = this.db.prepare('SELECT COUNT(*) AS n FROM activity').get().n;
      const fCount = this.db.prepare('SELECT COUNT(*) AS n FROM activity_fts').get().n;
      if (fCount !== aCount) this.db.exec(`INSERT INTO activity_fts(activity_fts) VALUES('rebuild');`);
      this.hasFts = true;
    } catch { this.hasFts = false; }
  }

  record(e) {
    this.db.prepare(`INSERT INTO activity
      (project, task, phase, agent, step, action, files, summary, tokens_in, tokens_out, status, ts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      projectKey(e.projectPath), e.task ?? null, e.phase ?? null, e.agent ?? null,
      e.step ?? null, e.action ?? null,
      JSON.stringify(e.files || []), e.summary ?? null,
      e.tokensIn || 0, e.tokensOut || 0, e.status ?? null,
      e.ts || new Date().toISOString()
    );
  }

  recordArtifact(a) {
    this.db.prepare(`INSERT OR REPLACE INTO artifacts
      (project, task, kind, path, digest, ts) VALUES (?, ?, ?, ?, ?, ?)`).run(
      projectKey(a.projectPath), a.task ?? null, a.kind ?? null,
      a.path ?? null, a.digest ?? null, a.ts || new Date().toISOString()
    );
  }

  timeline(projectPath, task) {
    return this.db.prepare(
      `SELECT * FROM activity WHERE project = ? AND task IS ? ORDER BY id ASC`
    ).all(projectKey(projectPath), task ?? null).map(rowToEvent);
  }

  artifacts(projectPath, task) {
    return this.db.prepare(
      `SELECT kind, path, digest, ts FROM artifacts WHERE project = ? AND task IS ? ORDER BY id ASC`
    ).all(projectKey(projectPath), task ?? null);
  }

  activeTasks(projectPath) {
    return this.db.prepare(
      `SELECT DISTINCT task FROM activity WHERE project = ? AND task IS NOT NULL ORDER BY task ASC`
    ).all(projectKey(projectPath)).map(r => r.task);
  }

  recent(projectPath, limit = 20) {
    const lim = Math.max(1, Math.min(500, (limit | 0) || 20));
    const rows = projectPath
      ? this.db.prepare(`SELECT * FROM activity WHERE project = ? ORDER BY id DESC LIMIT ?`).all(projectKey(projectPath), lim)
      : this.db.prepare(`SELECT * FROM activity ORDER BY id DESC LIMIT ?`).all(lim);
    return rows.map(rowToEvent);
  }

  search(query, opts = {}) {
    const q = String(query || '').trim();
    if (!q) return [];
    const lim = Math.max(1, Math.min(200, (opts.limit | 0) || 20));
    const key = opts.projectPath ? projectKey(opts.projectPath) : null;

    if (this.hasFts && opts.fts !== false) {
      try {
        const sql = key
          ? `SELECT a.* FROM activity_fts f JOIN activity a ON a.id = f.rowid
             WHERE activity_fts MATCH ? AND a.project = ? ORDER BY a.id DESC LIMIT ?`
          : `SELECT a.* FROM activity_fts f JOIN activity a ON a.id = f.rowid
             WHERE activity_fts MATCH ? ORDER BY a.id DESC LIMIT ?`;
        const m = ftsMatchExpr(q);
        const rows = key ? this.db.prepare(sql).all(m, key, lim) : this.db.prepare(sql).all(m, lim);
        return rows.map(rowToEvent);
      } catch { /* fall through to LIKE */ }
    }

    const like = '%' + q.replace(/[%_\\]/g, m => '\\' + m) + '%';
    const cond = `(summary LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR step LIKE ? ESCAPE '\\')`;
    const sql = key
      ? `SELECT * FROM activity WHERE project = ? AND ${cond} ORDER BY id DESC LIMIT ?`
      : `SELECT * FROM activity WHERE ${cond} ORDER BY id DESC LIMIT ?`;
    const rows = key
      ? this.db.prepare(sql).all(key, like, like, like, lim)
      : this.db.prepare(sql).all(like, like, like, lim);
    return rows.map(rowToEvent);
  }

  projects() {
    return this.db.prepare(
      `SELECT project, COUNT(*) AS events, COUNT(DISTINCT task) AS tasks, MAX(ts) AS last
       FROM activity GROUP BY project ORDER BY last DESC`
    ).all();
  }

  counts() {
    return {
      activity: this.db.prepare('SELECT COUNT(*) AS n FROM activity').get().n,
      artifacts: this.db.prepare('SELECT COUNT(*) AS n FROM artifacts').get().n,
      projects: this.db.prepare('SELECT COUNT(DISTINCT project) AS n FROM activity').get().n
    };
  }

  rawQuery(sql) {
    if (!/^\s*select\b/i.test(sql)) throw new Error('Only read-only SELECT queries are allowed.');
    return this.db.prepare(sql).all();
  }

  close() { try { this.db.close(); } catch { /* ignore */ } }
}

// ---------------------------------------------------------------------------
// JSONL fallback backend (append-only, bounded reverse scan)
// ---------------------------------------------------------------------------

class JsonlLedger {
  constructor(dir) {
    this.backend = 'jsonl';
    fs.mkdirSync(dir, { recursive: true });
    this.activityPath = path.join(dir, 'ledger.jsonl');
    this.artifactPath = path.join(dir, 'ledger-artifacts.jsonl');
    this.location = this.activityPath;
  }

  record(e) {
    const row = {
      project: projectKey(e.projectPath), task: e.task ?? null, phase: e.phase ?? null,
      agent: e.agent ?? null, step: e.step ?? null, action: e.action ?? null,
      files: e.files || [], summary: e.summary ?? null,
      tokens_in: e.tokensIn || 0, tokens_out: e.tokensOut || 0,
      status: e.status ?? null, ts: e.ts || new Date().toISOString()
    };
    try { fs.appendFileSync(this.activityPath, JSON.stringify(row) + '\n', 'utf8'); } catch { /* non-fatal */ }
  }

  recordArtifact(a) {
    const row = {
      project: projectKey(a.projectPath), task: a.task ?? null, kind: a.kind ?? null,
      path: a.path ?? null, digest: a.digest ?? null, ts: a.ts || new Date().toISOString()
    };
    try { fs.appendFileSync(this.artifactPath, JSON.stringify(row) + '\n', 'utf8'); } catch { /* non-fatal */ }
  }

  _scan(file, predicate) {
    if (!fs.existsSync(file)) return [];
    let lines;
    try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { return []; }
    if (lines.length > JSONL_SCAN_LIMIT) lines = lines.slice(-JSONL_SCAN_LIMIT);
    const out = [];
    for (const line of lines) {
      if (!line) continue;
      try { const row = JSON.parse(line); if (predicate(row)) out.push(row); } catch { /* skip */ }
    }
    return out;
  }

  timeline(projectPath, task) {
    const key = projectKey(projectPath);
    return this._scan(this.activityPath, r => r.project === key && (r.task ?? null) === (task ?? null))
      .map(rowToEvent);
  }

  artifacts(projectPath, task) {
    const key = projectKey(projectPath);
    const seen = new Map();
    for (const r of this._scan(this.artifactPath, r => r.project === key && (r.task ?? null) === (task ?? null))) {
      seen.set(`${r.kind}:${r.path}`, { kind: r.kind, path: r.path, digest: r.digest, ts: r.ts });
    }
    return [...seen.values()];
  }

  activeTasks(projectPath) {
    const key = projectKey(projectPath);
    const set = new Set();
    for (const r of this._scan(this.activityPath, r => r.project === key && r.task != null)) set.add(r.task);
    return [...set].sort((a, b) => a - b);
  }

  recent(projectPath, limit = 20) {
    const key = projectPath ? projectKey(projectPath) : null;
    const rows = this._scan(this.activityPath, r => !key || r.project === key).map(rowToEvent);
    return rows.slice(-Math.max(1, Math.min(500, (limit | 0) || 20))).reverse();
  }

  search(query, opts = {}) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const lim = Math.max(1, Math.min(200, (opts.limit | 0) || 20));
    const key = opts.projectPath ? projectKey(opts.projectPath) : null;
    const terms = q.split(/\s+/).filter(Boolean);
    const rows = this._scan(this.activityPath, r => {
      if (key && r.project !== key) return false;
      const hay = `${r.summary || ''} ${r.action || ''} ${r.step || ''}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    }).map(rowToEvent);
    return rows.slice(-lim).reverse();
  }

  projects() {
    const m = new Map();
    for (const r of this._scan(this.activityPath, () => true)) {
      const e = m.get(r.project) || { project: r.project, events: 0, _tasks: new Set(), last: '' };
      e.events++; if (r.task != null) e._tasks.add(r.task);
      if ((r.ts || '') > e.last) e.last = r.ts;
      m.set(r.project, e);
    }
    return [...m.values()]
      .map(e => ({ project: e.project, events: e.events, tasks: e._tasks.size, last: e.last }))
      .sort((a, b) => (b.last || '').localeCompare(a.last || ''));
  }

  counts() {
    const acts = this._scan(this.activityPath, () => true);
    const arts = this._scan(this.artifactPath, () => true);
    return { activity: acts.length, artifacts: arts.length, projects: new Set(acts.map(r => r.project)).size };
  }

  rawQuery() {
    throw new Error('Raw SQL is only available with the sqlite backend (current backend is the JSONL fallback).');
  }

  close() { /* nothing to close */ }
}

function rowToEvent(r) {
  return {
    id: r.id, project: r.project, task: r.task, phase: r.phase, agent: r.agent,
    step: r.step, action: r.action,
    files: Array.isArray(r.files) ? r.files : (() => { try { return JSON.parse(r.files || '[]'); } catch { return []; } })(),
    summary: r.summary, tokensIn: r.tokens_in, tokensOut: r.tokens_out, status: r.status, ts: r.ts
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Open the activity ledger. Never throws — on any failure returns a no-op
 * ledger so recording is always safe to call (ledger is an optimization,
 * never a hard dependency of the pipeline).
 * @param {object} [opts] - { dir }
 * @returns {object} ledger instance
 */
function openLedger(opts = {}) {
  const dir = opts.dir || ledgerDir();
  try {
    const sqlite = loadSqlite();
    if (sqlite) return new SqliteLedger(sqlite, dir);
    return new JsonlLedger(dir);
  } catch {
    return new JsonlLedger(dir);
  }
}

/**
 * Build a compact, session-resumable digest for a task.
 * This is what a fresh session reads INSTEAD of re-scanning every artifact.
 * @param {object} ledger - instance from openLedger()
 * @param {string} projectPath
 * @param {number|null} task
 * @returns {{ task: number|null, lastStep: string|null, lastAgent: string|null,
 *   steps: string[], filesTouched: string[], failures: object[],
 *   artifacts: object[], events: number, tokens: {in:number,out:number} }}
 */
function resume(ledger, projectPath, task) {
  const events = ledger.timeline(projectPath, task);
  const steps = [];
  const filesTouched = new Set();
  const failures = [];
  let tokIn = 0, tokOut = 0;
  let lastStep = null, lastAgent = null;

  for (const e of events) {
    if (e.step && steps[steps.length - 1] !== e.step) steps.push(e.step);
    if (e.step) lastStep = e.step;
    if (e.agent) lastAgent = e.agent;
    for (const f of e.files || []) filesTouched.add(f);
    tokIn += e.tokensIn || 0; tokOut += e.tokensOut || 0;
    if (e.status && /fail|error|stuck/i.test(e.status)) {
      failures.push({ step: e.step, agent: e.agent, summary: e.summary, ts: e.ts });
    }
  }

  return {
    task: task ?? null,
    lastStep, lastAgent,
    steps,
    filesTouched: [...filesTouched],
    failures,
    artifacts: ledger.artifacts(projectPath, task),
    events: events.length,
    tokens: { in: tokIn, out: tokOut }
  };
}

/**
 * Render a resume() digest as a compact markdown block for prompt injection.
 * @param {object} digest - output of resume()
 * @returns {string}
 */
function renderDigest(digest) {
  if (!digest || digest.events === 0) return '';
  const lines = [`## Task #${digest.task ?? '?'} — Resume Digest`];
  lines.push(`- Last step reached: **${digest.lastStep || 'none'}**${digest.lastAgent ? ` (${digest.lastAgent})` : ''}`);
  if (digest.steps.length) lines.push(`- Steps done: ${digest.steps.join(' → ')}`);
  if (digest.filesTouched.length) {
    const shown = digest.filesTouched.slice(0, 25);
    lines.push(`- Files touched (${digest.filesTouched.length}): ${shown.join(', ')}${digest.filesTouched.length > shown.length ? ' …' : ''}`);
  }
  if (digest.artifacts.length) {
    lines.push(`- Artifacts: ${digest.artifacts.map(a => a.kind).join(', ')}`);
  }
  if (digest.failures.length) {
    lines.push(`- ⚠ Open failures (${digest.failures.length}):`);
    for (const f of digest.failures.slice(-5)) lines.push(`    - [${f.step || '?'}] ${f.summary || 'failed'}`);
  }
  lines.push(`- Activity events: ${digest.events} | tokens ~${digest.tokens.in + digest.tokens.out}`);
  return lines.join('\n');
}

module.exports = { openLedger, resume, renderDigest, projectKey, ledgerDir, SCHEMA_VERSION };
