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

module.exports = { reqPath, ansPath, readRequest, readAnswer, writeRequest, writeAnswer, clear, ask, REQ, ANS };
