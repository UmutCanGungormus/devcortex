---
name: devcortex:config
description: Configure devcortex settings
argument-hint: "[set|get|list|reset|docs|export|import] [--global] [--category X]"
allowed-tools:
  - Read
  - Write
  - Bash
  - AskUserQuestion
---
<objective>
Configure devcortex settings at project or global level. Manage configuration values, export/import settings, and view documentation for available options.
When no subcommand is given, launches an interactive menu.
</objective>

<context>
`$ARGUMENTS` contains an optional subcommand and flags:
- `set <key> <value>` — Set a configuration value
- `get <key>` — Get a configuration value
- `list` — List all configuration values
- `reset` — Reset configuration to defaults
- `docs` — Show configuration documentation
- `export` — Export configuration to file
- `import <file>` — Import configuration from file
- `--global` — Apply to global config instead of project config
- `--category X` — Filter list/docs output to a specific category
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex config $ARGUMENTS` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the devcortex CLI to manage configuration:
```bash
npx devcortex config $ARGUMENTS
```

2. If no subcommand was given, the CLI shows an interactive menu. Follow the prompts.

3. For `set`/`reset`: confirm the change was applied and validated against the schema. For `list`/`get`/`docs`: present the output to the user.
</process>
