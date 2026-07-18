'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { resolveModel, modelAlias, agentToolRef } = require('../bin/lib/agents.cjs');
const { PROFILES } = require('../bin/lib/config.cjs');

// ─── modelAlias ───────────────────────────────────────────────────────────

test('modelAlias maps current model ids to Agent-tool aliases', () => {
  assert.strictEqual(modelAlias('claude-opus-4-8'), 'opus');
  assert.strictEqual(modelAlias('claude-sonnet-5'), 'sonnet');
  assert.strictEqual(modelAlias('claude-haiku-4-5-20251001'), 'haiku');
  assert.strictEqual(modelAlias('claude-fable-5'), 'fable');
});

test('modelAlias matches on substring (revision-agnostic)', () => {
  assert.strictEqual(modelAlias('claude-opus-4-20250101'), 'opus');
  assert.strictEqual(modelAlias('OPUS'), 'opus');
  assert.strictEqual(modelAlias('some-sonnet-thing'), 'sonnet');
});

test('modelAlias returns null for inherit / unknown / empty', () => {
  assert.strictEqual(modelAlias('inherit'), null);
  assert.strictEqual(modelAlias('gpt-4'), null);
  assert.strictEqual(modelAlias(''), null);
  assert.strictEqual(modelAlias(null), null);
  assert.strictEqual(modelAlias(undefined), null);
  assert.strictEqual(modelAlias(42), null);
});

// ─── agentToolRef ───────────────────────────────────────────────────────────

test('agentToolRef includes model alias when known', () => {
  assert.strictEqual(
    agentToolRef('devcortex-executor', 'claude-opus-4-8'),
    'subagent_type: "devcortex-executor", model: "opus"'
  );
  assert.strictEqual(
    agentToolRef('devcortex-verifier', 'claude-haiku-4-5-20251001'),
    'subagent_type: "devcortex-verifier", model: "haiku"'
  );
});

test('agentToolRef omits model when alias is unknown/inherit', () => {
  assert.strictEqual(
    agentToolRef('devcortex-planner', 'inherit'),
    'subagent_type: "devcortex-planner"'
  );
  assert.strictEqual(
    agentToolRef('devcortex-planner', null),
    'subagent_type: "devcortex-planner"'
  );
});

// ─── resolveModel priority ────────────────────────────────────────────────

test('resolveModel returns inherit when no config', () => {
  assert.strictEqual(resolveModel('executor', null), 'inherit');
  assert.strictEqual(resolveModel('executor', {}), 'inherit');
});

test('resolveModel honors per-agent override above everything', () => {
  const cfg = { agents: { profile: 'max', model: 'claude-sonnet-5', models: { executor: 'claude-fable-5' } } };
  assert.strictEqual(resolveModel('executor', cfg), 'claude-fable-5');
});

test('resolveModel falls back to global default when no profile matches', () => {
  const cfg = { agents: { model: 'claude-sonnet-5', models: {} } };
  assert.strictEqual(resolveModel('executor', cfg), 'claude-sonnet-5');
});

// ─── profile-level `default` field ──────────────────────────────────────────

test('resolveModel uses profile.default for agents not named in models', () => {
  const cfg = { agents: { profile: 'budget', models: {} } };
  // budget default is sonnet; researcher is not overridden → default
  assert.strictEqual(resolveModel('researcher', cfg), 'claude-sonnet-5');
});

test('profile.default takes precedence over the global default', () => {
  const cfg = { agents: { profile: 'max', model: 'claude-sonnet-5', models: {} } };
  // max.default is opus, must win over the sonnet global default
  assert.strictEqual(resolveModel('researcher', cfg), 'claude-opus-4-8');
});

test('custom profile default field is honored', () => {
  const cfg = {
    agents: {
      profile: 'mine',
      profiles: { mine: { default: 'claude-fable-5', models: { executor: 'claude-opus-4-8' } } }
    }
  };
  assert.strictEqual(resolveModel('executor', cfg), 'claude-opus-4-8');
  assert.strictEqual(resolveModel('planner', cfg), 'claude-fable-5');
});

// ─── the 4 built-in profiles ─────────────────────────────────────────────

function withProfile(name) {
  return { agents: { profile: name, models: {} } };
}

test('max profile: every stage on opus', () => {
  const cfg = withProfile('max');
  for (const agent of ['executor', 'planner', 'reviewer', 'verifier', 'mapper', 'researcher']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-opus-4-8', `agent ${agent}`);
  }
});

test('quality profile is the legacy no-override default → inherits session model', () => {
  // `quality` is written into every project by state-defaults/state-migration.
  // It must NOT force a model, or existing projects flip to all-Opus the moment
  // routing enforcement lands. Routing is opt-in (pick `max` for all-Opus).
  const cfg = withProfile('quality'); // agents.model defaults to inherit-absent here
  for (const agent of ['executor', 'planner', 'verifier', 'mapper']) {
    assert.strictEqual(resolveModel(agent, cfg), 'inherit', `agent ${agent}`);
  }
});

test('balanced profile: opus for code/plan/review, cheaper elsewhere', () => {
  const cfg = withProfile('balanced');
  // opus (inherit the default)
  for (const agent of ['planner', 'executor', 'debugger', 'reviewer', 'spec-reviewer', 'roadmap-architect']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-opus-4-8', `agent ${agent}`);
  }
  // sonnet
  for (const agent of ['researcher', 'requirements-generator', 'test-generator', 'synthesizer', 'plan-checker']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-sonnet-5', `agent ${agent}`);
  }
  // haiku
  for (const agent of ['verifier', 'mapper']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-haiku-4-5-20251001', `agent ${agent}`);
  }
});

test('budget profile: only code on opus, rest cheap', () => {
  const cfg = withProfile('budget');
  for (const agent of ['executor', 'planner']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-opus-4-8', `agent ${agent}`);
  }
  for (const agent of ['verifier', 'mapper', 'plan-checker']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-haiku-4-5-20251001', `agent ${agent}`);
  }
  // everything else defaults to sonnet
  for (const agent of ['researcher', 'reviewer', 'synthesizer', 'debugger']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-sonnet-5', `agent ${agent}`);
  }
});

test('draft profile: all sonnet, haiku for verify/map', () => {
  const cfg = withProfile('draft');
  for (const agent of ['executor', 'planner', 'researcher', 'reviewer']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-sonnet-5', `agent ${agent}`);
  }
  for (const agent of ['verifier', 'mapper']) {
    assert.strictEqual(resolveModel(agent, cfg), 'claude-haiku-4-5-20251001', `agent ${agent}`);
  }
});

test('the 4 selectable profiles are defined with a default', () => {
  for (const name of ['max', 'balanced', 'budget', 'draft']) {
    assert.ok(PROFILES[name], `profile ${name} missing`);
    assert.ok(PROFILES[name].default, `profile ${name} missing default`);
    assert.ok(PROFILES[name].description, `profile ${name} missing description`);
    assert.strictEqual(typeof PROFILES[name].models, 'object');
  }
});

test('legacy quality profile exists but carries NO default (inherit)', () => {
  assert.ok(PROFILES.quality, 'quality profile missing');
  assert.ok(!PROFILES.quality.default, 'quality must not force a model');
  assert.strictEqual(typeof PROFILES.quality.models, 'object');
  assert.strictEqual(Object.keys(PROFILES.quality.models).length, 0);
});

// ─── end-to-end: routing produces a usable Agent-tool ref ────────────────────

test('resolveModel + agentToolRef produce a real spawn ref for balanced verifier', () => {
  const cfg = withProfile('balanced');
  const ref = agentToolRef('devcortex-verifier', resolveModel('verifier', cfg));
  assert.strictEqual(ref, 'subagent_type: "devcortex-verifier", model: "haiku"');
});
