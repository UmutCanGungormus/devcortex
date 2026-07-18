'use strict';

const { evalExpr, ExprError } = require('./expr-eval.cjs');

// Node-graph pipeline model — an AUTHORING + VISUALIZATION layer over recipes.
// Execution still happens in the Claude Code session via the runbook; the graph
// just describes the shape of the per-item work and lets us resolve item-field
// branches at compile time.
//
// GRAPH SCHEMA (both forms of a recipe are supported):
//   Legacy:  recipe.perItem = ['cmd', 'cmd', ...]     (flat, linear)
//   Graph:   recipe.nodes = [{ id, type, ... }]
//            recipe.edges = [{ from, to, when? }]
//
//   node.type ∈ route | step | branch | filter | fanout | join | loop
//     step   : { id, type:'step',   cmd, profile? } — a devcortex command string
//                (optional `profile` is a config PROFILES key; the runbook
//                 appends ` --profile <p>` to profile-aware devcortex commands)
//     branch : { id, type:'branch', expr }   — routes on a boolean condition
//     filter : { id, type:'filter', expr }   — drops the item when expr is false
//     route  : { id, type:'route' }          — entry marker (structural)
//     source : { id, type:'source', sourceType, query } — visual source marker;
//                the editor mirrors it to recipe-level source on save
//     fanout : { id, type:'fanout' }         — split into parallel downstreams
//     join   : { id, type:'join' }           — re-converge (v1: no-op marker)
//     loop   : { id, type:'loop', times?, whileExpr?, max? } — repeat its body
//
//   edge.when:
//     absent / null  → unconditional
//     true / false   → branch outcome (STATIC; resolved from item fields)
//     'body' / 'exit' → loop body entry vs. loop continuation (see LOOP below)
//     'on-success' / 'on-failure' (any non-bool string) → RUNTIME step outcome
//
// LOOP semantics (the ONE place cycles are legal):
//   A loop node repeats a BODY chain. Its out-edge tagged `when:'body'` marks the
//   body entry; its out-edge tagged `when:'exit'` (or an untagged edge) marks the
//   continuation after the loop. A body node MAY carry a back-edge to the loop
//   node — that is legal and simply closes an iteration; it is never otherwise
//   traversed. `times` unrolls the body min(times,max)×. `whileExpr` is evaluated
//   ONCE against the item (item fields don't change between iterations at compile
//   time): truthy → body is unrolled up to `max`× with a note that the SESSION
//   controls actual termination; falsy → 0×. `max` (default 10, hard cap 100)
//   is the safety cap that prevents runaway unrolling.
//
// STATIC vs RUNTIME branching:
//   • branch/filter nodes carry an `expr` over ITEM FIELDS. These are resolved
//     at compile time (compileForItem) because the item data is already known.
//   • Edges whose `when` is a runtime string ('on-failure', ...) depend on the
//     OUTCOME of a step that only runs inside the session. Those cannot be
//     pre-resolved, so compileForItem emits them as conditional instructions.

const NODE_TYPES = new Set(['route', 'step', 'branch', 'filter', 'fanout', 'join', 'loop', 'source']);

const LOOP_DEFAULT_MAX = 10;
const LOOP_HARD_CAP = 100;

// devcortex subcommands that accept a `--profile <name>` flag. A step node's
// optional `profile` is only appended for these; other cmds are left untouched
// (documented assumption — appending --profile to a cmd that ignores it would
// be noise at best).
const PROFILE_AWARE_CMDS = new Set(['new-task', 'quick', 'auto']);

/**
 * Append ` --profile <profile>` to a step cmd when the step carries a profile,
 * the cmd is a profile-aware devcortex command, and it doesn't already set one.
 * @param {string} cmd
 * @param {string} [profile]
 * @returns {string}
 */
function applyProfile(cmd, profile) {
  if (!profile || typeof cmd !== 'string') return cmd;
  if (/--profile\b/.test(cmd)) return cmd;
  const first = cmd.trim().split(/\s+/)[0];
  if (!PROFILE_AWARE_CMDS.has(first)) return cmd;
  return `${cmd} --profile ${profile}`;
}

/**
 * Normalize a recipe into a { nodes, edges } graph.
 * If the recipe already has `nodes`, it is validated and returned. If it only
 * has legacy `perItem`, a linear graph (route → step → step → ...) is synthesized.
 * @param {object} recipe
 * @returns {{nodes:object[], edges:object[]}}
 * @throws {Error} if an explicit graph is structurally invalid
 */
function toGraph(recipe) {
  if (!recipe || typeof recipe !== 'object') throw new Error('toGraph: recipe required');

  if (Array.isArray(recipe.nodes) && recipe.nodes.length > 0) {
    const graph = { nodes: recipe.nodes, edges: Array.isArray(recipe.edges) ? recipe.edges : [] };
    const v = validateGraph(graph);
    if (!v.valid) throw new Error(`invalid graph: ${v.errors.join('; ')}`);
    return graph;
  }

  // Synthesize a linear graph from legacy perItem.
  const perItem = Array.isArray(recipe.perItem) ? recipe.perItem : [];
  const nodes = [{ id: 'route', type: 'route' }];
  const edges = [];
  let prev = 'route';
  perItem.forEach((cmd, idx) => {
    const id = `s${idx + 1}`;
    nodes.push({ id, type: 'step', cmd });
    edges.push({ from: prev, to: id });
    prev = id;
  });
  return { nodes, edges };
}

/**
 * Validate a { nodes, edges } graph.
 * Checks: node ids unique; node types known; edges reference existing nodes;
 * branch nodes have both a true and false out-edge OR an unconditional default;
 * no orphan nodes (a node with neither incoming nor outgoing edges); at least
 * one terminal (a node with no outgoing edges).
 * @param {{nodes:object[], edges:object[]}} graph
 * @returns {{valid:boolean, errors:string[]}}
 */
function validateGraph(graph) {
  const errors = [];
  if (!graph || typeof graph !== 'object') return { valid: false, errors: ['graph missing'] };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : null;
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  if (!nodes || nodes.length === 0) return { valid: false, errors: ['graph.nodes must be a non-empty array'] };

  // Unique ids + known types.
  const ids = new Set();
  for (const node of nodes) {
    if (!node || node.id == null) { errors.push('every node needs an id'); continue; }
    if (ids.has(node.id)) errors.push(`duplicate node id '${node.id}'`);
    ids.add(node.id);
    if (!NODE_TYPES.has(node.type)) errors.push(`node '${node.id}' has unknown type '${node.type}'`);
    if (node.type === 'step' && (typeof node.cmd !== 'string' || !node.cmd.trim())) {
      errors.push(`step '${node.id}' requires a non-empty cmd`);
    }
    if ((node.type === 'branch' || node.type === 'filter') && (typeof node.expr !== 'string' || !node.expr.trim())) {
      errors.push(`${node.type} '${node.id}' requires a non-empty expr`);
    }
    if (node.type === 'loop') {
      const hasTimes = typeof node.times === 'number' && node.times >= 1;
      const hasWhile = typeof node.whileExpr === 'string' && node.whileExpr.trim();
      if (!hasTimes && !hasWhile) {
        errors.push(`loop '${node.id}' requires either times (>=1) or a non-empty whileExpr`);
      }
      if (node.max != null && (typeof node.max !== 'number' || node.max < 1 || node.max > LOOP_HARD_CAP)) {
        errors.push(`loop '${node.id}' max must be a number 1..${LOOP_HARD_CAP}`);
      }
    }
  }

  // Edges reference existing nodes.
  const outByNode = new Map();
  const inDegree = new Map();
  for (const id of ids) { outByNode.set(id, []); inDegree.set(id, 0); }
  for (const edge of edges) {
    if (!edge || edge.from == null || edge.to == null) { errors.push('every edge needs from + to'); continue; }
    if (!ids.has(edge.from)) errors.push(`edge references unknown 'from' node '${edge.from}'`);
    if (!ids.has(edge.to)) errors.push(`edge references unknown 'to' node '${edge.to}'`);
    if (ids.has(edge.from)) outByNode.get(edge.from).push(edge);
    if (ids.has(edge.to)) inDegree.set(edge.to, inDegree.get(edge.to) + 1);
  }

  // Branch nodes: both true + false out-edges, OR an unconditional default.
  for (const node of nodes) {
    if (!node || node.type !== 'branch') continue;
    const outs = outByNode.get(node.id) || [];
    const hasTrue = outs.some((e) => e.when === true || e.when === 'true');
    const hasFalse = outs.some((e) => e.when === false || e.when === 'false');
    const hasDefault = outs.some((e) => e.when == null);
    if (!((hasTrue && hasFalse) || hasDefault)) {
      errors.push(`branch '${node.id}' needs both true and false out-edges, or an unconditional default edge`);
    }
  }

  // Loop nodes need a body to repeat (at least one out-edge).
  for (const node of nodes) {
    if (!node || node.type !== 'loop') continue;
    const outs = outByNode.get(node.id) || [];
    if (outs.length === 0) errors.push(`loop '${node.id}' needs a body out-edge (when:'body')`);
  }

  // Orphans (only meaningful when there is more than one node).
  if (nodes.length > 1) {
    for (const node of nodes) {
      if (!node || node.id == null) continue;
      const out = (outByNode.get(node.id) || []).length;
      const inn = inDegree.get(node.id) || 0;
      if (out === 0 && inn === 0) errors.push(`orphan node '${node.id}' (no edges)`);
    }
  }

  // At least one terminal.
  const hasTerminal = nodes.some((node) => node && node.id != null && (outByNode.get(node.id) || []).length === 0);
  if (!hasTerminal) errors.push('graph has no terminal node (every node has an out-edge — likely a cycle)');

  return { valid: errors.length === 0, errors };
}

/**
 * Find the entry node: a `route` node if present, else a node with in-degree 0.
 */
function findEntry(nodes, edges) {
  const entry = nodes.find((n) => n.type === 'route' || n.type === 'source');
  if (entry) return entry;
  const targets = new Set(edges.map((e) => e.to));
  return nodes.find((n) => !targets.has(n.id)) || nodes[0];
}

/**
 * Compile the graph into the ordered step sequence THIS item should run.
 * Item-field branch/filter nodes are resolved here (static). Edges whose `when`
 * is a runtime string (e.g. 'on-failure') can't be pre-resolved and are emitted
 * under `conditional`. fanout duplicates its downstream chains inline (best
 * effort); join is a no-op marker in v1. Unsupported shapes are logged in notes.
 *
 * @param {{nodes:object[], edges:object[]}} graph
 * @param {object} item
 * @returns {{cmds:string[], conditional:Array<{when:string, after:string, cmds:string[]}>, notes:string[], filtered:boolean}}
 */
function compileForItem(graph, item) {
  const nodes = graph.nodes;
  const edges = graph.edges || [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outByNode = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) { if (outByNode.has(e.from)) outByNode.get(e.from).push(e); }

  const result = { cmds: [], conditional: [], notes: [], filtered: false };
  const visited = new Set();

  const isRuntimeWhen = (w) => typeof w === 'string' && w !== 'true' && w !== 'false';

  // Collect the static step cmds reachable from a node, following only
  // unconditional/static edges. Used to materialize a runtime-conditional branch
  // into its own ordered cmd list (isolated cycle guard).
  function staticChainFrom(id) {
    const chain = [];
    const seen = new Set();
    (function rec(nid) {
      if (seen.has(nid)) return;
      seen.add(nid);
      const node = byId.get(nid);
      if (!node) return;
      if (node.type === 'step') chain.push(applyProfile(node.cmd, node.profile));
      for (const e of (outByNode.get(nid) || [])) if (!isRuntimeWhen(e.when)) rec(e.to);
    })(id);
    return chain;
  }

  // Collect the ordered step cmds of a loop body: walk statically from the body
  // entry node(s), resolving any branch/filter against the item, but STOP at the
  // loop node itself (the back-edge that closes an iteration) and at 'exit' edges.
  function collectLoopBody(startIds, loopId) {
    const body = [];
    const seen = new Set();
    function rec(nid) {
      if (nid === loopId || seen.has(nid)) return; // back-edge → iteration boundary
      seen.add(nid);
      const node = byId.get(nid);
      if (!node) return;
      if (node.type === 'step') { body.push(applyProfile(node.cmd, node.profile)); }
      else if (node.type === 'branch') {
        let val = false;
        try { val = evalExpr(node.expr, item); } catch { /* treat as false */ }
        const outs = outByNode.get(nid) || [];
        const trueE = outs.find((e) => e.when === true || e.when === 'true');
        const falseE = outs.find((e) => e.when === false || e.when === 'false');
        const defE = outs.find((e) => e.when == null);
        const chosen = val ? (trueE || defE) : (falseE || defE);
        if (chosen) rec(chosen.to);
        return;
      } else if (node.type === 'filter') {
        let val = false;
        try { val = evalExpr(node.expr, item); } catch { /* treat as false */ }
        if (!val) return;
      }
      for (const e of (outByNode.get(nid) || [])) {
        if (isRuntimeWhen(e.when) || e.when === 'exit') continue;
        rec(e.to);
      }
    }
    startIds.forEach(rec);
    return body;
  }

  function walk(id, chain) {
    if (visited.has(id)) { result.notes.push(`cycle detected at node '${id}' — stopping this path`); return; }
    visited.add(id);
    const node = byId.get(id);
    if (!node) { result.notes.push(`missing node '${id}'`); return; }
    const outs = outByNode.get(id) || [];

    switch (node.type) {
      case 'route':
      case 'source':
        for (const e of outs) if (!isRuntimeWhen(e.when)) walk(e.to, chain);
        break;

      case 'step': {
        chain.push(applyProfile(node.cmd, node.profile));
        // Unconditional edges continue the main chain; runtime edges branch off.
        for (const e of outs) {
          if (isRuntimeWhen(e.when)) {
            result.conditional.push({ when: e.when, after: node.id, cmds: staticChainFrom(e.to) });
          } else if (e.when == null) {
            walk(e.to, chain);
          }
        }
        break;
      }

      case 'branch': {
        let val = false;
        try { val = evalExpr(node.expr, item); }
        catch (err) {
          const msg = err instanceof ExprError ? err.message : String(err);
          result.notes.push(`branch '${node.id}' expr error (${msg}) — treated as false`);
        }
        const trueE = outs.find((e) => e.when === true || e.when === 'true');
        const falseE = outs.find((e) => e.when === false || e.when === 'false');
        const defE = outs.find((e) => e.when == null);
        const chosen = val ? (trueE || defE) : (falseE || defE);
        if (chosen) walk(chosen.to, chain);
        else result.notes.push(`branch '${node.id}' had no matching edge for ${val} — path ends`);
        break;
      }

      case 'filter': {
        let val = false;
        try { val = evalExpr(node.expr, item); }
        catch (err) {
          const msg = err instanceof ExprError ? err.message : String(err);
          result.notes.push(`filter '${node.id}' expr error (${msg}) — treated as false (item dropped)`);
        }
        if (!val) { result.filtered = true; result.notes.push(`item filtered out at '${node.id}'`); return; }
        for (const e of outs) if (!isRuntimeWhen(e.when)) walk(e.to, chain);
        break;
      }

      case 'fanout': {
        const downstream = outs.filter((e) => !isRuntimeWhen(e.when));
        result.notes.push(`fanout '${node.id}': duplicating ${downstream.length} downstream chain(s) inline (best-effort v1)`);
        for (const e of downstream) walk(e.to, chain);
        break;
      }

      case 'join':
        result.notes.push(`join '${node.id}': no-op marker (v1)`);
        for (const e of outs) if (!isRuntimeWhen(e.when)) walk(e.to, chain);
        break;

      case 'loop': {
        const max = Math.min(typeof node.max === 'number' ? node.max : LOOP_DEFAULT_MAX, LOOP_HARD_CAP);
        // Body vs. continuation. Explicit `when:'body'` marks the body; `when:'exit'`
        // (or an untagged edge) marks the continuation. If neither is tagged but a
        // back-edge into this loop exists, treat static out-edges as the body.
        let bodyEdges = outs.filter((e) => e.when === 'body');
        if (bodyEdges.length === 0) {
          const hasBackEdge = edges.some((e) => e.to === node.id);
          if (hasBackEdge) bodyEdges = outs.filter((e) => !isRuntimeWhen(e.when) && e.when !== 'exit');
        }
        // Continuation after the loop: 'exit'-tagged or unconditional out-edges
        // (never body edges, never runtime step-outcome edges).
        const exitEdges = outs.filter((e) => !bodyEdges.includes(e) && (e.when == null || e.when === 'exit'));

        let iterations = 0;
        if (typeof node.times === 'number' && node.times >= 1) {
          iterations = Math.min(Math.floor(node.times), max);
        } else if (typeof node.whileExpr === 'string' && node.whileExpr.trim()) {
          let val = false;
          try { val = evalExpr(node.whileExpr, item); }
          catch (err) {
            const msg = err instanceof ExprError ? err.message : String(err);
            result.notes.push(`loop '${node.id}' whileExpr error (${msg}) — treated as false`);
          }
          iterations = val ? max : 0;
          result.notes.push(`loop '${node.id}': whileExpr loop — item fields are static at compile time, so the body is unrolled up to max=${max}×; the SESSION controls actual termination at runtime.`);
        } else {
          result.notes.push(`loop '${node.id}': no times/whileExpr — body not unrolled`);
        }

        const bodyCmds = collectLoopBody(bodyEdges.map((e) => e.to), node.id);
        for (let k = 0; k < iterations; k++) for (const c of bodyCmds) chain.push(c);
        if (iterations > 0) {
          result.notes.push(`loop '${node.id}': unrolled ${iterations}× (${bodyCmds.length} step(s)/iteration)`);
        }
        for (const e of exitEdges) walk(e.to, chain);
        break;
      }

      default:
        result.notes.push(`unsupported node type '${node.type}' at '${node.id}'`);
    }
  }

  const entry = findEntry(nodes, edges);
  if (entry) walk(entry.id, result.cmds);
  return result;
}

module.exports = {
  toGraph, validateGraph, compileForItem, findEntry, applyProfile,
  NODE_TYPES, PROFILE_AWARE_CMDS, LOOP_DEFAULT_MAX, LOOP_HARD_CAP
};
