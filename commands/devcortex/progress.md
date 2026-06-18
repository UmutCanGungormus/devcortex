---
name: devcortex:progress
description: Show project status and next action
argument-hint: "[--verbose] [--cost] [--breakdown agent|phase] [--json]"
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash
---
<objective>
Display current project status including phase progress, pending tasks, and recommended next action.
Read-only command with no side effects. Use this to orient before running other commands.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--verbose` — Show full dashboard with all phases and detailed status
- `--cost` — Show budget/cost tracking information
- `--breakdown agent|phase` — Show cost breakdown by agent type or phase
- `--json` — Output as JSON for piping
</context>

<process>
1. Run the devcortex CLI to check progress:
```bash
npx devcortex progress
```

2. Review the output: current phase, plan completion percentages, blockers, and suggested next command.

3. Present a summary to the user showing where the project stands and what to do next.

4. Follow the nextAction recommendation to continue the pipeline.
</process>
