---
name: devcortex:update
description: Update devcortex tool files while preserving project state
argument-hint: "[--check]"
allowed-tools:
  - Read
  - Bash
---
<objective>
Update devcortex's hooks, agents, and commands to the latest version without losing project state (devcortex.json, phases, roadmap, etc.).
</objective>

<process>
1. Run: `npx devcortex@latest update`
2. Devcortex will:
   - Backup devcortex.json to devcortex.json.pre-update
   - Update hook scripts (.devcortex/hooks/)
   - Update agent definitions (.claude/agents/)
   - Update command files (.claude/commands/devcortex/)
   - Migrate devcortex.json schema (add new fields, preserve existing)
   - Regenerate STATE.md
3. All project data is preserved: phases, plans, roadmap, research, quick tasks.
</process>
