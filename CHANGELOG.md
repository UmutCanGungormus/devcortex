# Changelog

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
