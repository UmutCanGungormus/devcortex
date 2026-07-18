'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { toGraph, validateGraph, compileForItem, applyProfile } = require('../bin/lib/pipeline-graph.cjs');
const { renderMermaid, renderAsciiTree, buildStepLines } = require('../bin/lib/commands/pipeline.cjs');
const recipes = require('../bin/lib/pipeline-recipes.cjs');

test('toGraph synthesizes a linear graph from legacy perItem', () => {
  const recipe = { perItem: ['new-task', 'auto', 'ship --pr'] };
  const g = toGraph(recipe);
  assert.strictEqual(g.nodes[0].type, 'route');
  const steps = g.nodes.filter(n => n.type === 'step');
  assert.deepStrictEqual(steps.map(s => s.cmd), ['new-task', 'auto', 'ship --pr']);
  // route -> s1 -> s2 -> s3 (linear, unconditional)
  assert.strictEqual(g.edges.length, 3);
  assert.deepStrictEqual(g.edges[0], { from: 'route', to: 's1' });
  assert.ok(g.edges.every(e => e.when === undefined));
  assert.strictEqual(validateGraph(g).valid, true);
});

test('toGraph returns and validates an explicit graph', () => {
  const recipe = recipes.loadRecipe('sentry-triage-graph');
  const g = toGraph(recipe);
  assert.ok(g.nodes.length > 0);
  assert.strictEqual(validateGraph(g).valid, true);
});

test('validateGraph flags unique-id, dangling edge, orphan and terminal problems', () => {
  const dupIds = validateGraph({ nodes: [{ id: 'a', type: 'route' }, { id: 'a', type: 'step', cmd: 'x' }], edges: [] });
  assert.strictEqual(dupIds.valid, false);
  assert.ok(dupIds.errors.some(e => /duplicate node id/.test(e)));

  const dangling = validateGraph({
    nodes: [{ id: 'a', type: 'route' }, { id: 'b', type: 'step', cmd: 'x' }],
    edges: [{ from: 'a', to: 'ghost' }]
  });
  assert.strictEqual(dangling.valid, false);
  assert.ok(dangling.errors.some(e => /unknown 'to' node/.test(e)));
  assert.ok(dangling.errors.some(e => /orphan node 'b'/.test(e)));

  const cycle = validateGraph({
    nodes: [{ id: 'a', type: 'step', cmd: 'x' }, { id: 'b', type: 'step', cmd: 'y' }],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]
  });
  assert.strictEqual(cycle.valid, false);
  assert.ok(cycle.errors.some(e => /no terminal node/.test(e)));
});

test('validateGraph requires branch to have true+false or a default edge', () => {
  const bad = validateGraph({
    nodes: [{ id: 'r', type: 'route' }, { id: 'br', type: 'branch', expr: 'a == 1' }, { id: 's', type: 'step', cmd: 'x' }],
    edges: [{ from: 'r', to: 'br' }, { from: 'br', to: 's', when: true }]
  });
  assert.strictEqual(bad.valid, false);
  assert.ok(bad.errors.some(e => /branch 'br' needs both true and false/.test(e)));

  const good = validateGraph({
    nodes: [{ id: 'r', type: 'route' }, { id: 'br', type: 'branch', expr: 'a == 1' },
      { id: 's1', type: 'step', cmd: 'x' }, { id: 's2', type: 'step', cmd: 'y' }],
    edges: [{ from: 'r', to: 'br' }, { from: 'br', to: 's1', when: true }, { from: 'br', to: 's2', when: false }]
  });
  assert.strictEqual(good.valid, true);
});

test('compileForItem resolves a STATIC item-field branch at compile time', () => {
  const recipe = recipes.loadRecipe('sentry-triage-graph');
  const g = toGraph(recipe);

  const high = compileForItem(g, { id: 'E1', project: 'api', level: 'error' });
  assert.deepStrictEqual(high.cmds, ['new-task --light --parallel', 'auto', 'verify']);
  assert.strictEqual(high.filtered, false);
  // verify -> ship is a RUNTIME edge (on-success), emitted as conditional
  assert.strictEqual(high.conditional.length, 1);
  assert.strictEqual(high.conditional[0].when, 'on-success');
  assert.strictEqual(high.conditional[0].after, 'verify');
  assert.deepStrictEqual(high.conditional[0].cmds, ['ship --pr']);

  const low = compileForItem(g, { id: 'E2', project: 'web', level: 'warning' });
  assert.deepStrictEqual(low.cmds, ['quick "triage low-severity Sentry issue"']);
  assert.strictEqual(low.conditional.length, 0);
});

test('compileForItem drops an item at a filter node when expr is false', () => {
  const g = {
    nodes: [
      { id: 'r', type: 'route' },
      { id: 'f', type: 'filter', expr: 'count > 10' },
      { id: 's', type: 'step', cmd: 'auto' }
    ],
    edges: [{ from: 'r', to: 'f' }, { from: 'f', to: 's' }]
  };
  const keep = compileForItem(g, { count: 20 });
  assert.deepStrictEqual(keep.cmds, ['auto']);
  assert.strictEqual(keep.filtered, false);

  const drop = compileForItem(g, { count: 3 });
  assert.deepStrictEqual(drop.cmds, []);
  assert.strictEqual(drop.filtered, true);
});

test('renderMermaid emits a flowchart with labeled branch edges', () => {
  const recipe = recipes.loadRecipe('sentry-triage-graph');
  const m = renderMermaid(toGraph(recipe), recipe.name);
  assert.match(m, /^flowchart TD/);
  assert.match(m, /-->\|yes\|/);
  assert.match(m, /-->\|no\|/);
  assert.match(m, /-->\|on-success\|/);
  assert.match(m, /\{"branch: sev/); // branch node rendered as rhombus with expr
});

test('renderAsciiTree produces a readable indented tree', () => {
  const recipe = recipes.loadRecipe('sentry-triage-graph');
  const tree = renderAsciiTree(toGraph(recipe));
  assert.match(tree, /branch sev/);
  assert.match(tree, /yes:/);
  assert.match(tree, /\[step fix\]/);
});

test('buildStepLines: legacy recipe lists cmds inline with draft guardrail', () => {
  const recipe = recipes.loadRecipe('sentry-triage');
  const lines = buildStepLines(recipe, { max_items: 3, draft_pr: true }).join('\n');
  assert.match(lines, /devcortex new-task --light --parallel/);
  assert.match(lines, /devcortex ship --pr --draft/);
});

test('buildStepLines: graph recipe points at pipeline compile', () => {
  const recipe = recipes.loadRecipe('sentry-triage-graph');
  const lines = buildStepLines(recipe, { max_items: 3, draft_pr: true }).join('\n');
  assert.match(lines, /GRAPH recipe/);
  // Must instruct passing the CURRENT item via --item (compile falls back to the
  // first pending item otherwise, which is wrong past item #1).
  assert.match(lines, /devcortex pipeline compile sentry-triage-graph --item '<this item as JSON>' --json/);
  assert.match(lines, /--item/);
});

test('built-in graph recipe validates through validateRecipe', () => {
  const r = recipes.loadRecipe('sentry-triage-graph');
  assert.strictEqual(recipes.validateRecipe(r).valid, true);
});

// ─── loop node ────────────────────────────────────────────────────────────

test('validateGraph requires a loop to have times or whileExpr, and max 1..100', () => {
  const missing = validateGraph({
    nodes: [{ id: 'r', type: 'route' }, { id: 'lp', type: 'loop' }, { id: 's', type: 'step', cmd: 'auto' }],
    edges: [{ from: 'r', to: 'lp' }, { from: 'lp', to: 's', when: 'body' }]
  });
  assert.strictEqual(missing.valid, false);
  assert.ok(missing.errors.some(e => /loop 'lp' requires either times/.test(e)));

  const badMax = validateGraph({
    nodes: [{ id: 'r', type: 'route' }, { id: 'lp', type: 'loop', times: 2, max: 500 }, { id: 's', type: 'step', cmd: 'auto' }],
    edges: [{ from: 'r', to: 'lp' }, { from: 'lp', to: 's', when: 'body' }]
  });
  assert.strictEqual(badMax.valid, false);
  assert.ok(badMax.errors.some(e => /max must be a number 1\.\.100/.test(e)));

  const good = validateGraph({
    nodes: [{ id: 'r', type: 'route' }, { id: 'lp', type: 'loop', times: 3, max: 10 },
      { id: 's', type: 'step', cmd: 'auto' }, { id: 'done', type: 'join' }],
    edges: [{ from: 'r', to: 'lp' }, { from: 'lp', to: 's', when: 'body' },
      { from: 's', to: 'lp' }, { from: 'lp', to: 'done', when: 'exit' }]
  });
  assert.strictEqual(good.valid, true, JSON.stringify(good.errors));
});

test('compileForItem unrolls a times loop and honors the max cap', () => {
  const g = {
    nodes: [
      { id: 'r', type: 'route' },
      { id: 'lp', type: 'loop', times: 100, max: 3 }, // times exceeds max → capped
      { id: 'work', type: 'step', cmd: 'quick "retry"' },
      { id: 'done', type: 'step', cmd: 'ship --pr' }
    ],
    edges: [
      { from: 'r', to: 'lp' },
      { from: 'lp', to: 'work', when: 'body' },
      { from: 'work', to: 'lp' },              // legal back-edge
      { from: 'lp', to: 'done', when: 'exit' }
    ]
  };
  const out = compileForItem(g, {});
  // body (1 step) unrolled 3× (capped), then the exit chain
  assert.deepStrictEqual(out.cmds, ['quick "retry"', 'quick "retry"', 'quick "retry"', 'ship --pr']);
  assert.ok(out.notes.some(n => /unrolled 3×/.test(n)));
});

test('compileForItem: whileExpr loop unrolls up to max when true, 0 when false', () => {
  const mk = () => ({
    nodes: [
      { id: 'r', type: 'route' },
      { id: 'lp', type: 'loop', whileExpr: 'retryable == true', max: 4 },
      { id: 'work', type: 'step', cmd: 'auto' },
      { id: 'done', type: 'step', cmd: 'verify' }
    ],
    edges: [
      { from: 'r', to: 'lp' },
      { from: 'lp', to: 'work', when: 'body' },
      { from: 'work', to: 'lp' },
      { from: 'lp', to: 'done', when: 'exit' }
    ]
  });
  const on = compileForItem(mk(), { retryable: true });
  assert.deepStrictEqual(on.cmds, ['auto', 'auto', 'auto', 'auto', 'verify']);
  assert.ok(on.notes.some(n => /SESSION controls actual termination/.test(n)));

  const off = compileForItem(mk(), { retryable: false });
  assert.deepStrictEqual(off.cmds, ['verify']); // 0 body iterations, exit only
});

// ─── per-step model profile ─────────────────────────────────────────────────

test('applyProfile appends --profile only to profile-aware cmds', () => {
  assert.strictEqual(applyProfile('new-task --light', 'max'), 'new-task --light --profile max');
  assert.strictEqual(applyProfile('quick "x"', 'budget'), 'quick "x" --profile budget');
  assert.strictEqual(applyProfile('auto', 'balanced'), 'auto --profile balanced');
  // ship is not profile-aware → untouched
  assert.strictEqual(applyProfile('ship --pr', 'max'), 'ship --pr');
  // already has --profile → untouched
  assert.strictEqual(applyProfile('auto --profile draft', 'max'), 'auto --profile draft');
  // no profile → untouched
  assert.strictEqual(applyProfile('auto'), 'auto');
});

test('compileForItem bakes a step profile into its emitted cmd', () => {
  const g = {
    nodes: [
      { id: 'r', type: 'route' },
      { id: 's', type: 'step', cmd: 'new-task --light', profile: 'max' },
      { id: 's2', type: 'step', cmd: 'ship --pr', profile: 'budget' }
    ],
    edges: [{ from: 'r', to: 's' }, { from: 's', to: 's2' }]
  };
  const out = compileForItem(g, {});
  assert.deepStrictEqual(out.cmds, ['new-task --light --profile max', 'ship --pr']);
});
