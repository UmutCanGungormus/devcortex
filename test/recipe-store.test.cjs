'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Point pipelinesDir() at a throwaway temp dir BEFORE requiring the store, so
// these tests never touch the real ~/.devcortex. pipeline-recipes.pipelinesDir()
// reads DEVCORTEX_LEDGER_DIR lazily on every call, so setting it here is enough.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dcx-recipe-store-'));
process.env.DEVCORTEX_LEDGER_DIR = TMP;

const store = require('../bin/lib/recipe-store.cjs');

after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

function sampleRecipe(over = {}) {
  return {
    title: 'My Triage Flow',
    description: 'test recipe',
    source: { type: 'sentry', query: 'is:unresolved' },
    route: { by: 'project' },
    dedup: { key: 'id' },
    guardrails: { max_items: 5, draft_pr: false },
    nodes: [
      { id: 'route', type: 'route' },
      { id: 's1', type: 'step', cmd: 'auto' }
    ],
    edges: [{ from: 'route', to: 's1' }],
    ...over
  };
}

test('slugify normalizes, caps, and falls back safely', () => {
  assert.strictEqual(store.slugify('My Triage Flow'), 'my-triage-flow');
  assert.strictEqual(store.slugify('  --Hello__World!!  '), 'hello-world');
  assert.strictEqual(store.slugify(''), 'recipe');
  assert.strictEqual(store.slugify('***'), 'recipe');
  assert.strictEqual(store.slugify('a'.repeat(200)).length, 80);
  // path-traversal attempts collapse to a safe slug (no slashes / dots)
  assert.strictEqual(store.slugify('../../etc/passwd'), 'etc-passwd');
  assert.ok(!/[\\/.]/.test(store.slugify('..\\..\\win')));
});

test('save → list → load → delete roundtrip', () => {
  const saved = store.saveRecipe(sampleRecipe());
  assert.strictEqual(saved.name, 'my-triage-flow');
  assert.strictEqual(saved.user, true);
  assert.ok(saved.saved_at);
  // file exists on disk under the temp pipelines dir
  assert.ok(fs.existsSync(store.recipeFile('my-triage-flow')));

  const list = store.listSavedRecipes();
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].name, 'my-triage-flow');

  const loaded = store.loadSavedRecipe('my-triage-flow');
  assert.strictEqual(loaded.title, 'My Triage Flow');
  assert.strictEqual(loaded.guardrails.max_items, 5);
  assert.strictEqual(loaded.guardrails.draft_pr, false);

  assert.strictEqual(store.deleteSavedRecipe('my-triage-flow'), true);
  assert.strictEqual(store.loadSavedRecipe('my-triage-flow'), null);
  assert.strictEqual(store.deleteSavedRecipe('my-triage-flow'), false);
  assert.strictEqual(store.listSavedRecipes().length, 0);
});

test('saveRecipe fills defaults for a minimal recipe', () => {
  const saved = store.saveRecipe({ title: 'Bare', perItem: ['auto'] });
  assert.strictEqual(saved.source.type, 'manual');
  assert.strictEqual(saved.route.by, 'project');
  assert.strictEqual(saved.dedup.key, 'id');
  assert.strictEqual(saved.guardrails.max_items, 3);
  assert.strictEqual(saved.guardrails.draft_pr, true);
  assert.deepStrictEqual(saved.perItem, ['auto']);
  store.deleteSavedRecipe('bare');
});

test('saveRecipe rejects an invalid recipe with .errors', () => {
  // No perItem and no nodes → invalid per validateRecipe.
  assert.throws(
    () => store.saveRecipe({ title: 'Empty', nodes: [], edges: [] }),
    (err) => {
      assert.ok(Array.isArray(err.errors));
      assert.ok(err.errors.some((e) => /perItem|node graph/.test(e)));
      return true;
    }
  );
  // Nothing was written.
  assert.strictEqual(store.loadSavedRecipe('empty'), null);
});

test('path-traversal name is slugified before any disk access', () => {
  const saved = store.saveRecipe(sampleRecipe({ title: '../../evil' }));
  assert.strictEqual(saved.name, 'evil');
  // The file lives inside the temp dir, not outside it.
  const file = store.recipeFile('../../evil');
  assert.ok(file.startsWith(TMP), 'recipe file must stay inside pipelines dir');
  assert.ok(fs.existsSync(file));
  // load/delete with a traversal-y name still resolves to the same safe slug
  assert.ok(store.loadSavedRecipe('../../evil'));
  assert.strictEqual(store.deleteSavedRecipe('../../evil'), true);
});

test('listSavedRecipes skips corrupt files', () => {
  store.saveRecipe(sampleRecipe({ title: 'Good One' }));
  fs.writeFileSync(path.join(TMP, 'pipelines', 'broken.recipe.json'), '{ not valid json');
  const list = store.listSavedRecipes();
  assert.ok(list.some((r) => r.name === 'good-one'));
  assert.ok(!list.some((r) => r.name === 'broken'));
  store.deleteSavedRecipe('good-one');
});
