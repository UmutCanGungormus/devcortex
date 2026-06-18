---
name: devcortex:upgrade
description: Check for and apply Devcortex updates
allowed-tools:
  - Read
  - Bash
---
<objective>
Check if a newer version of devcortex is available and show upgrade instructions.
</objective>

<process>
1. Run: `npx devcortex upgrade`
2. Devcortex will:
   - Check the cached update status from `.devcortex/.update-check.json`
   - Show current vs latest version if an update is available
   - Provide the exact command to run for upgrading
   - Clear the update notification from the statusline
3. If already up to date, confirms the current version.
4. If an upgrade is needed, always use `npx devcortex@latest update` (the @latest flag is critical to bypass npx cache).
</process>
