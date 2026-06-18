---
name: devcortex:review
description: Run code review on executed work before verification
argument-hint: "[--phase N] [--result] [--spec-only] [--quality-only]"
allowed-tools:
  - Read
  - Bash
  - Grep
  - Glob
  - Agent
---
<objective>
Review code quality after execution and before verification. Two-stage review:
- Pass 1 (Spec Compliance): Verifies implementation against plan must_haves
- Pass 2 (Code Quality): Checks DRY, over-engineering, framework best practices, project style consistency
Default: runs both passes sequentially. Use --spec-only or --quality-only for individual passes.
Prerequisite: SUMMARY file must exist (execution must be complete).
Full pipeline: discuss -> plan -> execute -> REVIEW -> verify -> complete.
</objective>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex review --phase N` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it spawns devcortex-reviewer agent with framework-specific expertise
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. When you see `--- PIPELINE GATE ---` in CLI output, that is the mandatory next command.
5. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually

ZERO EXCEPTIONS — REVIEW IS ALWAYS MANDATORY:
- "Changes are minimal" → STILL review. Small changes cause big bugs.
- "Only 2 files changed" → STILL review. Every file matters.
- "This is trivial" → STILL review. You don't decide what's trivial, the reviewer agent does.
- "I can see the code is fine" → STILL review. You are not the reviewer. The pipeline is.
- NEVER say "skipping review" for any reason. There is no valid reason to skip.

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
## Default (both passes)
1. Run: `npx devcortex review --phase N`
2. Spawn `devcortex-reviewer` agent (subagent_type: "devcortex-reviewer") with the provided prompt
3. After the reviewer agent writes REVIEW.md, run: `npx devcortex review --result --phase N` to finalize state
4. If status is `critical` or `needs-work`: fix issues via `/devcortex:execute`, then re-run review
5. If status is `passed`: proceed to `/devcortex:verify --phase N`

## Spec-only (Pass 1)
1. Run: `npx devcortex review --spec-only --phase N`
2. Spawn spec-reviewer agent — checks each plan must_have against implementation
3. Output: SPEC-REVIEW.md with PASS/FAIL/PARTIAL per requirement
4. Follow up with: `npx devcortex review --quality-only --phase N`

## Quality-only (Pass 2)
1. Run: `npx devcortex review --quality-only --phase N`
2. Spawn code quality reviewer (existing behavior)
3. Output: REVIEW.md with status field
4. Finalize with: `npx devcortex review --result --phase N`
</process>
