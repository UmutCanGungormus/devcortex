```
  ╔═══════════════════════════════════════════════════════════╗
  ║                                                           ║
  ║   ████  █████ █   █  ████  ███  ████  █████ █████ █   █     ║
  ║   █   █ █     █   █ █     █   █ █   █   █   █      █ █      ║
  ║   █   █ ███   █   █ █     █   █ ████    █   ███     █       ║
  ║   █   █ █      █ █  █     █   █ █  █    █   █      █ █      ║
  ║   ████  █████   █    ████  ███  █   █   █   █████ █   █     ║
  ║                                                           ║
  ║   AI workflow orchestrator for Claude Code                ║
  ║                                                           ║
  ╚═══════════════════════════════════════════════════════════╝
```

<p align="center">
  <a href="https://www.npmjs.com/package/devcortex"><img alt="npm" src="https://img.shields.io/npm/v/devcortex?color=2ea44f&label=npm"></a>
  <img alt="node" src="https://img.shields.io/badge/node-%E2%89%A522-green">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-brightgreen">
  <img alt="platform" src="https://img.shields.io/badge/platform-Claude%20Code-8A2BE2">
</p>

**Devcortex turns Claude Code into a senior engineering team.** It orchestrates a team of specialized AI agents through a structured lifecycle — research → plan → build → review → verify — and a hard pipeline gate keeps Claude from skipping steps. You ship production-grade code, not demo-ware.

`48 commands` · `13 core + 22 specialist agents` · `10 hooks` · `parallel multi-task` · `activity ledger` · `learning loop` · `autonomous pipelines` · `visual pipeline editor` · `Obsidian second brain` · `zero dependencies`

```bash
npx devcortex init
```

---

## Contents

- [Why Devcortex](#why-devcortex)
- [Quick Start](#quick-start)
- [Work Hierarchy](#work-hierarchy) — quick · task · story · project
- [Parallel Multi-Task & Activity Ledger](#parallel-multi-task)
- [How It Works](#how-it-works) — agents, state machine, enforcement, stack intelligence
- [Quality Gates](#quality-gates) — research, plans, tests, execution audit
- [Operating the Pipeline](#operating-the-pipeline) — auto mode, dashboard, cost, review
- [Command Reference](#command-reference)
- [Plugins & Configuration](#plugins--configuration)
- [Tutorial](#tutorial-build-your-first-feature)
- [Architecture](#architecture)
- [Requirements & License](#requirements)

---

## Why Devcortex

Claude Code is powerful but unstructured. You start building, lose context mid-session, forget what was decided, skip verification, and end up with code that demos well but breaks in production. There's no audit trail and nothing stops a step from being skipped.

**Devcortex adds structure without friction.** Every step produces artifacts. Every decision is tracked. Every phase is verified before the next begins. And a four-layer gate makes code review *non-bypassable*.

```
/devcortex:new-project  →  Detects your stack, maps your codebase
/devcortex:story        →  Researches the domain, builds a phased roadmap
/devcortex:discuss      →  Captures architectural decisions before coding
/devcortex:plan         →  Produces verified execution plans with TDD
/devcortex:execute      →  Builds with per-task commits and deviation handling
/devcortex:review       →  Two-stage review: spec compliance + code quality
/devcortex:verify       →  3-level verification against must-haves
/devcortex:complete     →  Advances to the next phase with an audit trail
```

---

## Quick Start

```bash
npx devcortex init
```

That's it. Devcortex detects your project (Laravel, Next.js, Django, FastAPI, Flask, Go, Rails — 15+ frameworks), registers its agents, installs the pipeline hooks, generates framework-specific stack commands, and is ready to drive.

```bash
/devcortex:new-project           # Detect stack, map codebase
/devcortex:story "v1.0 MVP"      # Start a milestone with research + roadmap
/devcortex:progress              # Where am I? What's next?
```

> **Requirements:** Node.js 22+ and [Claude Code](https://docs.claude.com/claude-code). Zero runtime dependencies.

---

## Work Hierarchy

Four levels of work, from lightweight to comprehensive — pick the ceremony that fits the job:

| Level | Command | Pipeline | Duration |
|-------|---------|----------|----------|
| **Quick** | `/devcortex:quick "fix bug"` | plan → execute → review → commit | Minutes |
| **Task** | `/devcortex:new-task "add Stripe"` | discuss → plan → execute → review → verify | Hours |
| **Story** | `/devcortex:story "v1.0 MVP"` | research → requirements → roadmap → phases | Days/Weeks |
| **Project** | `/devcortex:new-project` | detect → map → suggest next step | One-time |

### Quick tasks — skip the ceremony

```bash
/devcortex:quick "fix the login redirect bug"        # plan → execute → review → commit
/devcortex:quick --full "add rate limiting to API"   # + verification gate
```

### Significant tasks — full pipeline

```bash
/devcortex:new-task "add payment integration with Stripe"
/devcortex:new-task --light "fix auth redirect"      # skip discuss + verify (research + review still mandatory)
/devcortex:new-task --continue                       # resume the focused task
/devcortex:new-task --continue 2                     # advance a specific task by number
/devcortex:new-task --promote 1                      # promote a task into a roadmap phase
```

### Stories — organize significant work

A story is a milestone. Devcortex researches the domain with parallel agents, generates requirements with REQ-IDs, builds a phased roadmap, then guides execution phase by phase.

```bash
/devcortex:story "v1.0 MVP"
/devcortex:story --continue        # resume current step
/devcortex:story --list            # list all stories
/devcortex:story --status          # show progress
/devcortex:story --complete        # complete story, bump version
```

---

## Parallel Multi-Task

Devcortex runs **multiple tasks at once**, each isolated in its own git worktree + branch (`devcortex/task-NN-slug`) so concurrent executors never collide on the same files. Claude drives each task's pipeline in a background Task; you switch focus, watch progress, and merge as each lands.

```bash
/devcortex:parallel "add rate limiting" "fix CSV export" "upgrade logger"  # fan out, one worktree each
/devcortex:new-task "refactor auth" --parallel    # opt a single task into its own worktree
/devcortex:new-task --switch 3                     # change which task bare --continue targets
/devcortex:new-task --status                       # ledger-backed digest of every active task
/devcortex:new-task --merge 3                      # merge task 3's branch back, remove its worktree
```

Sequential (non-`--parallel`) tasks keep the original one-at-a-time guard — they share the main working tree, so only one runs at a time. Parallel isolation requires a git repository.

### Activity ledger — efficient session resume

Every task step is recorded to a cross-session **activity ledger**, scoped by project path + task. A fresh session reads a compact digest — last step reached, files touched, open failures, artifacts — instead of re-scanning every `.devcortex/` artifact, so context is spent on the work, not on rediscovery.

```bash
/devcortex:new-task --status     # "Task #2 — last step: execute, 4 files touched, 1 open failure …"
/devcortex:ledger --recent       # inspect activity (--task N, --projects, --sql "SELECT …")
```

The ledger stores **summaries and artifact pointers, never full transcripts** — the heavy content stays in the `.md` artifacts on disk. A single global store at `~/.devcortex/` spans every project.

#### Dual backend — zero-dependency by design

The ledger auto-selects its storage to preserve Devcortex's zero-dependency promise, and the rest of the codebase only ever calls `record()` / `resume()` regardless of which is live:

| Backend | When it's used | Properties |
|---------|----------------|------------|
| **`node:sqlite`** | Node ≥ 23.4 (unflagged), or 22.5+ with `--experimental-sqlite` | Indexed, `WAL` + `busy_timeout` — multiple parallel task processes write concurrently without contention |
| **JSONL fallback** | older / flagged Node | Append-only `ledger.jsonl` with a bounded reverse scan (last 5 000 lines) |

The ledger **never throws** — on any failure it degrades to a no-op so recording is always safe to call. It's an optimization, not a hard dependency of the pipeline.

#### Schema (SQLite backend)

```sql
-- activity: one row per subagent step
CREATE TABLE activity (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL,        -- realpath of the project (the scope key)
  task        INTEGER,              -- task number, or NULL for phase-level work
  phase       TEXT,
  agent       TEXT,                 -- which specialist ran (e.g. devcortex-executor)
  step        TEXT,                 -- discuss | plan | execute | review | verify …
  action      TEXT,
  files       TEXT,                 -- JSON array of touched paths
  summary     TEXT,
  tokens_in   INTEGER DEFAULT 0,
  tokens_out  INTEGER DEFAULT 0,
  status      TEXT,                 -- ok | fail | error | stuck …
  ts          TEXT NOT NULL         -- ISO-8601
);
CREATE INDEX idx_activity_project_task ON activity(project, task);

-- artifacts: pointers to the .md outputs each step produced
CREATE TABLE artifacts (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  project  TEXT NOT NULL,
  task     INTEGER,
  kind     TEXT,                    -- research | plan | summary | verification | context
  path     TEXT,
  digest   TEXT,
  ts       TEXT NOT NULL,
  UNIQUE(project, task, kind, path)
);

-- meta: schema versioning
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
```

The JSONL fallback mirrors these rows as newline-delimited JSON in `ledger.jsonl` (+ `ledger-artifacts.jsonl`).

#### Resume digest

`resume()` folds a task's timeline into a compact object — `lastStep`, `lastAgent`, ordered `steps`, deduped `filesTouched`, open `failures`, `artifacts`, event count and token totals — which `renderDigest()` turns into a markdown block injected into a fresh session.

#### Environment variables

| Variable | Effect |
|----------|--------|
| `DEVCORTEX_LEDGER_DIR` | Override the store location (default `~/.devcortex/`; mainly for tests) |
| `DEVCORTEX_LEDGER_BACKEND=jsonl` | Force the JSONL backend even when `node:sqlite` is available |

> **Read-only SQL:** `/devcortex:ledger --sql` (and the raw query API) reject anything that isn't a `SELECT` — no writes through the query path.

---

## How It Works

### A team of specialist agents

Devcortex doesn't treat Claude as a single generalist — it orchestrates 13 core agents, each with a focused role:

| Agent | Role | What it does |
|-------|------|--------------|
| **Researcher** | Investigation | Analyzes technology, architecture, security, testing |
| **Synthesizer** | Consolidation | Merges parallel research into actionable recommendations |
| **Planner** | Architecture | Creates execution plans with dependency graphs and wave assignments |
| **Checker** | Validation | Validates plans across 8 quality dimensions |
| **Executor** | Implementation | Builds with TDD, atomic commits, and a checkpoint protocol |
| **Reviewer** | Code quality | Reviews for DRY, over-engineering, framework best practices |
| **Spec Reviewer** | Compliance | Verifies the implementation matches plan requirements exactly |
| **Verifier** | Verification | 3-level depth checks: exists, substantive, wired |
| **Debugger** | Debugging | 4-phase scientific method with hypothesis tracking |
| **Mapper** | Analysis | Deep codebase analysis (stack, architecture, quality) |
| **Test Generator** | Testing | Generates tests from plan requirements and implementation summaries |
| **Requirements Generator** | Requirements | Structured requirements with acceptance criteria from research |
| **Roadmap Architect** | Roadmap | Strategically-phased roadmap with dependency analysis |

On top of these, Devcortex generates **up to 22 stack-specific specialist agents** for your framework (see [Stack Intelligence](#stack-intelligence)).

### Deterministic state machine

Progress runs through a state machine with 21 statuses and strict transition rules:

```
pending → discussing → discussed → planning → planned → executing → executed
                                                            ↓
                                  reviewing → reviewed → verifying → verified → complete
```

Every command knows what comes next, and `/devcortex:progress` always points to the right step. Dangerous regressions (e.g. `verified` back to `discussing`) are hard-blocked at the FSM level.

### Pipeline enforcement — four-layer defense

Devcortex doesn't just *suggest* the next step — it **enforces** it:

1. **Prompt injection** — `user-prompt-submit.sh` injects `<HARD-GATE>` reminders when review is pending
2. **CLI gates** — `requirePassedReview()` blocks completion without `status: passed` in `REVIEW.md` — no `--force` bypass
3. **Git commit hook** — `pre-tool-use.sh` blocks `git commit` during post-execution phases without a passed review
4. **State machine** — the `executed → verifying` shortcut is removed; the review step cannot be skipped

Code review is mandatory in **every** pipeline (quick, light, standard, story). Claude cannot bypass it.

### Stack Intelligence

Devcortex auto-detects your stack and generates **technology-specific specialist agents**:

- **9 frameworks with specialist agents** — Laravel (Eloquent Expert, Artisan Specialist), Next.js (App Router Expert, RSC Specialist), Django (ORM Expert, DRF Specialist), FastAPI, React Native (Navigation Expert, Expo Specialist), NestJS, Vue.js, Express, SvelteKit
- **15+ frameworks detected** — also Flask, Rails, Flutter, Spring Boot, Astro, and more
- **3-layer expertise** — static patterns + specialist agents + Context7 live documentation
- **Infrastructure detection** — Docker, CI/CD, monorepo tools, Python ecosystem
- **Auto-generated `/stack:*` commands** — e.g. `/stack:migrate`, `/stack:test`

```bash
/devcortex:enrich                  # generate specialist agents + stack profile (Context7 docs)
/devcortex:detect                  # re-scan stack and infrastructure
/devcortex:detect --json           # machine-readable detection output
```

---

## Quality Gates

Devcortex scores work at each stage and sends anything below threshold back for another pass.

### Deep research gate

Research depth is scored on 7 dimensions (word depth, section structure, version specificity, source credibility, risk awareness, actionable recommendations, code examples) before planning is allowed:

| Profile | Threshold | For |
|---------|-----------|-----|
| `quick` | 25 | bug fixes, small changes |
| `standard` | 45 | features, refactors |
| `deep` | 65 | major features, migrations, security |

Executors can trigger focused **micro-research** mid-task via the `devcortex-researcher` agent. Shallow analysis never reaches planning.

### Plan quality scoring

Plans are scored on 6 dimensions before execution; cross-plan analysis flags files touched by multiple plans (merge-conflict risk):

| Dimension | Weight | Checks |
|-----------|--------|--------|
| Coverage | 20 | Are all requirements addressed? |
| Task Completeness | 20 | Do tasks have behavior, action, verify, done? |
| Dependency Soundness | 15 | Are file dependencies consistent? |
| TDD Presence | 15 | Do tasks specify test behaviors? |
| Scope Control | 15 | Within bounds (≤8 files, 2–4 tasks)? |
| Specificity | 15 | Are file paths explicit, not vague? |

### Closed-loop test feedback

The executor reads live test status from `.devcortex/.test-bridge.json` and reacts:

| Status | Failures | Action |
|--------|----------|--------|
| `all-passing` | 0 | continue |
| `minor-failures` | <20% | continue with caution |
| `concerning` | 20–50% | review failures |
| `critical` | >50% | **STOP and fix** |

### Post-execution audit

Before a phase completes, an execution audit scores the result: plan completion (30%), self-check passed (25%), file existence (25%), must-haves addressed (20%).

### Wave-aware execution

Plans tagged `wave: N` in frontmatter are grouped. When a wave holds multiple independent plans, `execute` fans them out: it builds a full executor prompt **per plan**, isolates each in its own git worktree (default), and emits an explicit **orchestration contract** so all executors spawn in a single turn and run concurrently — instead of dripping one plan per invocation. A **join** step then merges each worktree, spot-checks each plan, records per-plan pass/fail to `wave-status-{W}.json`, and re-queues only the failures.

```bash
/devcortex:execute                       # wave-aware: parallel plans fan out into concurrent executors
/devcortex:execute --wave-join 1         # merge + spot-check + advance after a parallel wave finishes
/devcortex:execute --no-wave-isolation   # run parallel plans in the shared tree (no per-plan worktree)
/devcortex:execute --worktree            # single-plan isolated worktree branch, merge on success
```

The wave manifest is cached per phase (`.manifest.json`, keyed by file mtimes) so plan/wave discovery no longer re-reads every PLAN body on each command.

---

## Operating the Pipeline

### Auto mode

```bash
/devcortex:auto                    # autonomous execution across phases
/devcortex:auto --dry-run          # preview the runbook without executing
/devcortex:auto --phase 3          # start from a specific phase
/devcortex:auto --stop             # stop auto mode, release the lock
```

Auto mode chains discuss → plan → execute → review → verify → complete → next phase, with budget limits and cost projection, stuck detection and timeout tiers, an error-recovery decision tree, and loop detection (same step fails 3× → stop).

### Two-stage review

```bash
/devcortex:review                  # both passes
/devcortex:review --spec-only      # does the implementation match the plan?
/devcortex:review --quality-only   # DRY, patterns, best practices
```

- **Pass 1 — Spec compliance:** the spec-reviewer extracts every `must_have` from the plans and verifies each against the implementation → `SPEC-REVIEW.md` (PASS/FAIL/PARTIAL per requirement).
- **Pass 2 — Code quality:** the reviewer checks DRY violations, over-engineering, anti-patterns, framework best practices → `REVIEW.md`.

### Dashboard & observability

```bash
/devcortex:dashboard               # TUI dashboard
/devcortex:dashboard --browser     # web dashboard (live WebSocket updates)
/devcortex:dashboard --watch       # auto-refresh TUI every 3s
/devcortex:dashboard --json        # machine-readable output
```

Shows phase progress, cost tracking, timeout status, lock state, and recent events.

### Cost tracking

```bash
/devcortex:progress --cost                       # budget status
/devcortex:config set budget.ceiling_usd 50      # spending ceiling
/devcortex:config set budget.mode hard-stop      # warn | pause | hard-stop
```

### Stuck detection

| Tier | Default | What happens |
|------|---------|--------------|
| **Soft** | 20 min | "Consider wrapping up" |
| **Idle** | 5 min no progress | "Agent may be stuck" |
| **Hard** | 45 min | "Commit WIP and stop" |

### Session management

```bash
/devcortex:pause                   # save session state for later
/devcortex:resume                  # restore session context
/devcortex:recover                 # detect and recover from crashes
/devcortex:health                  # self-diagnosis and auto-repair
```

Devcortex handles context-window pressure, session crashes, and stale locks automatically; the `bootstrap.sh` hook restores context on every new session.

### Gates & error handling

Errors return structured envelopes with a recovery hint:

```json
{
  "ok": false,
  "error": {
    "code": "PHASE_INVALID_STATUS",
    "message": "Invalid phase status: 'foo'",
    "recovery": "Use --force flag to override"
  }
}
```

`--force` bypasses *only* phase-order validation and the research gate — it **cannot** bypass the review or verify gates:

```bash
devcortex execute --force          # skip phase-order validation
devcortex plan --force             # skip the research gate
```

---

## Command Reference

<details open>
<summary><strong>48 commands across 6 categories</strong></summary>

### Setup
| Command | Description |
|---------|-------------|
| `/devcortex:init` | Initialize devcortex in the current project |
| `/devcortex:new-project` | Detect project, map codebase, suggest next step |
| `/devcortex:detect` | Re-scan stack, framework, and infrastructure |
| `/devcortex:enrich` | Generate specialist agents + stack profile (Context7 docs) |
| `/devcortex:update` | Update devcortex to the latest version |
| `/devcortex:upgrade` | Version upgrade with hook migration |

### Lifecycle
| Command | Description |
|---------|-------------|
| `/devcortex:story` | Start a milestone with research, requirements, roadmap |
| `/devcortex:discuss` | Capture architectural decisions before coding |
| `/devcortex:assumptions` | Surface hidden assumptions before planning |
| `/devcortex:plan` | Create verified execution plans with TDD |
| `/devcortex:execute` | Build per plans with atomic commits (`--worktree` for isolation) |
| `/devcortex:review` | Two-stage review: spec compliance + code quality |
| `/devcortex:verify` | 3-level verification against must-haves |
| `/devcortex:complete` | Mark phase/milestone done, advance |
| `/devcortex:auto` | Autonomous execution across phases |

### Tasks
| Command | Description |
|---------|-------------|
| `/devcortex:quick` | Quick task — skip the ceremony |
| `/devcortex:new-task` | Significant task — full pipeline (`--parallel`, `--switch`, `--merge`, `--status`) |
| `/devcortex:parallel` | Run several tasks concurrently, each in its own git worktree |
| `/devcortex:add-tests` | Generate tests from plan requirements |
| `/devcortex:todo` | Extract and track TODOs from the codebase |

### Phase Management
| Command | Description |
|---------|-------------|
| `/devcortex:phase` | List, peek, remove, reorder phases |
| `/devcortex:audit` | Integration + milestone audit (`--auto-fix` closes gaps) |
| `/devcortex:uat` | User Acceptance Testing — conversational criteria verification |
| `/devcortex:ship` | Generate a PR description from verified phase artifacts |

### Session
| Command | Description |
|---------|-------------|
| `/devcortex:progress` | Current status and next action |
| `/devcortex:pause` | Save session for later |
| `/devcortex:resume` | Restore session context |
| `/devcortex:recover` | Detect and recover from crashes |
| `/devcortex:health` | Self-diagnosis and auto-repair |
| `/devcortex:dashboard` | Live monitoring dashboard (`--browser`, `--watch`) |

### Tools
| Command | Description |
|---------|-------------|
| `/devcortex:storm` | Real-time brainstorming server (WebSocket) |
| `/devcortex:design` | Collaborative design server — component canvas (WebSocket) |
| `/devcortex:adr` | Architecture Decision Records — auto-created from discussions |
| `/devcortex:map` | Deep codebase analysis (stack, architecture, quality) |
| `/devcortex:debug` | Standalone debugging — 4-phase scientific method |
| `/devcortex:config` | 47 settings across 10 categories |
| `/devcortex:ledger` | Inspect the activity ledger (`--recent`, `--task N`, `--projects`, `--sql`) |
| `/devcortex:pipeline` | Autonomous scheduled pipelines + `visualize --serve` node-graph editor |
| `/devcortex:brain` | Export accumulated knowledge to an Obsidian vault (`sync`, `journal`) |
| `/devcortex:integrations` | Sync Jira/Figma tasks into the dashboard over MCP (`sync`, `show`, `clear`) |
| `/devcortex:memory` | Inspect/record durable session memory (decisions, entities, patterns) |
| `/devcortex:recall` | Full-text search everything past agents did across sessions |
| `/devcortex:skills` | Mine recurring workflows from the ledger into candidate skills |
| `/devcortex:checkpoint` | Human-in-the-loop gate — pause for input, answerable from the dashboard |
| `/devcortex:remove` | Remove a phase or task |

</details>

---

## Plugins & Configuration

### Plugins

Extend Devcortex with custom commands, agents, and hooks:

```
.devcortex/plugins/
└── my-plugin/
    ├── plugin.json            # { name, version, commands, agents, hooks }
    ├── commands/
    │   └── my-command.cjs     # custom command handler
    └── templates/
        └── my-agent.md        # custom agent template
```

Plugin commands are namespaced (`my-plugin:my-command`) and auto-registered in the command and agent registries.

### Configuration

Five model profiles trade quality for cost (`agents.profile`, default `quality`):

```bash
/devcortex:config set agents.profile max          # every agent on the top model
/devcortex:config set agents.profile balanced     # top model for plan/code/review, cheaper elsewhere (recommended)
/devcortex:config set agents.profile budget       # only the executor on the top model
/devcortex:config set agents.profile draft        # cheapest model everywhere
/devcortex:config set agents.profile quality      # legacy default — inherit the session model, no per-agent override
```

Resolution order: per-agent override → profile → global default → `inherit`. Pipeline `step` nodes can pin their own profile too (applied only to the profile-aware commands `new-task`, `quick`, `auto`).

Key settings:

```bash
/devcortex:config set mode interactive           # ask before major decisions
/devcortex:config set mode auto                  # full autonomy
/devcortex:config set depth thorough             # deep verification
/devcortex:config set enforcement.level hard     # strict pipeline enforcement
```

Portable across projects:

```bash
/devcortex:config export > devcortex-config.json
/devcortex:config import devcortex-config.json
```

---

## Tutorial: Build Your First Feature

```bash
# 1. Initialize
npx devcortex init
#   [devcortex] Created .devcortex/ directory
#   [devcortex] Registered SessionStart hook + commands
#   [devcortex] Generated 3 stack commands for Next.js

# 2. Detect & map — stack, infrastructure, codebase structure
/devcortex:new-project

# 3. Start a story — parallel research → requirements → phased roadmap
/devcortex:story "v1.0 User Authentication"

# 4. Surface assumptions — approach, dependencies, scope, risks
/devcortex:assumptions

# 5. Discuss decisions — "JWT or session-based? Token expiry?" → CONTEXT.md
/devcortex:discuss

# 6. Plan — PLAN-01.md with tasks, dependencies, must_haves; checker validates
/devcortex:plan

# 7. Execute — per-task commits, SUMMARY-01.md documents what was done
/devcortex:execute

# 8. Review — spec compliance + code quality → SPEC-REVIEW.md + REVIEW.md
/devcortex:review

# 9. Verify — exists → substantive → wired → VERIFICATION.md
/devcortex:verify

# 10. Complete — mark done, advance; /devcortex:progress shows what's next
/devcortex:complete
```

```
┌─────────────┐   ┌───────────┐   ┌─────────────┐
│ new-project │──>│   story   │──>│ assumptions │
└─────────────┘   └───────────┘   └──────┬──────┘
                                         │
                                  ┌──────▼──────┐
                                  │   discuss   │
                                  └──────┬──────┘
                                         │
            ┌──────────┐         ┌──────▼──────┐
            │ complete │<────────│    plan     │
            └────┬─────┘         └──────┬──────┘
                 │                      │
          ┌──────▼──────┐        ┌──────▼──────┐
          │   verify    │<───────│   execute   │
          └──────┬──────┘        └──────┬──────┘
                 │                      │
                 │               ┌──────▼──────┐
                 └───────────────│   review    │
                                 └─────────────┘
```

---

## Architecture

### Modular state engine

| Module | Responsibility |
|--------|----------------|
| `state-io.cjs` | Atomic read/write with crash protection |
| `state-migration.cjs` | Schema versioning and additive migrations |
| `state-transitions.cjs` | Phase status validation with transition rules |
| `state-md.cjs` | Human-readable `STATE.md` generation |
| `state-defaults.cjs` | Default state creation and constants |
| `session-memory.cjs` | Persistent semantic memory (decisions, entities, patterns), injected into plan/execute/review prompts and written back by agents via `devcortex memory` |
| `research-scorer.cjs` / `research-gate.cjs` | Research quality scoring + depth gate |
| `plan-scorer.cjs` | 6-dimension plan quality scoring |
| `test-feedback.cjs` | Closed-loop test result analysis |
| `wave-planner.cjs` | Wave-aware parallel execution planner |
| `execution-audit.cjs` | Post-execution quality gate |
| `task-registry.cjs` | Atomic (O_EXCL lock) concurrency-safe task registry |
| `ledger.cjs` | Cross-session activity ledger (`node:sqlite` / JSONL) with FTS5 full-text search (`devcortex recall`) |
| `skill-generator.cjs` | Static stack-command scaffolding **and** experience mining (`devcortex skills mine`) from ledger activity |
| `pipeline-recipes.cjs` / `pipeline-router.cjs` / `pipeline-sources.cjs` | Autonomous pipeline engine: recipes, cross-repo state, repo routing, source normalization |
| `pipeline-graph.cjs` / `expr-eval.cjs` | Node-graph recipe model + per-item compiler, and the sandboxed expression evaluator for branch/filter conditions (no `eval`) |
| `recipe-store.cjs` | Persistence for user-authored recipes (`~/.devcortex/pipelines/<slug>.recipe.json`), served by the visual editor |
| `brain.cjs` | Obsidian-compatible knowledge vault export (memory/ADRs/phases → linked notes) |

Commands declare a `handler` field in the registry and the CLI dispatches directly to the handler module — 48 commands across 6 categories. Devcortex is Claude Code-exclusive, integrating via `settings.json` hooks and shell scripts.

### Learning loop

Devcortex accumulates knowledge across sessions instead of starting each phase cold:

- **Persistent session memory** — durable decisions, entities and conventions are recorded (`devcortex memory record-*`, done automatically by the executor/reviewer agents) and injected back into future `plan`/`execute`/`review` prompts. Gated by `memory.enabled` (on by default).
- **Error-pattern feedback** — recurring failures from prior phases are compiled and fed into the next phase's planning prompt.
- **Experience-mined skills** — `devcortex skills mine` reads the activity ledger, finds recurring, mostly-successful workflows, and surfaces them as candidate slash-commands (suggestion-only by default; `skills.auto_mine` promotes them automatically on phase completion).
- **Cross-session recall** — `devcortex recall <query>` full-text searches everything past agents did; `new-task` auto-injects a recall digest so a new task inherits relevant prior work.

```bash
# Record a durable decision / convention (agents do this automatically too)
devcortex memory record-decision --context "auth" --decision "use JWT" --rationale "stateless API"
devcortex memory record-pattern --pattern "controllers stay thin; logic lives in services"
devcortex memory show                      # what the next plan/execute/review will see

# Mine recurring workflows from the ledger into candidate skills
devcortex skills mine                      # writes .devcortex/skill-candidates.md (review first)
devcortex skills mine --write              # promote them to /stack:learned-* commands
devcortex config set skills.auto_mine true # or let `complete` auto-mine each phase

# Recall prior work across sessions (FTS over the activity ledger)
devcortex recall "csv export"              # matches in the current project
devcortex recall "rate limiting" --all     # across every project in the ledger
```

### Autonomous pipelines

Devcortex is session-triggered — it can't wake itself. A **pipeline** closes that gap by pairing devcortex with a **Claude Code routine** (scheduled cloud agent) as the clock:

- `devcortex pipeline run <recipe>` emits a **runbook** (never touches the network); the routine's session follows it — pulling work over MCP and running git.
- Built-in recipes: **`sentry-triage`** (unresolved Sentry errors), **`jira-assigned`** (Jira issues assigned to you), and **`sentry-triage-graph`** (a graph-form recipe that branches on severity — fix high-severity, triage the rest). Each: ingest → **route every item to the repo it belongs to** → fix pipeline → **draft PR**.
- Cross-repo by design: state lives globally under `~/.devcortex/pipelines/`; `pipeline-router` resolves each item to a local repo (explicit map, else ledger-seen repos).
- Guardrails: off by default (`pipeline enable`), per-run item cap, **draft PRs only / never merge**, dedup so no item is reprocessed, overlap guard, and a `pipelines.enabled` master kill-switch.
- `devcortex pipeline install <recipe> --cron "<expr>"` prints the `/schedule` routine spec to run it unattended.

```bash
# Example: "pull my Jira issues, find each one's repo, fix it, open a draft PR" — 5×/day
devcortex pipeline enable jira-assigned
devcortex pipeline set jira-assigned --route '{"DCV7":"/Users/me/code/dcv7-import","COUR":"/Users/me/code/courier-services"}'
devcortex pipeline set jira-assigned --max-items 3          # cap work per run
devcortex pipeline install jira-assigned --cron "0 8,11,14,17,20 * * *"
# → paste the printed spec into /schedule to create the routine

# Inspect / preview / stop
devcortex pipeline list                                     # recipes + state
devcortex pipeline run jira-assigned --dry-run              # see the runbook without starting a run
devcortex pipeline compile jira-assigned --item '{"key":"COUR-42","projectKey":"COUR"}'  # dry-compile one item → the exact devcortex cmds
devcortex pipeline state jira-assigned                      # cursor, processed, pending
devcortex pipeline disable jira-assigned                    # kill-switch (or: config set pipelines.enabled false)
```

Each scheduled run: pulls items over MCP → `pipeline sync` → for each new item resolves its repo, runs `new-task → auto → ship --pr --draft` there, then `pipeline record`. Draft PRs only; nothing is ever merged automatically.

### Visual pipeline editor

Recipes are just data, so you don't have to hand-write JSON — you can **author them in a browser**. `pipeline visualize --serve` opens a node-graph editor (n8n / ComfyUI style) for the exact flow each item runs through:

```bash
devcortex pipeline visualize sentry-triage-graph --serve   # opens the editor at http://127.0.0.1:4477
devcortex pipeline visualize jira-assigned --serve --port 5000
devcortex pipeline visualize sentry-triage                 # no --serve → just print the ASCII tree + Mermaid
```

The page is fully self-contained (zero external assets — strict CSP, system fonts) and talks to a **localhost-only** server. In it you:

- **Drag nodes from the palette** and wire them port-to-port. Node types:

  | Node | What it does |
  |------|--------------|
  | `step` | run a `devcortex` command (`cmd`), optionally pinned to a model `profile` |
  | `branch` | split on a boolean expression over item fields → **yes / no** edges (resolved at compile time) |
  | `filter` | drop the item when the expression is false |
  | `loop` | repeat a body a fixed `times` or `while <expr>` (bounded; hard cap 100) — `body` / `exit` edges |
  | `route` | structural entry marker |
  | `fanout` | split into parallel downstreams |
  | `join` | re-converge parallel branches |

- **Edit fields in the inspector** — command, expression, model profile, loop bounds — and set each edge's condition (`yes` / `no`, runtime `on-success` / `on-failure`, loop `body` / `exit`).
- **Test before you save** — pick a synced item (or paste item JSON) and hit **Compile** to see the exact `devcortex …` commands the recipe emits for that item (static branches/filters resolved; runtime conditionals listed separately).
- **Save** to persist a user recipe under `~/.devcortex/pipelines/<slug>.recipe.json`. Built-ins are read-only — **Clone** one to start editing. A live drawer mirrors the flow as an ASCII tree + Mermaid you can copy.

Branch/filter expressions run through a tiny **sandboxed evaluator** (`expr-eval.cjs`) — no `eval` / `Function`, just `== != > >= < <= && || ! in`, numbers / strings / booleans, arrays, and dotted item fields, e.g. `level == 'error' || count.errors > 5`.

<details>
<summary>The editor's localhost API (127.0.0.1 only, same-origin enforced, 2 MB body cap)</summary>

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/` | serve the editor page |
| `GET` | `/api/recipes` | catalog `{ builtin[], saved[] }` |
| `GET` | `/api/recipe/<name>` | one recipe (saved wins over built-in) |
| `POST` | `/api/recipe` | create/update a user recipe |
| `DELETE` | `/api/recipe/<name>` | delete a user recipe |
| `GET` | `/api/items/<name>` | synced-item preview for the Test panel |
| `POST` | `/api/compile` | compile a recipe against a sample item |
| `POST` | `/shutdown` | stop the server |

</details>

### Second brain (Obsidian)

Devcortex renders its accumulated knowledge — session-memory decisions/entities/patterns, ADRs, phases — into an **Obsidian-compatible vault**: plain folders + markdown with YAML frontmatter and `[[wikilinks]]`. Open the folder in Obsidian and you get the graph view, backlinks, and folder tree for free. **Zero dependencies** — it's just `fs` writing markdown; Obsidian is an optional viewer, never required.

- Cross-repo **one brain**: a global vault at `~/devcortex-brain` (configurable) aggregates every project under `Projects/<name>/`.
- **Safe:** every note is stamped `managed_by: devcortex`; your own notes in the vault are never overwritten.
- **Dev journal:** `brain journal` turns the activity ledger + git commits into a dated note (daily or `--weekly`).

```bash
devcortex brain sync                      # export this project → the vault (Decisions/ADRs/Phases/Entities + MOCs)
devcortex brain journal                   # today's dev journal from the ledger + git commits
devcortex brain journal --weekly          # last 7 days
devcortex brain path --set ~/notes/brain  # point at a specific vault (default: ~/devcortex-brain)
devcortex brain open                      # print the path → "Open folder as vault" in Obsidian
```

The vault is plain markdown — readable and greppable even without Obsidian. Run `brain sync` after milestones (or schedule it) to keep it current.

### Project structure

```
.devcortex/                      # Devcortex state directory
├── devcortex.json               # state machine + configuration
├── STATE.md                     # human-readable state summary
├── detection.json               # stack detection cache
├── REQUIREMENTS.md              # requirements with REQ-IDs
├── ROADMAP.md                   # phased execution roadmap
├── metrics.json                 # cost tracking ledger
├── phases/                      # phase artifacts
│   └── 01-setup/
│       ├── PLAN-01.md           # execution plan
│       ├── SUMMARY-01.md        # execution results
│       ├── SPEC-REVIEW.md       # spec compliance review
│       ├── REVIEW.md            # code quality review
│       └── VERIFICATION.md      # verification results
├── stories/                     # milestone archives
├── designs/                     # design server outputs
├── plugins/                     # installed plugins
├── debug/                       # debug sessions
├── logs/                        # JSONL event logs
└── audits/                      # audit reports
```

### Zero dependencies

Devcortex is a single npm package with **zero runtime dependencies** — just Node.js 22+. No supply-chain risk, no transitive vulnerabilities, no `node_modules` bloat.

```json
{ "dependencies": {} }
```

---

## Requirements

- **Node.js 22+**
- **[Claude Code](https://docs.claude.com/claude-code)** (Anthropic's CLI)

## License

[MIT](LICENSE) © Umutcan Güngörmüş
