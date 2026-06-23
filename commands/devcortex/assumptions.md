---
name: devcortex:assumptions
description: Surface and validate assumptions before planning a phase
argument-hint: "[--phase N] [--json]"
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash
  - Agent
  - AskUserQuestion
---
<objective>
Before planning begins, surface ALL assumptions about a phase across four categories:
1. Implementation Approach (architecture, abstractions, code changes)
2. Dependencies & Prerequisites (installs, phase ordering, external services)
3. Scope Boundaries (exclusions, edge cases, platform targets)
4. Risk Areas (failures, performance, security)
Each assumption includes risk-if-wrong and validation steps.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--phase N` — Target a specific phase (default: current)
- `--json` — Output the prompt as JSON
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex assumptions $ARGUMENTS` FIRST
2. READ the full output — it contains the assumptions prompt
3. List every assumption with risk analysis and validation method
4. Present assumptions to the user for review before proceeding to plan. To gather review/decisions, first read the route with `devcortex config get checkpoint.route`. Treat an error / not-found / empty result as `auto` (an unset key returns an error, NOT the default). Then:
   - `native` → use native AskUserQuestion always; do NOT post a dashboard checkpoint.
   - `dashboard` → ALWAYS route each blocking question via `devcortex checkpoint --ask '{"question":"...","options":["..."]}'`, even in an interactive terminal; use the returned answer. On `checkpoint-timeout`, STOP and surface the timeout — do NOT pick an answer yourself and do NOT fall back to the native picker.
   - `auto` (default) → run `devcortex checkpoint --detect`; if `interactive:false` OR you are a background/parallel Task, use `devcortex checkpoint --ask` (same timeout handling as above); if `interactive:true`, use native AskUserQuestion.
   In every mode: do NOT pick options yourself.
</critical-rules>

<process>
1. Run the devcortex CLI to generate assumptions prompt:
```bash
npx devcortex assumptions $ARGUMENTS
```

2. The CLI performs:
   - Reads phase CONTEXT.md and REQUIREMENTS.md
   - Extracts the phase goal from state
   - Generates a structured assumptions surfacing prompt

3. Follow the generated prompt to enumerate all assumptions
4. Present the assumptions list to the user for validation
5. Proceed to `/devcortex:plan` only after assumptions are confirmed
</process>
