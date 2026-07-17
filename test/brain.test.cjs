'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { slugify, wikilink, serializeFrontmatter, isManaged, writeNote } = require('../bin/lib/brain.cjs');
const { recordDecision, recordEntity, recordPattern } = require('../bin/lib/session-memory.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');

function seedProject(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-brain-'));
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = name; s.project.initialized = true;
  s.phase = { current: 1, total: 2, status: 'executing', phases: [
    { number: 1, name: 'Scaffold', goal: 'set up app', status: 'Complete', requirements: ['REQ-1'] },
    { number: 2, name: 'Auth', goal: 'add login', status: 'Planned', requirements: [] }
  ] };
  writeState(devcortexDir, s);
  return { root, devcortexDir };
}

function writeAdr(devcortexDir, id, title) {
  const dir = path.join(devcortexDir, 'adrs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `ADR-${String(id).padStart(4, '0')}.md`),
    `---\nid: ${id}\ndate: 2026-07-17\nstatus: accepted\nphase: 1\n---\n\n# ${title}\n\nWe will do the thing.\n`);
}

function sync(root, brainDir) {
  const env = { ...process.env, DEVCORTEX_BRAIN_DIR: brainDir };
  return execFileSync('node', [CLI, 'brain', 'sync', '--json'], { cwd: root, encoding: 'utf8', env });
}

// --- unit: brain primitives ----------------------------------------------

test('slugify + wikilink + frontmatter basics', () => {
  assert.strictEqual(slugify('dcv7-import/app'), 'dcv7-import-app');
  assert.strictEqual(wikilink('proj-DEC-1', 'DEC-1: use JWT'), '[[proj-DEC-1|DEC-1: use JWT]]');
  assert.strictEqual(wikilink('Home'), '[[Home]]');
  const fm = serializeFrontmatter({ type: 'decision', id: 'DEC-1', tags: ['a/b', 'c'] });
  assert.match(fm, /^---\n/);
  assert.match(fm, /type: decision/);
  assert.match(fm, /tags: \[a\/b, c\]/);
});

test('writeNote refuses to overwrite an unmanaged file', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-vault-'));
  const rel = 'Notes/mine.md';
  fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true });
  fs.writeFileSync(path.join(vault, rel), '# My own note\nhand-written\n');
  const r = writeNote(vault, rel, { body: 'devcortex tried to write' });
  assert.strictEqual(r.written, false);
  assert.strictEqual(r.skipped, 'unmanaged');
  assert.match(fs.readFileSync(path.join(vault, rel), 'utf8'), /hand-written/);
});

test('writeNote stamps managed_by and can overwrite its own note', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-vault-'));
  const rel = 'Notes/n.md';
  writeNote(vault, rel, { body: 'v1' });
  assert.ok(isManaged(path.join(vault, rel)));
  const r = writeNote(vault, rel, { body: 'v2' });
  assert.strictEqual(r.written, true);
  assert.match(fs.readFileSync(path.join(vault, rel), 'utf8'), /v2/);
});

// --- e2e: brain sync -------------------------------------------------------

test('brain sync renders memory/ADRs/phases into an Obsidian vault', () => {
  const { root, devcortexDir } = seedProject('dcv7-import');
  recordDecision(devcortexDir, { context: 'auth', decision: 'use JWT', rationale: 'stateless', phase: 2 });
  recordEntity(devcortexDir, { name: 'OrderService', type: 'service', location: 'app/Services/OrderService.php', description: 'handles orders' });
  recordPattern(devcortexDir, { pattern: 'controllers stay thin' });
  writeAdr(devcortexDir, 1, 'Extract ImportExport into a module');

  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-brainvault-'));
  const res = JSON.parse(sync(root, brainDir));
  assert.strictEqual(res.action, 'brain-sync');
  assert.strictEqual(res.counts.phases, 2);
  assert.strictEqual(res.counts.decisions, 1);
  assert.strictEqual(res.counts.adrs, 1);
  assert.strictEqual(res.counts.entities, 1);

  // files exist where expected
  const P = 'Projects/dcv7-import';
  assert.ok(fs.existsSync(path.join(brainDir, 'Home.md')));
  assert.ok(fs.existsSync(path.join(brainDir, 'Projects/dcv7-import.md')));
  assert.ok(fs.existsSync(path.join(brainDir, `${P}/Decisions/dcv7-import-DEC-1.md`)));
  assert.ok(fs.existsSync(path.join(brainDir, `${P}/ADRs/dcv7-import-ADR-01.md`)));
  assert.ok(fs.existsSync(path.join(brainDir, `${P}/Phases/dcv7-import-Phase-01.md`)));
  assert.ok(fs.existsSync(path.join(brainDir, `${P}/Entities/dcv7-import-OrderService.md`)));

  // frontmatter + wikilinks present
  const dec = fs.readFileSync(path.join(brainDir, `${P}/Decisions/dcv7-import-DEC-1.md`), 'utf8');
  assert.match(dec, /managed_by: devcortex/);
  assert.match(dec, /type: decision/);
  assert.match(dec, /\[\[dcv7-import-Phase-02\]\]/);        // decision → its phase
  const moc = fs.readFileSync(path.join(brainDir, 'Projects/dcv7-import.md'), 'utf8');
  assert.match(moc, /\[\[dcv7-import-DEC-1\|DEC-1: use JWT\]\]/);
  assert.match(moc, /\[\[dcv7-import-ADR-01/);
  const home = fs.readFileSync(path.join(brainDir, 'Home.md'), 'utf8');
  assert.match(home, /\[\[dcv7-import\]\]/);
});

test('brain journal writes a dated note from ledger activity', () => {
  const ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-jr-ledger-'));
  const { root, devcortexDir } = seedProject('journal-proj');
  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-brainvault-'));

  // seed a ledger event dated on the target day
  const { openLedger } = require('../bin/lib/ledger.cjs');
  const prev = process.env.DEVCORTEX_LEDGER_DIR;
  process.env.DEVCORTEX_LEDGER_DIR = ledgerDir;
  const l = openLedger();
  l.record({ projectPath: root, task: 1, step: 'execute', action: 'write importer', status: 'ok', summary: 'built the thing', ts: '2026-07-17T10:00:00.000Z' });
  l.close();

  const env = { ...process.env, DEVCORTEX_BRAIN_DIR: brainDir, DEVCORTEX_LEDGER_DIR: ledgerDir };
  const out = execFileSync('node', [CLI, 'brain', 'journal', '--date', '2026-07-17', '--json'],
    { cwd: root, encoding: 'utf8', env });
  const res = JSON.parse(out);
  assert.strictEqual(res.action, 'brain-journal');
  assert.strictEqual(res.activity, 1);
  const note = path.join(brainDir, 'Journal/journal-proj-2026-07-17.md');
  assert.ok(fs.existsSync(note));
  const content = fs.readFileSync(note, 'utf8');
  assert.match(content, /type: daily/);
  assert.match(content, /## Activity/);
  assert.match(content, /write importer/);
  assert.match(content, /\[\[journal-proj\|journal-proj\]\]|\[\[journal-proj\]\]/);

  if (prev === undefined) delete process.env.DEVCORTEX_LEDGER_DIR; else process.env.DEVCORTEX_LEDGER_DIR = prev;
});

test('brain sync is idempotent and preserves unmanaged notes', () => {
  const { root, devcortexDir } = seedProject('proj2');
  recordDecision(devcortexDir, { context: 'db', decision: 'use Postgres', rationale: 'jsonb' });
  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-brainvault-'));
  sync(root, brainDir);

  // a hand-written note in the vault must survive a re-sync
  const mine = path.join(brainDir, 'Projects/proj2/Decisions/my-note.md');
  fs.writeFileSync(mine, '# personal\nnot managed\n');

  const res2 = JSON.parse(sync(root, brainDir));
  assert.strictEqual(res2.counts.decisions, 1);
  assert.match(fs.readFileSync(mine, 'utf8'), /not managed/, 'unmanaged note preserved');
});
