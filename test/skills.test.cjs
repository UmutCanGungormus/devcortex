'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { generateStackSkills, cleanStackSkills } = require('../bin/lib/skill-builder.cjs');
const { generateSpecialistAgents } = require('../bin/lib/agent-generator.cjs');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'bd-skill-')); }
const laravel = { stack: { framework: 'Laravel', language: 'PHP' } };

test('generateStackSkills writes a model-triggered SKILL.md with framework guardrails', () => {
  const cwd = tmp();
  const res = generateStackSkills(cwd, laravel);
  assert.deepEqual(res.generated, ['devcortex-laravel']);

  const skillPath = path.join(cwd, '.claude', 'skills', 'devcortex-laravel', 'SKILL.md');
  assert.ok(fs.existsSync(skillPath), 'SKILL.md written in .claude/skills/');
  const content = fs.readFileSync(skillPath, 'utf8');
  assert.match(content, /^---\nname: devcortex-laravel\ndescription: .+/m, 'has skill frontmatter');
  assert.match(content, /Use when writing, editing, reviewing/, 'description is a real trigger');
  assert.match(content, /Anti-patterns/i);
  assert.match(content, /N\+1/, 'embeds real stack-expert knowledge');
  assert.match(content, /Verification rules/i);
});

test('generateStackSkills does not clobber an existing SKILL.md', () => {
  const cwd = tmp();
  generateStackSkills(cwd, laravel);
  const skillPath = path.join(cwd, '.claude', 'skills', 'devcortex-laravel', 'SKILL.md');
  fs.writeFileSync(skillPath, 'CUSTOM EDIT');
  const res = generateStackSkills(cwd, laravel);
  assert.equal(res.skipped, true);
  assert.equal(fs.readFileSync(skillPath, 'utf8'), 'CUSTOM EDIT', 'user edits preserved');
});

test('cleanStackSkills removes generated devcortex- skills', () => {
  const cwd = tmp();
  generateStackSkills(cwd, laravel);
  assert.equal(cleanStackSkills(cwd), 1);
  assert.equal(fs.existsSync(path.join(cwd, '.claude', 'skills', 'devcortex-laravel')), false);
});

test('generateStackSkills is a no-op for an unknown framework', () => {
  assert.deepEqual(generateStackSkills(tmp(), { stack: { framework: 'COBOL-9000' } }).generated, []);
});

test('specialist agents now embed anti-patterns + common bugs', () => {
  const cwd = tmp();
  const res = generateSpecialistAgents(cwd, laravel);
  assert.ok(res.generated.length >= 1, 'at least one specialist generated');
  const file = path.join(cwd, '.claude', 'agents', `${res.generated[0]}.md`);
  const content = fs.readFileSync(file, 'utf8');
  assert.match(content, /Anti-patterns/i, 'agent body carries anti-patterns');
  assert.match(content, /Before declaring done, verify/i, 'agent body carries verification rules');
});
