---
name: devcortex:pipeline
description: Run an autonomous pipeline — pull work from a source, route each item to its repo, fix it, and open a draft PR
argument-hint: "<recipe-name> [--dry-run]"
allowed-tools:
  - Read
  - Bash
  - ToolSearch
---
<objective>
Execute one autonomous pipeline end-to-end by following the runbook that
`devcortex pipeline run` emits. A pipeline pulls work items from a source (Sentry
errors, Jira-assigned issues, ...), routes each item to the local repo it belongs
to, runs the fix pipeline there, and opens a DRAFT PR.

Devcortex never touches the network: it is the recipe engine + state + guardrails.
This skill (usually driven by a scheduled Claude Code routine) is the hands — it
makes the MCP calls and the git operations the runbook asks for. This is the same
"session-does-MCP, devcortex-does-state" bridge as `devcortex:integrations`.
</objective>

<context>
`$ARGUMENTS` = the recipe name (e.g. `jira-assigned`, `sentry-triage`), plus
optional `--dry-run` to print the runbook without marking a run in progress.

Recipes are off by default and gated by guardrails. Read state; do not ask the user.
</context>

<process>
1. Get the runbook: `npx devcortex pipeline run <recipe> --json` (or `--dry-run` to
   preview). If it errors with `disabled`, stop — the operator must
   `devcortex pipeline enable <recipe>` first. If `run-in-progress`, stop.

2. Follow the runbook's steps IN ORDER. It will tell you to:
   a. **Ingest** — load the source's MCP tools (ToolSearch, e.g.
      `select:mcp__*Sentry*` or `select:mcp__claude_ai_Atlassian__*`), run the
      given query, normalize the raw items to a JSON array (each with the dedup
      key + the routing field the runbook names), then:
      `npx devcortex pipeline sync <recipe> --items '<json>' --query '<q>'`
      (prefer writing the JSON to a scratch file to avoid shell quoting issues).
   b. **Loop** up to the per-run cap: `npx devcortex pipeline next <recipe> --json`
      → `{ item, repo }` or `{ done: true }`.
      - `done` → go to step 3.
      - `repo` null → `npx devcortex pipeline record <recipe> --processed <id>
        --outcome '{"status":"quarantined"}'` and continue.
      - else `cd <repo>` and run the fix sequence the runbook lists
        (`new-task --light --parallel` → `auto` → `ship --pr --draft`).
   c. **PR only if verify passed.** Draft only. Never merge, squash, or force-push.
   d. Record each outcome: `npx devcortex pipeline record <recipe> --processed <id>
      --outcome '{"status":"pr-opened","pr":"<url>","repo":"<path>"}'`.

3. Finish: `npx devcortex pipeline record <recipe> --cursor now` (ends the run),
   then report a summary: processed / quarantined / PRs opened.
</process>

<guardrails>
- Never exceed the runbook's per-run item cap.
- DRAFT PRs only; never merge/squash/force-push; never touch `main`.
- If a repo's fix fails verification twice, quarantine the item and move on.
- Check `npx devcortex progress --cost` between items; stop at the budget ceiling.
- Kill-switch: `devcortex pipeline disable <recipe>` or config `pipelines.enabled=false`.
</guardrails>

<schedule>
To run this unattended, create a Claude Code routine (via /schedule) using the spec
from `npx devcortex pipeline install <recipe> --cron "<expr>"`. The routine fires on
that cadence and its session runs this skill.
</schedule>

<notes>
- Read-only against source systems (Sentry/Jira); the only writes are DRAFT PRs and
  local devcortex state.
- If an MCP server is unauthenticated in a headless/cron run, record the failure via
  `pipeline record --outcome` and exit cleanly rather than blocking.
</notes>
