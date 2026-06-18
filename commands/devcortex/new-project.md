---
name: devcortex:new-project
description: Detect project, map codebase, and choose next step
argument-hint: "[--answers <json>]"
allowed-tools:
  - Read
  - Write
  - Bash
  - AskUserQuestion
---
<objective>
Set up Devcortex for an existing or new project. Detects your stack, maps the codebase, then asks what you want to do next.
</objective>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex new-project` FIRST — before reading code, before analyzing, before suggesting fixes
2. READ the full output — it contains step-by-step instructions specific to this project's stack
3. FOLLOW the nextAction field — copy the exact command, do not modify it
4. If output shows an ERROR: follow the recovery path in the output, do NOT debug manually
5. If output shows a CHECKPOINT: use AskUserQuestion, do NOT pick options yourself

CONSEQUENCE OF SKIPPING: Pipeline tracks state, creates audit trails, spawns specialized agents,
and injects framework-specific expertise. Skipping it means: no state tracking, no audit trail,
no specialized agents, no framework guidance, potential data loss in .devcortex/ state.
</critical-rules>

<process>
1. Run the detection:
```bash
npx devcortex new-project
```

2. Read the CLI output. It will contain project detection results (stack, type, sibling projects).

3. IMPORTANT: Use the **AskUserQuestion** tool to present the goal question to the user. Format:

```
Use AskUserQuestion with these parameters:
- question: The detection summary + "What do you want to do?"
- options: ["Story — Start a story (multi-phase feature or milestone)", "Task — Work on a specific task", "Quick — Quick fix or small change"]
```

The user will select one of the options via the interactive UI at the bottom of the screen.

4. After the user selects, run the finalize step with their choice:
```bash
npx devcortex new-project --answers '{"goal":"story","name":"ProjectName"}'
```

Replace `"story"` with `"task"` or `"quick"` based on what the user selected.
Replace `"ProjectName"` with the project name (use the detected framework name or ask).

5. The CLI will set up the project and suggest the next command:
   - Story → `/devcortex:story "v1.0 Feature title"`
   - Task → `/devcortex:new-task "description"`
   - Quick → `/devcortex:quick "description"`
</process>
