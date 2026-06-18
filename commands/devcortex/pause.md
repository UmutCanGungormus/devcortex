---
name: devcortex:pause
description: Save work state for session continuity
argument-hint: "[--note <text>]"
allowed-tools:
  - Read
  - Bash
---
<objective>
Save the current work state to .continue-here.md so work can be restored in a future session.
Safe to close the session after this command completes.
</objective>

<context>
`$ARGUMENTS` contains an optional flag:
- `--note <text>` — Attach a note to the saved session state
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex pause` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to save state:
```bash
npx devcortex pause $ARGUMENTS
```

2. Confirm that .continue-here.md was created with the current phase, pending tasks, and context.

3. Inform the user it is safe to close the session. To restore later, use `/devcortex:resume`.
</process>
