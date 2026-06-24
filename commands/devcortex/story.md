---
name: devcortex:story
description: Start a body of work with research, requirements, roadmap, and phased execution
argument-hint: '"title" [--answers <json>] [--continue] [--complete] [--list] [--status] [--research] [--no-research]'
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
Start a new story (milestone) — a cohesive body of work with multiple phases.
Devcortex researches the domain, generates requirements, creates a roadmap, then guides execution.
</objective>

<context>
Stories are Devcortex's primary way to organize significant work. A story creates:
- Research (6 parallel domain researchers)
- Requirements (hierarchical REQ-IDs)
- Roadmap (phased execution plan)
- Phases (discuss → plan → execute → review → verify → complete)
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex story "title"` FIRST — before reading code, before analyzing, before suggesting fixes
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
1. Start: `npx devcortex story "v1.1 Feature title"`
2. Answer the vision/scope questions
3. Save answers: `npx devcortex story --answers '{"vision":"...","users":"...","features":"...","constraints":"..."}'`
4. Continue through steps: `npx devcortex story --continue` (repeat until story is active)
5. Work on phases: `/devcortex:discuss`, `/devcortex:plan`, `/devcortex:execute`, `/devcortex:review`, `/devcortex:verify`, `/devcortex:complete`
6. Complete story: `npx devcortex story --complete`
7. List stories: `npx devcortex story --list`
</process>
