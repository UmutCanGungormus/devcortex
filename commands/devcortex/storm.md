---
name: devcortex:storm
description: Launch visual brainstorming server
argument-hint: "[topic] [--stop] [--finalize] [--port <port>]"
allowed-tools:
  - Read
  - Bash
---
<objective>
Start a WebSocket-based brainstorming server with an interactive browser interface.
Sessions are stored in .devcortex/storm/ for later reference.
</objective>

<context>
`$ARGUMENTS` contains optional topic and flags:
- `[topic]` — Seed the session with an initial brainstorming topic
- `--stop` — Stop a running brainstorming server
- `--finalize` — Generate output.md from collected fragments
- `--port <port>` — Use a specific port for the server
</context>

<process>
1. Run the devcortex CLI to start (or stop) the brainstorming server:
```bash
npx devcortex storm $ARGUMENTS
```

2. If starting: the CLI launches the server and opens the browser. Report the URL to the user.

3. If `--stop` was used: confirm the server was shut down. Session data remains in .devcortex/storm/.
</process>
