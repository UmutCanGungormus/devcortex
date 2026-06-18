---
name: devcortex:plan
description: Create verified execution plans for a phase
argument-hint: "[--phase N] [--all] [--check] [--advocate] [--no-advocate] [--prd <file>]"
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
Create detailed, executable PLAN.md files for a roadmap phase with integrated research, planning, and checker verification.
Full pipeline: discuss -> plan (with checker) -> execute -> review -> verify -> complete.
</objective>

<context>
`$ARGUMENTS` contains the phase number and optional flags:
- `--phase N` — Target phase number to plan (default: current)
- `--all` — Plan all unplanned phases sequentially
- `--check` — Run the plan-checker validation on existing plans
- `--advocate` — Run Devil's Advocate challenge on validated plans
- `--no-advocate` — Skip the advocate step
- `--prd <file>` — PRD express path: parse a requirements document into CONTEXT.md and skip discuss
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex plan $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. When you see `--- PIPELINE GATE ---` in CLI output, that is the mandatory next command. Copy it exactly and run it.
5. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
6. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to generate plans:
```bash
npx devcortex plan $ARGUMENTS
```

2. The CLI spawns a `devcortex-planner` subagent that creates step-by-step PLAN.md files. Follow the planner agent's instructions.

3. After plans are generated, run the plan-checker to validate:
```bash
npx devcortex plan --check --phase N
```
A passed checker outputs APPROVED. If REVISION NEEDED, re-spawn the planner with feedback.

4. (Optional) Run Devil's Advocate:
```bash
npx devcortex plan --advocate --phase N
```

5. **Next step:** Run `/devcortex:execute` to execute the validated plans.
</process>
