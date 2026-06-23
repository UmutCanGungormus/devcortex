'use strict';

// checkpoint.cjs — a file-based request/response channel that lets a running
// agent session pause for human input and receive an answer from the dashboard
// (or any other writer), then continue. Closes the loop the inbox can't:
//
//   agent:     writes checkpoint.json, BLOCK-polls for checkpoint-answer.json
//   dashboard: GET shows the pending question; POST writes the answer
//   agent:     sees the matching answer, cleans up, returns it, continues
//
// The two files live in the project's .devcortex/. Writes are atomic.

const fs = require('node:fs');
const path = require('node:path');

const REQ = 'checkpoint.json';
const ANS = 'checkpoint-answer.json';
// TTL anchored to ask()'s 30-min default + a 5-min grace so a legit long wait
// is never dropped; a dead agent's orphan request self-expires past this.
const STALE_MS = 35 * 60 * 1000;

function reqPath(devcortexDir) { return path.join(devcortexDir, REQ); }
function ansPath(devcortexDir) { return path.join(devcortexDir, ANS); }

function writeJsonAtomic(p, obj) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, p);
}

function readRequest(devcortexDir) {
  try { return JSON.parse(fs.readFileSync(reqPath(devcortexDir), 'utf8')); } catch { return null; }
}

/** True when a request is older than the TTL. Fails OPEN: a missing/unparseable
 *  created_at (or a falsy req) is treated as NOT stale — never hide a question
 *  we can't date. */
function isStale(req, opts = {}) {
  if (!req) return false;
  const t = Date.parse(req.created_at);
  if (Number.isNaN(t)) return false;
  return Date.now() - t > (opts.ttlMs || STALE_MS);
}

/** readRequest, but drops a stale pending request (dashboard-visibility seam). */
function readFresh(devcortexDir, opts) {
  const r = readRequest(devcortexDir);
  return r && !isStale(r, opts) ? r : null;
}
function readAnswer(devcortexDir) {
  try { return JSON.parse(fs.readFileSync(ansPath(devcortexDir), 'utf8')); } catch { return null; }
}
function writeRequest(devcortexDir, req) { writeJsonAtomic(reqPath(devcortexDir), req); }
function writeAnswer(devcortexDir, ans) { writeJsonAtomic(ansPath(devcortexDir), ans); }
function clear(devcortexDir) {
  for (const f of [reqPath(devcortexDir), ansPath(devcortexDir)]) {
    try { fs.unlinkSync(f); } catch { /* already gone */ }
  }
}

/** The one shared, deterministic headless cue: a real TTY on both stdin and
 *  stdout. Background/parallel Tasks have no TTY → interactive:false. No env
 *  sniffing, no per-skill heuristic. */
function detect() {
  return { interactive: !!(process.stdin && process.stdin.isTTY) && !!(process.stdout && process.stdout.isTTY) };
}

/** Block the current thread without a busy-loop (Atomics, like task-registry). */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Post a checkpoint request and BLOCK until a matching answer arrives (or
 * timeout). Intended to be called by an agent's CLI subprocess so the agent's
 * turn waits on real human input.
 * @param {string} devcortexDir
 * @param {{ id?:string, question:string, options?:Array, context?:string }} req
 * @param {{ timeoutMs?:number, pollMs?:number }} [opts]
 * @returns {{ id:string, answer:string }|null} answer, or null on timeout
 */
function ask(devcortexDir, req, opts = {}) {
  const timeoutMs = opts.timeoutMs || 30 * 60 * 1000;
  const pollMs = opts.pollMs || 1500;
  const id = req.id || `cp-${process.pid}-${process.hrtime()[1]}`;
  const request = {
    id,
    question: req.question,
    options: req.options || [],
    context: req.context || null,
    created_at: new Date().toISOString()
  };
  try { fs.unlinkSync(ansPath(devcortexDir)); } catch { /* clear stale */ }
  writeRequest(devcortexDir, request);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ans = readAnswer(devcortexDir);
    if (ans && ans.id === id) { clear(devcortexDir); return ans; }
    sleepSync(pollMs);
  }
  clear(devcortexDir);
  return null;
}

module.exports = { reqPath, ansPath, readRequest, readFresh, readAnswer, writeRequest, writeAnswer, clear, ask, isStale, detect, REQ, ANS, STALE_MS };
