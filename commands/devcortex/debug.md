---
name: devcortex:debug
description: Debug an issue with structured hypothesis-driven investigation
argument-hint: '"description" [--list] [--resume <session-id>]'
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
  - Agent
  - AskUserQuestion
---
<objective>
Structured debugging using the devcortex-debugger agent's 4-phase scientific method:
Observe → Hypothesize → Test → Conclude.
Works independently of the phase pipeline — usable for any bug at any time.
</objective>

<context>
`$ARGUMENTS` contains the issue description or optional flags:
- `"description"` — Start a new debug session for the described issue
- `--list` — List all existing debug sessions with resolved/active status
- `--resume <session-id>` — Resume a prior debug session from stored state
- Debug sessions persist in `.devcortex/debug/` for cross-session continuity
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex debug $ARGUMENTS` FIRST
2. READ the full output — it contains the debugger agent prompt
3. Spawn the `devcortex-debugger` subagent (subagent_type: "devcortex-debugger") with the provided prompt
4. The debugger agent will use a systematic 4-phase approach
5. Maximum 3 hypotheses before escalating to user
6. If the debug session resolves, the agent writes `## DEBUG RESOLVED`
7. If unresolvable, the agent writes `## EXECUTION FAILED` for user review
</critical-rules>

<process>
1. Describe the issue to start debugging:
```bash
npx devcortex debug "error description or symptoms"
```

2. Spawn the `devcortex-debugger` agent with the provided prompt

3. The debugger will:
   - Gather symptoms (5 key questions: expected/actual/errors/timeline/reproduction)
   - Form hypotheses (max 3)
   - Test each hypothesis systematically
   - Conclude with root cause and fix

4. Review the debug session in `.devcortex/debug/`

5. If the fix requires code changes, run `/devcortex:execute` or `/devcortex:quick` to implement
</process>
