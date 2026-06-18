---
name: devcortex:complete
description: Complete a phase or archive milestone
argument-hint: "[--phase N] [--audit-only] [--force]"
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
Two modes: (1) Phase completion with `--phase N` — marks a single phase complete and advances to next.
(2) Milestone completion (no flags) — runs 3-source audit, archives milestone, creates git tag.
Full pipeline: discuss -> plan -> execute -> review -> verify -> COMPLETE.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--phase N` — Complete a specific phase and advance to next
- `--audit-only` — Run the milestone audit without archiving or tagging
- `--force` — Force completion even if verification is pending (applies to both phase and milestone completion, including audit gap override)
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex complete $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. When you see `--- PIPELINE GATE ---` in CLI output, that is the mandatory next command.
5. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
6. Use `--phase N` for individual phase completion. Call without `--phase` only when ALL phases are individually completed.

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Complete the current phase:
```bash
npx devcortex complete --phase N
```

2. If more phases remain, the next phase advances automatically. Continue with `/devcortex:discuss`.

3. When ALL phases are complete, run milestone completion:
```bash
npx devcortex complete
```

4. The CLI runs a 3-source audit (plans, summaries, verification). If gaps found, fix them first.

5. **Next step:** Run `/devcortex:story` to start the next milestone or `/devcortex:new-task` for follow-up work.
</process>
