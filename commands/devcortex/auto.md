---
name: devcortex:auto
description: Run autonomous phase execution (discuss -> plan -> execute -> review -> verify -> complete loop)
argument-hint: "[--dry-run] [--stop] [--phase N] [--json]"
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
  - Grep
  - Glob
  - Agent
  - AskUserQuestion
---
<objective>
Execute multiple phases automatically without human intervention.
Chains: discuss -> plan -> execute -> review -> verify -> complete -> next phase.
</objective>

<context>
Auto mode generates a runbook of steps. Follow each step's instructions sequentially.
Each step tells you which agent to spawn and what prompt to use.
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex auto` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: first read the route with `devcortex config get checkpoint.route`. Treat an error / not-found / empty result as `auto` (an unset key returns an error, NOT the default). Then:
   - `native` → use native AskUserQuestion always; do NOT post a dashboard checkpoint.
   - `dashboard` → ALWAYS route via `devcortex checkpoint --ask '{"question":"...","options":["..."]}'`, even in an interactive terminal; use the returned answer. On `checkpoint-timeout`, STOP and surface the timeout — do NOT pick an answer yourself and do NOT fall back to the native picker.
   - `auto` (default) → run `devcortex checkpoint --detect`; if `interactive:false` OR you are a background/parallel Task, use `devcortex checkpoint --ask` (same timeout handling as above); if `interactive:true`, use native AskUserQuestion.
   In every mode: do NOT pick options yourself.

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run: `npx devcortex auto` (or `--dry-run` to preview)
2. Follow the generated runbook instructions step by step
3. Each step outputs the exact `npx devcortex` command to run next
4. On error: retry once, then run `npx devcortex auto --stop`
5. Check progress: `npx devcortex progress --cost`
6. When done or stopped: `npx devcortex auto --stop` to release the lock
</process>
