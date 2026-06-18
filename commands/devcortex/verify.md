---
name: devcortex:verify
description: Verify completed work against must-haves
argument-hint: "[--phase N] [--auto-recover] [--save-results <json>] [--log-recovery <json>]"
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
Run 3-level verification of completed phase work against defined must-have requirements and acceptance criteria.
Produces a VERIFICATION.md report with pass/gaps/human_needed status.
Prerequisite: REVIEW.md must exist (review must pass first).
Status is `passed` only when 100% of must_haves are verified.
Full pipeline: discuss -> plan -> execute -> review -> VERIFY -> complete.
</objective>

<context>
`$ARGUMENTS` contains the phase number and optional flags:
- `--phase N` — Target phase number (default: current)
- `--auto-recover` — Automatically create and execute gap closure plans for failures
- `--save-results <json>` — Persist verification results from the verifier agent
- `--log-recovery <json>` — Log a recovery event to the phase execution log
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex verify $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. When you see `--- PIPELINE GATE ---` in CLI output, that is the mandatory next command.
5. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
6. REVIEW.md must exist before verify can run. If missing, run `/devcortex:review` first.

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to verify the phase:
```bash
npx devcortex verify $ARGUMENTS
```

2. The CLI spawns a `devcortex-verifier` subagent that checks all completed work at 3 levels (Exists, Substantive, Wired). Follow the verifier's instructions.

3. Report the outcome:
   - **passed** (100%) — All must_haves met. Proceed to `/devcortex:complete --phase N`.
   - **gaps_found** (<100%) — Fix gaps via `/devcortex:execute`, then re-verify.
   - **human_needed** — Human judgment required. Use AskUserQuestion.

4. **Next step:** If passed, run `/devcortex:complete --phase N` to advance.
</process>
