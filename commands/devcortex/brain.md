---
name: devcortex:brain
description: Render devcortex's accumulated knowledge into an Obsidian-compatible vault you can browse (graph, backlinks, folders)
argument-hint: "[sync|journal|open] [--weekly]"
allowed-tools:
  - Read
  - Bash
---
<objective>
Turn devcortex's accumulated engineering knowledge — session-memory decisions,
entities and patterns, ADRs, and phases — into an Obsidian-compatible vault of
linked markdown notes, so it can be browsed as a "second brain" (graph view,
backlinks, folders). The vault is just folders + markdown with YAML frontmatter
and `[[wikilinks]]`; Obsidian is an optional viewer. Zero dependencies — only
Node's `fs`, so devcortex's no-npm-dependency promise is preserved.
</objective>

<context>
`$ARGUMENTS`:
- `sync` (default) — export the current project's knowledge into the vault.
- `journal [--weekly]` — write a dated dev-journal note from the ledger + git.
- `open` — print the vault path to open in Obsidian.

The vault is global (spans every repo) at `~/devcortex-brain` unless
`brain.vault_path` is set. devcortex only writes/overwrites notes it stamps with
`managed_by: devcortex`; your own notes in the vault are never touched.
</context>

<process>
1. Sync the current project:
   `npx devcortex brain sync`
   This writes `Home.md`, a per-project MOC (`Projects/<project>.md`), and notes
   under `Projects/<project>/{Decisions,ADRs,Phases,Entities}` with cross-links
   (decision → phase, everything → project).

2. (Optional) Write today's dev journal from the activity ledger + git commits:
   `npx devcortex brain journal`            # today
   `npx devcortex brain journal --weekly`   # last 7 days

3. Tell the user where to look:
   `npx devcortex brain open`
   → "Open <path> in Obsidian (Open folder as vault)" to browse the graph.
</process>

<notes>
- Run `brain sync` after meaningful milestones (phase complete, ADR added) to
  keep the vault current — or schedule it like any other routine.
- The vault is plain markdown: readable and greppable even without Obsidian.
- Nothing here touches the network or requires the Obsidian app.
</notes>
