---
name: devcortex:parallel
description: Run several Devcortex tasks concurrently, each isolated in its own git worktree, orchestrated with background Tasks
argument-hint: '"task A" "task B" ["task C" ...]'
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
  - Grep
  - Glob
  - Agent
  - AskUserQuestion
  - TaskCreate
  - TaskList
  - TaskOutput
  - TaskUpdate
  - TaskStop
---
<objective>
Take several independent pieces of work and drive their full Devcortex pipelines AT THE SAME TIME.
Each task gets its own git worktree + branch, so concurrent executors never touch the same files.
This is the orchestrator on top of `devcortex:new-task --parallel`.
</objective>

<context>
Use this when the user has 2+ independent tasks that don't depend on each other's output —
e.g. "add rate limiting AND fix the CSV export AND upgrade the logger". Tasks that depend on
each other should run sequentially instead (plain `/devcortex:new-task`).
</context>

<critical-rules>
1. REQUIRES a git repository. If `git rev-parse --is-inside-work-tree` is not true, stop and tell
   the user — parallel isolation is impossible without git worktrees.
2. ISOLATION IS MANDATORY. Every parallel task runs in its own worktree. Never run two tasks in
   the same working tree at once — that corrupts both.
3. Each task's bookkeeping `npx devcortex new-task --continue N` runs from the MAIN project root.
   The devcortex-* subagent it spawns does its FILE EDITS in that task's worktree path (reported by
   `new-task --parallel`). Do not confuse the two locations.
4. Do NOT skip research/review — the per-task pipeline gates still apply inside each background Task.
</critical-rules>

<process>
1. Parse the task descriptions from the arguments (one per quoted string). If none given, ask the
   user which independent tasks to run in parallel: first read the route with
   `devcortex config get checkpoint.route`. Treat an error / not-found / empty result as `auto`
   (an unset key returns an error, NOT the default). Then:
   - `native` → use native AskUserQuestion always; do NOT post a dashboard checkpoint.
   - `dashboard` → ALWAYS route the question via `devcortex checkpoint --ask
     '{"question":"...","options":["..."]}'`, even in an interactive terminal; use the returned
     answer. On `checkpoint-timeout`, STOP and surface the timeout — do NOT pick an answer yourself
     and do NOT fall back to the native picker.
   - `auto` (default) → run `devcortex checkpoint --detect`; if `interactive:false` OR you are a
     background/parallel Task, use `devcortex checkpoint --ask` (same timeout handling as above);
     if `interactive:true`, use native AskUserQuestion.
   In every mode: do NOT pick options yourself.
   NOTE: the per-task background Tasks spawned in step 4 are headless by construction (no TTY) —
   their pipelines MUST use `devcortex checkpoint --ask` for ANY blocking question regardless of
   `checkpoint.route`, never native AskUserQuestion. A `native` route cannot run a TTY picker in a
   background Task, so inside those spawned Tasks `native` falls back to `--ask`.
2. Confirm git: run `git rev-parse --is-inside-work-tree`. Abort with a clear message if false.
3. CREATE each task and capture its number + worktree:
   `npx devcortex new-task "<desc>" --parallel`  → note `task.num`, `worktree.path`, `branch`.
4. For EACH task, spawn a background Task (TaskCreate) that owns that task's pipeline end to end:
   - Loop: `npx devcortex new-task --continue <N>` from the main root → read the returned step →
     spawn the indicated `devcortex-*` subagent (researcher/planner/executor/reviewer/verifier) with
     instructions to make all edits inside the task's worktree path → repeat.
   - The review step runs `npx devcortex review --task <N>`.
   - Stop the loop when `--continue` reports task-complete.
5. MONITOR: use TaskList / TaskOutput to watch progress, and
   `npx devcortex new-task --status` for a ledger-backed digest of every task at once.
6. INTEGRATE as each finishes: `npx devcortex new-task --merge <N>` (merges the task branch into
   the current branch and removes its worktree). On conflict, resolve with
   `git merge devcortex/task-NN-slug`, commit, then continue.
7. Report a summary: which tasks merged cleanly, which need manual conflict resolution.
</process>

<resume>
If a session is interrupted, a fresh session can reconstruct everything from the activity ledger:
run `npx devcortex new-task --status` to see each active task's last step, files touched, and any
open failures — then restart the background Task loops only for tasks that aren't complete.
</resume>
