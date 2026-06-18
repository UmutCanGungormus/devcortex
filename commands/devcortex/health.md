---
name: devcortex:health
description: Diagnose issues and auto-repair
argument-hint: "[--fix] [--quick] [--json]"
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
---
<objective>
Diagnose project health issues including broken references, missing files, inconsistent state, and configuration problems.
Optionally auto-repairs safe issues with --fix.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--fix` — Automatically repair detected issues that are safe to fix
- `--quick` — Run only critical checks, skip deep analysis
- `--json` — Output health check results as JSON
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex health $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to check health:
```bash
npx devcortex health $ARGUMENTS
```

2. Review the diagnostic output. Report issues found grouped by severity (critical, warning, info).

3. If `--fix` was used, confirm which issues were auto-repaired and which still need manual attention.
</process>
