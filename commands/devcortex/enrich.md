---
name: devcortex:enrich
description: Enrich project with specialist agents and Context7 documentation
argument-hint: "[--refresh] [--clean]"
allowed-tools:
  - Bash
  - Read
---
<objective>
Generate framework-specific specialist agents and a stack profile based on detected
project technologies. Links to Context7 documentation for official framework docs.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--refresh` — Re-generate agents even if they already exist
- `--clean` — Remove all specialist agents and stack cache
</context>

<process>
1. Run: `npx devcortex enrich`
2. Review generated specialist agents in `.claude/agents/devcortex-stack-*`
3. Review stack profile in `.devcortex/stack/profile.json`
4. Use Context7 instructions to fetch official framework documentation when needed
</process>
