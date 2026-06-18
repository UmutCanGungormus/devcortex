---
name: devcortex:remove
description: Remove/cancel a task, story, or quick task by number
argument-hint: "<task|story|quick> <number>"
allowed-tools:
  - Read
  - Bash
  - AskUserQuestion
---
<objective>
Remove a task, story, or quick task that is no longer needed. Supports preview before deletion and safety checks.
</objective>

<context>
Usage:
- `npx devcortex remove task 3` — preview what will be removed
- `npx devcortex remove task 3 --confirm` — execute removal
- `npx devcortex remove story 1 --confirm --force` — force remove story with active phases
</context>

<critical-rules>
## PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex remove $ARGUMENTS` FIRST (preview mode)
2. READ the full output — check warnings
3. Ask the user for confirmation using AskUserQuestion
4. Run `npx devcortex remove $ARGUMENTS --confirm` to execute
5. Removal is PERMANENT — directory and all artifacts are deleted
6. NEVER bypass the preview step
7. If output shows ERROR (promoted task, active phases): explain to user and do NOT retry with --confirm
</critical-rules>

<process>
1. If user didn't specify type or number, ask using AskUserQuestion
2. Run preview: `npx devcortex remove <type> <number>`
3. Show the user what will be deleted and any warnings
4. Ask for confirmation
5. Run: `npx devcortex remove <type> <number> --confirm`
6. For stories with active phases: add `--force` only if user explicitly agrees
</process>
