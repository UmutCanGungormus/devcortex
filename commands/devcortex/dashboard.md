---
name: devcortex:dashboard
description: Live monitoring dashboard showing phase progress, costs, and stuck detection
argument-hint: "[--json] [--status] [--stop] [--port N] [--browser]"
allowed-tools:
  - Read
  - Bash
---
<objective>
Display a live dashboard with phase progress, cost tracking, stuck detection, and recent events.
Default mode shows a terminal (TUI) dashboard. This is a read-only command.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--json` — Output dashboard data as JSON
- `--status` — Check if a dashboard server is running
- `--stop` — Stop a running dashboard server
- `--port N` — Custom port for web dashboard server
- `--browser` — Web dashboard (not yet implemented — use TUI mode)
</context>

<process>
1. Run: `npx devcortex dashboard`
2. Review the TUI output: phase progress, costs, stuck detection, recent events
3. For JSON data: `npx devcortex dashboard --json`
</process>
