---
name: devcortex:execute
description: Execute plans in a phase with per-task orchestration and verification
argument-hint: "[--phase N] [--plan N] [--spot-check N] [--verify-task N] [--wave-join W] [--monolithic] [--no-wave-isolation]"
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
  - Task
  - Agent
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

3. **Parallel wave mode (automatic):** When the CLI returns `action: "execute-parallel-wave"`,
   the current wave has multiple INDEPENDENT plans. The output contains a
   `## PARALLEL WAVE ORCHESTRATION CONTRACT` and one full prompt per plan under a `### Plan NN` heading.
   - Spawn ALL the `devcortex-executor` subagents in a SINGLE message (one Agent call per plan,
     same turn) so they run concurrently. Each plan may carry its own git worktree path — that
     executor must do its edits/commits inside that worktree.
   - WAIT for every executor to finish.
   - Then run the JOIN exactly as printed: `npx devcortex execute --wave-join W --phase P`.
     The join merges each worktree, spot-checks each plan, writes `wave-status-W.json`, and either
     advances to the next wave or re-queues only the failed plans.
   - NEVER run the join before all executors complete.

4. **Monolithic mode (--monolithic):** Old behavior — one agent does all tasks.
   - Spawn the `devcortex-executor` subagent with the full plan prompt
   - After completion, run spot-check

5. Repeat until the CLI reports all plans are executed.

6. **Next step:** Run `/devcortex:review --phase N` to spawn the code reviewer.

7. After review passes, run `/devcortex:verify --phase N`. After verification, run `/devcortex:complete --phase N`.
</process>
