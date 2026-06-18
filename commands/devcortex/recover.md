---
name: devcortex:recover
description: Detect and recover from crashes or interrupted sessions
argument-hint: "[--fix] [--rollback] [--dismiss] [--json]"
allowed-tools:
  - Read
  - Write
  - Bash
  - AskUserQuestion
---
<objective>
Check for interrupted sessions and recover safely.
Default mode shows what happened. Use --fix to auto-resume or --rollback to revert.
</objective>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex recover` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run: `npx devcortex recover`
2. Review the recovery briefing
3. Choose action: `npx devcortex recover --fix` or `npx devcortex recover --rollback` or `npx devcortex recover --dismiss`
</process>
