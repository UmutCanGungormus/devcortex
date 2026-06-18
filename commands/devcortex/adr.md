---
name: devcortex:adr
description: Manage Architecture Decision Records
argument-hint: "create|list|search [args]"
allowed-tools:
  - Read
  - Write
  - Glob
  - Grep
  - Bash
  - AskUserQuestion
---
<objective>
Manage Architecture Decision Records (ADRs) stored in .devcortex/adrs/.
Supports creating new ADRs, listing existing ones, and searching decision history.
</objective>

<context>
`$ARGUMENTS` contains a subcommand and optional args:
- `create` — Create a new ADR with guided prompts
- `list` — List all existing ADRs with status (proposed, accepted, deprecated)
- `search <query>` — Search ADRs by keyword or tag
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex adr $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to manage ADRs:
```bash
npx devcortex adr $ARGUMENTS
```

2. For `create`: the CLI guides through a structured template. Use AskUserQuestion if additional context is needed from the user.

3. For `list` or `search`: present the results in a readable format showing ADR number, title, and status.
</process>
