---
name: devcortex:quick
description: Execute quick tasks without full phase ceremony
argument-hint: '"description" [--full] [--execute --task N] [--verify --task N] [--complete --task N]'
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
  - Agent
  - AskUserQuestion
---
<objective>
Execute a quick, atomic task with plan → execute → (optional verify) → commit.
Bypasses the full discuss → plan → execute → verify lifecycle.
</objective>

<context>
Quick tasks live in `.devcortex/quick/` separate from planned phases.
Use `--full` flag for plan checking + verification.
</context>

<agents>
Use subagent_type "devcortex-planner" for planning.
Use subagent_type "devcortex-executor" for execution.
Use subagent_type "devcortex-verifier" for verification (--full mode only).
</agents>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex quick "description"` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run: `npx devcortex quick [--full] "task description"`
   - CLI creates task directory, generates planner prompt
   - Spawn devcortex-planner agent with the provided prompt
   - Wait for planner to complete

2. Run: `npx devcortex quick --execute --task N`
   - CLI generates executor prompt from the plan
   - Spawn devcortex-executor agent with the provided prompt
   - Wait for executor to complete

3. (Only with --full) Run: `/devcortex:review`
   - Review is mandatory before verify in --full mode
   - After reviewer writes REVIEW.md, continue to next step

4. (Only with --full) Run: `npx devcortex quick --verify --task N`
   - CLI generates verifier prompt
   - Spawn devcortex-verifier agent
   - Wait for verification

5. Run: `npx devcortex quick --complete --task N`
   - CLI outputs STATE.md update instructions and commit file list
   - Update STATE.md and commit artifacts

Follow the `nextAction` field in each CLI output to know the next command.
</process>
