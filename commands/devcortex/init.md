---
name: devcortex:init
description: Initialize devcortex in the current project
argument-hint: "[--force]"
allowed-tools:
  - Read
  - Write
  - Bash
---
<objective>
Initialize Devcortex in the current project. Detects platform, creates the .devcortex/ directory structure,
registers hooks, agents, and commands, then commits the initial setup.
</objective>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex init $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to initialize:
```bash
npx devcortex init $ARGUMENTS
```

2. The CLI will:
   - Create the `.devcortex/` directory with subdirectories (hooks, debug, specs, sessions, codebase)
   - Write `devcortex.json` (state machine) and `STATE.md` (human-readable state)
   - Copy bootstrap, statusline, and pipeline enforcement hooks
   - Register commands and agents (Claude Code platform)
   - Initialize or use existing git repository and commit setup files

3. If `.devcortex/` already exists:
   - Without `--force`: the CLI exits with an error
   - With `--force`: warns the user, removes the existing `.devcortex/` directory, and recreates from scratch

4. After init completes, suggest the user run `/devcortex:new-project` to detect their stack and start planning.
</process>
