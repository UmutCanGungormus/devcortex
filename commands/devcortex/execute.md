---
name: devcortex:execute
description: Execute plans in a phase with per-task orchestration and verification
argument-hint: "[--phase N] [--plan N] [--spot-check N] [--verify-task N] [--monolithic]"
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
<objective>
Execute plans in a phase using per-task orchestration. Each task is executed by a separate
subagent, then verified programmatically before advancing to the next task.
Full pipeline: discuss -> plan -> execute -> review -> verify -> complete.
</objective>

<context>
`$ARGUMENTS` contains the phase number and optional flags:
- `--phase N` — Target phase number (default: current)
- `--plan N` — Target a specific plan number
- `--verify-task N` — Verify task N was completed (used between task spawns)
- `--spot-check N` — Verify a completed plan's SUMMARY against its KEY FILES
- `--monolithic` — Use old single-agent-all-tasks mode (not recommended)
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex execute $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction/verify_command field — copy the exact command, do not modify it
4. When you see `--- PIPELINE GATE ---` in CLI output, that is the mandatory next command. Copy it exactly and run it.
5. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
6. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself
7. Spawn a `devcortex-executor` subagent for each task using the Agent tool

PER-TASK LOOP (DEFAULT MODE):
- CLI outputs one task at a time with a focused prompt
- Spawn devcortex-executor subagent with that prompt
- After executor finishes, run the verify command from CLI output
- CLI verifies files exist and commit was made
- If verified: CLI returns next task → spawn again
- If failed: re-spawn executor with error context
- When all tasks verified: CLI auto-generates SUMMARY.md

COMPLETION: Every task must be verified. Do NOT accept partial execution.

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI:
```bash
npx devcortex execute $ARGUMENTS
```

2. **Per-task mode (default):** CLI returns a focused prompt for one task.
   - Spawn the `devcortex-executor` subagent with the provided prompt
   - After executor completes, run the verify command from CLI output:
   ```bash
   npx devcortex execute --verify-task N --phase P --plan M
   ```
   - If verified: run `npx devcortex execute` for the next task
   - If failed: re-spawn executor for the same task
   - Repeat until CLI reports `plan-complete` or `all-executed`

3. **Monolithic mode (--monolithic):** Old behavior — one agent does all tasks.
   - Spawn the `devcortex-executor` subagent with the full plan prompt
   - After completion, run spot-check

4. Repeat until the CLI reports all plans are executed.

5. **Next step:** Run `/devcortex:review --phase N` to spawn the code reviewer.

6. After review passes, run `/devcortex:verify --phase N`. After verification, run `/devcortex:complete --phase N`.
</process>
