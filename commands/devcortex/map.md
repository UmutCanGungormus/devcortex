---
name: devcortex:map
description: Run codebase mapper with 4 focus agents
argument-hint: "[--focus tech|arch|quality|concerns]"
allowed-tools:
  - Read
  - Write
  - Glob
  - Grep
  - Bash
  - Task
---
<objective>
Spawn 4 mapper agents to analyze the codebase from different perspectives (tech, architecture, quality, concerns).
Generates 7 documents in .devcortex/codebase/ including a security scan.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--focus tech` — Focus on technology stack and dependencies
- `--focus arch` — Focus on architecture and patterns
- `--focus quality` — Focus on code quality and test coverage
- `--focus concerns` — Focus on risks, debt, and security concerns
</context>

<process>
1. Run the devcortex CLI to map the codebase:
```bash
npx devcortex map $ARGUMENTS
```

2. The CLI spawns 4 focus agents that analyze the codebase in parallel. Wait for all agents to complete.

3. Review the generated documents in .devcortex/codebase/. Present a summary of key findings from each focus area, highlighting any security concerns.
</process>
