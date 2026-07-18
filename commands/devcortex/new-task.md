---
name: devcortex:new-task
description: Create a significant task with full discuss → plan → execute → review → verify → complete pipeline
argument-hint: '"description" [--profile max|balanced|budget|draft] [--continue [N]] [--parallel] [--switch N] [--merge N] [--status [N]] [--list] [--promote N] [--light] [--json]'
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
---
<objective>
Create and execute a significant task that needs thoughtful planning, execution, and verification.
Unlike quick tasks, new-task applies the full pipeline. Unlike new-project, it works within the existing project context.
</objective>

<context>
Use new-task for features, refactors, bug fixes, or epics that need structure.
Examples: "add payment integration", "refactor auth to JWT", "fix ATS rescoring failure after AI improve"
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex new-task "description"` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.

BUG WORKFLOW: User describes bug → `npx devcortex new-task "fix: description"` → discuss (root cause) → plan (fix + tests) → execute (TDD) → review → verify → complete.
NEVER suggest skipping the pipeline. NEVER suggest using a different command. ALWAYS run the new-task pipeline regardless of task description. The user chose /devcortex:new-task deliberately — respect that choice.
</critical-rules>

<process>
1. Ask the user what task they want to work on using AskUserQuestion
2. Run: `npx devcortex new-task "description"` [--light] [--profile <name>] (see <model-profile>)
3. READ the output carefully — it contains step-by-step instructions
4. Follow EACH step in order. After each step completes, run: `npx devcortex new-task --continue`
5. Pipeline: discuss → research → plan → execute → review → verify → complete (research + review mandatory, no bypass)
6. On completion, optionally promote to roadmap: `npx devcortex new-task --promote N`
7. List tasks: `npx devcortex new-task --list`
</process>

<model-profile>
`--profile` selects which model each pipeline agent runs on (persisted to
`agents.profile` in devcortex.json — config-scoped, applies to all subsequent agents).

When the user runs new-task WITHOUT `--profile`, present the 4 profiles as a choice
(AskUserQuestion) before creating the task, then re-invoke with the chosen `--profile`:
- **max** — every stage on Opus. Highest quality, highest cost.
- **balanced** — Opus for plan/code/review, Sonnet/Haiku for the rest. Recommended.
- **budget** — only code on Opus, everything else cheap. Low cost.
- **draft** — all Sonnet (Haiku for verify/map). Fast cheap first pass.

If the user already passed `--profile`, skip the question and honor it.
</model-profile>

<multi-task>
Multiple tasks can be active at once. Each `--continue`/`--complete`/`--status` accepts an
explicit task number so you never lose track of which task you are advancing:
- `npx devcortex new-task --continue N` — advance task N one step
- `npx devcortex new-task --switch N` — change which task bare `--continue` targets
- `npx devcortex new-task --status [N]` — print a ledger-backed resume digest (last step reached,
  files touched, open failures) for one task or all active tasks. Run this FIRST in a fresh
  session to see where each task stands without re-reading every artifact.
- `npx devcortex new-task --list` — registry view of active/completed tasks
</multi-task>

<parallel-mode>
`--parallel` runs tasks CONCURRENTLY, each isolated in its own git worktree + branch
(`devcortex/task-NN-slug`) so executors never collide on the same files. Requires a git repo.

ORCHESTRATION (use Claude Code background Tasks):
1. Create each task: `npx devcortex new-task "task A" --parallel`, `... "task B" --parallel`, …
   Read each result's `worktree.path` + `branch` — that is where that task's edits must happen.
2. For EACH task, drive its pipeline inside a background Task (TaskCreate). Each background Task
   independently loops: run `npx devcortex new-task --continue <its N>`, follow the returned step
   (spawning the named devcortex-* subagent), repeat until complete. Keep the bookkeeping
   `npx devcortex` calls running from the MAIN project root; the subagent does its file edits in
   the task's worktree path. Tasks run in separate worktrees, so they progress without blocking.
3. Monitor with TaskList / TaskOutput and `npx devcortex new-task --status`.
4. When a task completes, integrate it: `npx devcortex new-task --merge N`
   (merges `devcortex/task-NN-slug` into the current branch and removes the worktree). If the merge
   reports conflicts, resolve them manually with `git merge devcortex/task-NN-slug`, then re-run.
5. Sequential (non-`--parallel`) tasks keep the original one-at-a-time guard — they share the main
   working tree, so only one runs at a time.

CONSTRAINT: Do NOT run two tasks in the SAME working tree concurrently. Concurrency is ONLY safe
across worktrees — that is why `--parallel` is mandatory-isolated.
</parallel-mode>
