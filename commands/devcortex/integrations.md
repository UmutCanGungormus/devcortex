---
name: devcortex:integrations
description: Sync Jira/Figma tasks into the devcortex dashboard via MCP, and optionally auto-queue them as tasks
argument-hint: "[--source jira|figma] [--dry-run]"
allowed-tools:
  - Read
  - Bash
  - ToolSearch
---
<objective>
Pull external work items (Jira issues, Figma frames/comments) over the connected
claude.ai MCP servers, normalize them, and write them to the project's devcortex
integrations snapshot so the dashboard can display them. Depending on each
source's configured `mode`, optionally queue new items as devcortex tasks.

This skill is the bridge the dashboard server cannot cross on its own: the server
is a tokenless Node process with no MCP access, so a Claude session must do the
MCP calls and hand the results to `devcortex integrations sync`.
</objective>

<context>
`$ARGUMENTS` may contain:
- `--source jira|figma` — sync only one source (default: every source whose mode != off)
- `--dry-run` — pull + print, but do not write snapshots or queue tasks

Per-source behavior is driven by config (read it, do not ask the user):
- `integrations.jira.mode`, `integrations.jira.jql`
- `integrations.figma.mode`, `integrations.figma.file_key`
- `integrations.poll_minutes` — suggested /loop cadence

Modes: `off` (skip) · `show` (sync only) · `suggest` (sync; UI shows a per-item
Queue button) · `auto` (sync AND auto-queue each NEW item as a devcortex task).
</context>

<process>
1. Read config for each source:
   - `npx devcortex config get integrations.jira.mode`
   - `npx devcortex config get integrations.jira.jql`
   - `npx devcortex config get integrations.figma.mode`
   - `npx devcortex config get integrations.figma.file_key`
   Skip any source whose mode is `off`.

2. Read the current snapshot so you can diff for new items (auto mode):
   `npx devcortex integrations show --json`

3. For each enabled source, pull items over MCP (use ToolSearch to load the tool
   schema first, e.g. `select:mcp__claude_ai_Atlassian__*` for Jira or
   `select:mcp__claude_ai_Figma__*` for Figma; authenticate if prompted):
   - **Jira**: run a search/JQL query using the configured `jql`. Map each issue to:
     `{ "key": "...", "summary": "...", "status": "...", "statusCategory": "...", "assignee": "...", "priority": "...", "url": "...", "updated": "..." }`
   - **Figma**: pull frames/comments from `file_key`. Map each to:
     `{ "id": "...", "name": "...", "status": "...", "author": "...", "url": "...", "updated": "..." }`

4. Write the snapshot (skip on `--dry-run`). Prefer a temp file to avoid quoting issues:
   - Write the JSON array to a scratch file, then:
     `npx devcortex integrations sync --source jira --file <scratch.json> --query "<jql>" --mode <mode>`

5. AUTO mode only: for each item present now but absent from the prior snapshot
   (compare by `key`/`id`), queue a task:
   `npx devcortex new-task "<KEY>: <summary> (from <source>)"`
   Never re-queue items that already existed — dedup against step 2's snapshot.

6. Report: per source, how many items synced, how many newly auto-queued, and any
   error (also persisted into the snapshot's `error` field so the dashboard shows it).
</process>

<loop>
To keep the dashboard fresh, run this on an interval matched to config:
`/loop {integrations.poll_minutes}m /devcortex:integrations`
The dashboard reads the snapshot files every 2s, so a sync is reflected promptly.
</loop>

<notes>
- This skill makes NO destructive changes to external systems — it only reads
  Jira/Figma and writes local snapshots + (in auto mode) local devcortex tasks.
- If an MCP server is unauthenticated in a headless/cron run, record the error
  in the snapshot and exit cleanly rather than blocking.
</notes>
