---
name: devcortex:ledger
description: Inspect the cross-session activity ledger — what subagents did per project and per task
argument-hint: '[--recent [N]] [--task N] [--artifacts] [--projects] [--all] [--project <path>] [--sql "SELECT ..."]'
allowed-tools:
  - Bash
---
<objective>
Look at the activity ledger that Devcortex records as tasks progress: which subagent ran which step,
which files were touched, what failed, and which artifacts were produced. Use it to orient a fresh
session ("where did each task stop?") without re-reading every .devcortex/ artifact.
</objective>

<context>
The ledger is global (`~/.devcortex/ledger.db`, sqlite — or `~/.devcortex/ledger.jsonl` fallback) and
scoped by project path + task. By default these commands scope to the CURRENT project.
</context>

<process>
Run the matching command and read its output:
- Overview (default):        `npx devcortex ledger`
- Recent activity:           `npx devcortex ledger --recent 20`
- One task (digest+timeline):`npx devcortex ledger --task N`
- Artifact pointers:         `npx devcortex ledger --artifacts`
- All projects:              `npx devcortex ledger --projects`
- Across every project:      add `--all` (e.g. `npx devcortex ledger --recent 30 --all`)
- A specific project:        `npx devcortex ledger --project /path/to/repo`
- Raw read-only query:       `npx devcortex ledger --sql "SELECT task,step,status FROM activity WHERE status LIKE '%fail%'"`
  (SELECT only; sqlite backend only. Tables: activity, artifacts, meta.)

At the start of a session resuming parallel/multi-task work, run `npx devcortex ledger` first to see
every task's last step and any open failures, then continue the ones that aren't complete.
</process>
