---
name: devcortex:resume
description: Restore work from previous session
argument-hint: "[--session <id>]"
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash
---
<objective>
Restore work state from .continue-here.md and re-establish context for continued work.
Picks up exactly where the previous session left off.
</objective>

<context>
`$ARGUMENTS` contains an optional flag:
- `--session <id>` — Restore a specific session by ID instead of the most recent one
</context>

<process>
1. Run the devcortex CLI to restore state:
```bash
npx devcortex resume
```

2. Review the restored context: active phase, in-progress plans, and what was happening when the session was paused.

3. Present a summary to the user and suggest the next action to continue work seamlessly.
</process>
