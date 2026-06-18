---
name: devcortex:uat
description: Conversational user acceptance testing — verify each criterion with the user
argument-hint: "[--phase N]"
allowed-tools:
  - Read
  - Bash
  - AskUserQuestion
---
<objective>
Interactive user acceptance testing. Reads must_have truths from PLAN files and
presents each as a yes/no question to the user via AskUserQuestion.
Produces UAT.md with pass/fail results per criterion.
Run AFTER verify passes, BEFORE complete.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--phase N` — Target phase number (default: current)
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex uat $ARGUMENTS` FIRST
2. Use AskUserQuestion for EVERY acceptance criterion — do NOT assume or skip
3. Record the user's exact response for each criterion
4. Write UAT.md with the structured format specified in the prompt
5. Only mark PASSED when ALL criteria are confirmed by the user
</critical-rules>

<process>
1. Run: `npx devcortex uat --phase N`
2. For each acceptance criterion, ask the user: "Does this work as expected?"
3. Record results in UAT.md
4. If PASSED: run `/devcortex:complete --phase N`
5. If FAILED: run `/devcortex:execute` to fix, then re-run `/devcortex:uat`
</process>
