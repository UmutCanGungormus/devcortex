# Changelog

## 1.6.0

### Model routing profiles + visual pipeline editor
- Five model profiles (max, balanced, budget, draft, quality) route each agent to
  a model; pipeline `step` nodes can pin their own profile.
- Visual pipeline editor: `devcortex pipeline visualize <recipe> --serve` opens a
  zero-dependency node-graph editor (localhost) to author recipes - step, branch,
  filter, loop, route, join, fanout nodes, a sandboxed expression evaluator
  (`expr-eval`, no eval/Function), per-item compile preview, and a user recipe store.

### Personal agent (runs anywhere)
- `devcortex alert "<msg>"` - zero-dependency cross-platform desktop notification
  (osascript / notify-send / terminal bell); runs in any path, for scheduled routines.
- `kind:"job"` recipes - personal recurring automations (fetch -> steps -> notify)
  with no repo and no PR. Built-ins: `standup-plan` (email + calendar -> a standup
  plan) and `standup-alert`. `pipeline run`/`install` emit a job runbook a
  `/schedule` routine follows; the job's cron travels on the recipe.
- Email + calendar source normalizers (Microsoft 365 Graph shapes) so pipelines and
  jobs can ingest inbox/calendar items with reliable dedup ids + routing fields.
- `devcortex brief` - a zero-network morning digest assembled from cached data only
  (recent alerts, the activity ledger, synced integrations); `--alert` fires a
  one-line desktop notification for an 8am routine.


## 1.5.0

### Second brain — Obsidian-compatible knowledge vault
Devcortex now renders its accumulated knowledge into a browsable second brain,
without breaking the zero-dependency promise (it's only `fs` writing markdown;
Obsidian is an optional viewer, not a dependency).

- **`devcortex brain sync`** exports session-memory (decisions/entities/patterns),
  ADRs, and phases into an Obsidian vault: folders + markdown with YAML frontmatter
  and `[[wikilinks]]`, a per-project MOC and a top-level `Home.md`, with cross-links
  (decision → phase, everything → project). Open the folder in Obsidian for the
  graph view + backlinks.
- **Cross-repo one brain:** global vault at `~/devcortex-brain` (config
  `brain.vault_path`), aggregating every project under `Projects/<name>/`.
- **Safe:** notes are stamped `managed_by: devcortex`; existing unmanaged notes are
  never overwritten.
- **`devcortex brain journal [--weekly]`** turns the activity ledger + git commits
  into a dated dev-journal note.
- New `brain.enabled` / `brain.vault_path` config (+ Brain category) and a
  `/devcortex:brain` skill.

## 1.4.0

### Autonomous scheduled pipelines
Devcortex was session-triggered (`auto` only emits a runbook; `integrations` never
networks) — it couldn't wake itself. Pipelines close that gap while keeping the
no-network invariant: devcortex is the recipe engine + state + guardrails, a Claude
Code **routine** is the clock, and the routine's session is the hands (MCP + git).

- **`devcortex pipeline`** — `list/run/sync/next/record/state/enable/disable/set/install`.
  `run` emits a **runbook** the routine session follows: ingest from a source → route
  each item to the repo it belongs to → fix pipeline → **draft PR**.
- **Built-in recipes:** `sentry-triage` (unresolved Sentry errors) and `jira-assigned`
  (Jira issues assigned to you). Source-agnostic engine; recipes are pure data.
- **Cross-repo routing** (`pipeline-router.cjs`) — resolves each item to a local repo
  via an explicit routing map, else auto-matches ledger-seen repos (exact basename,
  then fuzzy). Unresolved items are quarantined, never silently guessed.
- **Source normalization** (`pipeline-sources.cjs`) — Sentry + Jira payloads → a
  compact shape with a reliable dedup id and routing field (e.g. Jira projectKey from
  the key prefix).
- **State is global** (`~/.devcortex/pipelines/`) so a run spans repos and dedups
  across scheduled fires.
- **Guardrails:** off by default (`pipeline enable`), per-run item cap, **draft PRs
  only / never merge / never force-push**, dedup, overlap guard, and a
  `pipelines.enabled` master kill-switch.
- **`pipeline install <recipe> --cron`** prints the `/schedule` routine spec.
  New `/devcortex:pipeline` skill documents the runbook the routine follows.

## 1.3.0

### Learning loop (Hermes-style closed loop)
Devcortex now accumulates knowledge across sessions instead of re-deriving it each phase.

- **Session memory wired in.** `session-memory.cjs` (decisions / entities / patterns)
  was fully written but dead — only referenced in the README. It is now injected into
  `plan` / `execute` / `review` prompts (mirroring the error-pattern feedback path) and
  written back by the executor/reviewer agents via a new `devcortex memory` command
  (`record-decision|record-entity|record-pattern|show|clear`). Gated by `memory.enabled`
  (default on; only an explicit `false` disables).
- **Experience-mined skills.** New `devcortex skills mine` reads the activity ledger +
  error history and surfaces recurring, mostly-successful workflows (≥3 occurrences, ≥60%
  success) as candidate skills. Suggestion-only by default (`.devcortex/skill-candidates.md`);
  `--write` (or `skills.auto_mine`) promotes them to `/stack:learned-*` commands, and
  `complete` auto-mines on phase completion when `skills.auto_mine` is on.
- **Ledger full-text search + recall.** `ledger.search()` on both backends — sqlite uses an
  FTS5 external-content table + insert trigger (idempotent setup, one-time rebuild backfill),
  falling back to `LIKE` when FTS5 is unavailable; JSONL uses a bounded substring scan.
  New `devcortex recall <query>` prints a digest of matching prior work, and `new-task`
  auto-injects a recall digest so a fresh task inherits relevant prior context.
- **Config:** new `memory.enabled`, `skills.auto_mine`, `ledger.fts` keys (+ Memory / Skills /
  Ledger categories). Zero new runtime dependencies (`node:sqlite` + `fs`).

## 1.2.0

### Dashboard integrations (Jira / Figma)
- **Per-project external task sources.** `devcortex integrations sync|show|clear`
  caches normalized Jira issues / Figma frames (pulled over the connected
  claude.ai MCP by a Claude session) into `.devcortex/integrations/*.json`; the
  dashboard renders them in an Integrations card. Per-source `mode`
  (`off|show|suggest|auto`) and `jql` are project config; `auto` auto-queues new
  items as devcortex tasks. New `/devcortex:integrations` skill + `integrations.*`
  config keys and default state.

### Human-in-the-loop on the dashboard
- **Checkpoint bridge.** Devcortex flows can surface a blocking question on the
  dashboard ("Awaiting input" banner) and receive the answer back: agent posts via
  `devcortex checkpoint --ask`, the dashboard GETs it and POSTs the answer. Awaiting
  state shows as a per-project tab badge + fleet flag + desktop alert.
- **`checkpoint.route` config** (`auto|dashboard|native`, default `auto`): route
  devcortex-flow planning questions to the dashboard even in interactive sessions.
  `auto` keeps today's TTY-detect behavior (headless→dashboard, interactive→native).
- **Dismiss** a pending checkpoint from the banner (✕) without answering.
- **Stale-checkpoint TTL** so a dead agent's checkpoint self-expires (35 min) and
  stops showing a phantom question.
- Fix: the checkpoint answer POST now includes `project`, so answering works in
  global/multi-project mode (was a 403); `checkpoint-timeout` is emitted on stdout.

### Dashboard UI
- **Tabbed mission-control layout** — the 19 cards are grouped into 4 section tabs
  (Overview / Activity / Cost / Tools), one pane visible at a time (persisted in
  localStorage), cutting vertical scroll to a single screen. Hidden panes still
  receive live updates.
- **Command panel** (Tools tab) — run a `devcortex` subcommand from the browser and
  stream its stdout/stderr live over the existing WebSocket. Subcommands-only
  (validated against the command registry; argv array, never a shell), reusing the
  `/api/action` CSRF + project-allowlist guards. SIGTERM timeout + output byte cap.
- **Close session** ✕ on each project card — clears lock, stops auto, drops a pending
  checkpoint, and demotes a running phase to idle (does not kill an external agent).
- The live "active" dot now also lights for an active standalone new-task pipeline
  (not just running phases/auto/lock).
- Control Plane buttons get hover tooltips + readability bump; CLI JSON output is
  pretty-printed; integration item links use a readable color on the dark theme.

### Fixes
- `config get <key>` now prints the value over a pipe (non-TTY) instead of `null`,
  so scripts/skills can actually read config (this had silently broken
  `checkpoint.route` routing).

## 1.1.0

### Critical fix
- **Enforcement gate restored.** `hooks/pre-tool-use.sh` had an `EXIT` trap that
  ran `exit 0`, silently overriding every `exit 2` block decision — the
  git-commit gate, push gate, phase mutation gate, and state-file guard were all
  no-ops, so nothing was ever actually blocked. The trap is now cleanup-only,
  the timeout watchdog is fail-closed (`exit 2`), and the watchdog's fds are
  redirected so it no longer adds ~5s of latency to every tool call. **Behavior
  change:** mutations/commits that previously slipped through are now blocked per
  the documented pipeline rules. `npm/pnpm/yarn run <script>` is phase-gated
  (test/lint/typecheck/check/format stay allow-listed).

### Correctness
- **Ground-truth verification.** Spot-check and per-task verification now require
  key/task files to be actually committed in git (not merely present on disk).
- **Adversarial verification.** `devcortex verify` appends a mandatory refutation
  pass — each must_have must survive an attempt to prove it is NOT met before it
  can be marked verified. Disable with `--no-adversarial`.

### Speed
- **Real parallel wave execution.** `execute` fans out a full executor prompt per
  independent plan in a wave, isolates each in its own git worktree, and emits an
  explicit orchestration contract; `execute --wave-join W` merges, spot-checks,
  records `wave-status-{W}.json`, and advances or re-queues failures.
  `--no-wave-isolation` opts out.
- **Phase manifest cache** — plan/wave discovery no longer re-reads every PLAN
  body on each command.

### Dashboard (global control plane)
- `devcortex dashboard --browser --global` — tabbed multi-project view + fleet
  overview, desktop alerts, live log, active-agent indicator, per-plan actions,
  git diff, cost analytics, docs viewer/editor, Composer (queue task / inbox
  note), Cmd-K palette, roadmap flow, quality timeline.
- **Fixed a WebSocket handshake bug** (corrupted RFC 6455 GUID) that made the
  browser dashboard/storm/design servers reject every connection; plus IPv4
  loopback and query-string routing fixes.
- Secure control endpoints: action allowlist (no shell), origin + custom-header
  CSRF guards, path-traversal guards, project allowlist.

### Human-in-the-loop
- **Checkpoint gate.** `devcortex checkpoint --ask '<json>'` blocks for human
  input and resumes on answer; answerable live from the dashboard.

### Skills & specialists
- `devcortex enrich` now generates model-triggered Claude Code Skills
  (`.claude/skills/devcortex-<framework>/`) from stack knowledge, and embeds
  anti-patterns / common bugs / verification rules into specialist agents.

### Notes
- After upgrading, run `devcortex upgrade` (or re-init) in existing projects to
  refresh their copied `.devcortex/hooks` with the enforcement fix.

## 1.0.0
- Initial release.
