---
name: devcortex:todo
description: Track TODO/FIXME/HACK annotations and manual todo items
argument-hint: "[--scan] [--add <text>] [--list] [--clean]"
allowed-tools:
  - Read
  - Bash
  - Grep
---
<objective>
Scan project for TODO/FIXME/HACK code annotations, track manual todo items,
and maintain a TODO.md inventory for quality tracking.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--scan` — Scan all project files for TODO/FIXME/HACK annotations, write .devcortex/TODO.md
- `--add "text"` — Add a manual todo item tracked in devcortex.json
- `--list` — Show all tracked todos (default when no flags)
- `--clean` — Mark all open manual todos as done
</context>

<process>
1. Scan code for annotations:
```bash
npx devcortex todo --scan
```

2. Add a manual todo:
```bash
npx devcortex todo --add "implement error handling for edge case X"
```

3. List all todos: `npx devcortex todo`

4. Clean completed: `npx devcortex todo --clean`
</process>
