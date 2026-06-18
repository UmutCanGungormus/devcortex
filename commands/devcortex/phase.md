---
name: devcortex:phase
description: Manage roadmap phases
argument-hint: "<subcmd> [--after <N>] [--name <name>] [--goal <goal>] [--json]"
allowed-tools:
  - Read
  - Write
  - Bash
  - AskUserQuestion
---
<objective>
Manage phases in the project roadmap. Supports listing, adding, inserting, removing, reordering, and peeking at phases.
</objective>

<context>
`$ARGUMENTS` contains a subcommand and optional flags:
- `list` — Show all phases with status and progress
- `add` — Add a new phase at the end or after a specified phase
- `insert --after <N>` — Insert a new phase after phase N
- `remove <N>` — Remove phase N from the roadmap
- `reorder <N1> <N2> ...` — Reorder phases to the specified sequence
- `peek [N]` — Preview a phase's details without changing state
- `--name <name>` — Phase name (for add/insert)
- `--goal <goal>` — Phase goal description (for add/insert)
- `--json` — Output in JSON format
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex phase $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to manage phases:
```bash
npx devcortex phase $ARGUMENTS
```

2. For `list`: display the phase table with numbers, names, statuses, and progress indicators.

3. For `add` / `insert`: if name and goal are not provided in the arguments, use AskUserQuestion to collect them interactively, then re-run with the collected values.

4. For `remove`: confirm the phase was removed and remaining phases were renumbered.

5. For `reorder`: confirm the new phase order.

6. For `peek`: display the phase details including tasks, requirements, and current status.
</process>
