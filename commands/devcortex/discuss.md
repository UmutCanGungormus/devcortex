---
name: devcortex:discuss
description: Capture implementation decisions for a phase
argument-hint: "[--phase N] [--save --decisions <json>]"
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
  - Task
  - AskUserQuestion
---
<HARD-GATE>
This command is a PLANNING phase command. Do NOT write, edit, or modify
any project files during this phase. Analysis and discussion only.
File modifications are blocked until /devcortex:execute advances to execution phase.
</HARD-GATE>

<objective>
Capture implementation decisions, constraints, and technical context for a specific phase before planning begins.
Creates a CONTEXT.md file that feeds into the planning process.
Full pipeline: DISCUSS -> plan -> execute -> review -> verify -> complete.
</objective>

<context>
`$ARGUMENTS` contains the phase number and optional flags:
- `--phase N` — Target phase number (default: current)
- `--save --decisions <json>` — Save gathered decisions to CONTEXT.md and advance to discussed status
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex discuss $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. When you see `--- PIPELINE GATE ---` in CLI output, that is the mandatory next command.
5. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
6. If output shows a CHECKPOINT: first read the route with `devcortex config get checkpoint.route`. Treat an error / not-found / empty result as `auto` (an unset key returns an error, NOT the default). Then:
   - `native` → use native AskUserQuestion always; do NOT post a dashboard checkpoint.
   - `dashboard` → ALWAYS route via `devcortex checkpoint --ask '{"question":"...","options":["..."]}'`, even in an interactive terminal; use the returned answer. On `checkpoint-timeout`, STOP and surface the timeout — do NOT pick an answer yourself and do NOT fall back to the native picker.
   - `auto` (default) → run `devcortex checkpoint --detect`; if `interactive:false` OR you are a background/parallel Task, use `devcortex checkpoint --ask` (same timeout handling as above); if `interactive:true`, use native AskUserQuestion.
   In every mode: do NOT pick options yourself.

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI for the given phase:
```bash
npx devcortex discuss --phase N
```

2. The CLI presents implementation questions and trade-offs. Use AskUserQuestion to gather the user's preferences on each decision point.

3. After gathering all decisions, save them:
```bash
npx devcortex discuss --save --decisions '{"decisions":[...],"specifics":[...],"deferred":[]}'
```
This writes CONTEXT.md and advances phase status from `discussing` to `discussed`.

4. **Next step:** Run `/devcortex:plan --phase N` to create execution plans informed by these decisions.
</process>
