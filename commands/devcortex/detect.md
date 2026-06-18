---
name: devcortex:detect
description: Re-scan project stack, framework, and infrastructure
argument-hint: "[--json] [--verbose]"
allowed-tools:
  - Bash
  - Read
---
<objective>
Re-run project detection and update .devcortex/detection.json. Shows diff of changes since last scan.
Regenerates stack commands if framework changed.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--json` — Output detection result as JSON
- `--verbose` — Show detailed detection data
</context>

<process>
1. Run: `npx devcortex detect`
2. Review detected stack, framework, features, and infrastructure
3. If framework changed, stack commands are regenerated automatically
</process>
