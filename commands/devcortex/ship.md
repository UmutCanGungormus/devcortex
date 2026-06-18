---
name: devcortex:ship
description: Git branch lifecycle — readiness check, PR generation, squash guidance
argument-hint: "[--pr] [--status] [--squash]"
allowed-tools:
  - Read
  - Bash
  - Grep
  - Glob
---
<objective>
Manage the git shipping workflow: check readiness, generate PR descriptions from
phase artifacts (SUMMARY, REVIEW, VERIFICATION), and provide squash/merge guidance.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- (no flags) — Show shipping readiness check (phase verified, clean tree, artifacts exist)
- `--pr` — Generate PR description from SUMMARY/REVIEW/VERIFICATION artifacts
- `--status` — Show git branch and commit status
- `--squash` — Get squash/merge recommendation based on commit count
</context>

<process>
1. Check readiness: `npx devcortex ship`
2. If ready, generate PR: `npx devcortex ship --pr`
3. Review .devcortex/PR-DESCRIPTION.md and use it for your PR
4. Check squash recommendation: `npx devcortex ship --squash`
</process>
