---
name: devcortex:design
description: Launch collaborative design server
argument-hint: '"topic" [--port N] [--stop] [--finalize]'
allowed-tools:
  - Read
  - Bash
---
<objective>
Start a WebSocket-based design collaboration server with an interactive browser interface.
Design sessions are stored in .devcortex/designs/ for later reference and finalization.
</objective>

<context>
`$ARGUMENTS` contains optional topic and flags:
- `"topic"` — The design topic or feature name
- `--port <n>` — Use a specific port for the server (default: 3458)
- `--stop` — Stop a running design server
- `--finalize` — Generate a design-output.md from saved components
</context>

<process>
1. Run the devcortex CLI to start (or manage) the design server:
```bash
npx devcortex design $ARGUMENTS
```

2. If starting: the CLI launches the server and opens the browser. Report the URL to the user.
   - Users can add components (pages, widgets, services, hooks, etc.) via the browser UI
   - All connected clients see real-time updates via WebSocket
   - Components are auto-saved on server shutdown

3. If `--stop` was used: confirm the server was shut down. Session data remains in .devcortex/designs/.

4. If `--finalize` was used: a design-output.md is generated summarizing all components.
</process>
