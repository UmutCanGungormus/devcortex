#!/bin/bash
# hooks/pre-tool-use.sh
# PreToolUse hook — HARD BLOCKS file mutations outside execution phases
# Blocking mechanism: exit 2 + stderr message (proven pattern from ssh-write-guard.sh)
# exit 0 = allow, exit 2 = BLOCK (tool does NOT execute)
# Also detects file-mutation patterns in Bash commands (sed -i, >, tee, etc.)

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"
STATE="$DEVCORTEX_DIR/devcortex.json"

# Export STATE path early so inline Node.js can access it (needed by git push gate)
export DEVCORTEX_STATE_PATH="$STATE"

# Timeout watchdog: kill the hook after 5s so it never hangs Claude Code.
# FAIL-CLOSED: a timeout only fires on the slow mutation-check path (reads exit
# immediately via the case below), so on timeout we BLOCK (exit 2) rather than
# silently allow. A gate that fails open is not a gate.
trap 'exit 2' TERM
# Redirect the watchdog's fds away from the captured stdout/stderr pipes — else
# its `sleep` holds those pipes open and the caller blocks the full 5s even
# after the hook has already exited.
( sleep 5 && kill $$ 2>/dev/null ) >/dev/null 2>&1 &
WATCHDOG_PID=$!
# Cleanup ONLY — must NOT force an exit code here, or it overrides the explicit
# `exit 2` block decisions below (this previously defeated the entire gate).
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# Capture stdin once (Claude Code sends tool input as JSON on stdin)
HOOK_INPUT=$(cat)

# Gate mutating tools — allow everything else immediately
case "$CLAUDE_TOOL_NAME" in
  Write|Edit|NotebookEdit|MultiEdit) ;;
  Bash)
    # Check if Bash command contains file-mutation patterns
    IS_MUTATION=$(echo "$HOOK_INPUT" | node -e "
      let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
        try {
          const input = JSON.parse(d);
          const cmd = (input.tool_input && input.tool_input.command || '');

          // Safe commands — only if entire command has no shell operators that could write files
          const isSafe =
            /^(npx\\s+devcortex|node\\s+--test|npm\\s+test|npm\\s+run\\s+(?:test|lint|typecheck|type-check|check|format))\\b[^|;&>$\`()]*$/.test(cmd) ||
            /^git\\s+(?:status|log|diff|show|branch|fetch|remote|rev-parse|ls-files|blame|shortlog|describe|tag)\\b[^|;&>$\`()]*$/.test(cmd) ||
            /^(ls|cat|head|tail|grep|rg|find|which|type|pwd|wc|diff|file|stat)\\b[^|;&>$\`()]*$/.test(cmd) ||
            /^echo\\b[^|;&>$\`()]*$/.test(cmd) ||
            /^printf\\b[^|;&>$\`()]*$/.test(cmd);
          if (isSafe) {
            console.log('SAFE');
            process.exit(0);
          }

          // Git commit gate: block during non-execution phases when review is incomplete
          if (/^git\s+commit\b/.test(cmd)) {
            try {
              const devcortexState = process.env.DEVCORTEX_STATE_PATH;
              if (devcortexState) {
                const fs = require('fs');
                const path = require('path');
                const state = JSON.parse(fs.readFileSync(devcortexState, 'utf8'));
                const status = (state.phase && state.phase.status) || '';
                // Allow commits during execution, early phases, and post-verification (review definitionally passed)
                const allowedStatuses = new Set(['executing', 'partial', 'initialized', 'pending', 'ready', 'discussing', 'discussed', 'researching', 'planning', 'planned', 'verified', 'complete', 'completed']);
                if (allowedStatuses.has(status)) {
                  console.log('SAFE');
                  process.exit(0);
                }
                // For post-execution phases, check if review passed
                const devcortexDir = path.dirname(devcortexState);
                const phaseNum = state.phase && state.phase.current;
                if (!phaseNum) { console.log('SAFE'); process.exit(0); }
                let phaseDirs = [];
                try {
                  phaseDirs = fs.readdirSync(path.join(devcortexDir, 'phases')).filter(function(d) {
                    return d.startsWith(String(phaseNum).padStart(2, '0') + '-');
                  });
                } catch(e) {}
                if (phaseDirs.length === 0) { console.log('SAFE'); process.exit(0); }
                const phaseDir = path.join(devcortexDir, 'phases', phaseDirs[0]);
                const reviewPath = path.join(phaseDir, 'REVIEW.md');
                if (!fs.existsSync(reviewPath)) {
                  console.log('COMMIT_BLOCKED');
                  process.exit(0);
                }
                const content = fs.readFileSync(reviewPath, 'utf8').replace(/\r\n/g, '\n');
                const fm = content.match(/^---\n([\s\S]*?)\n---/);
                if (fm && /^status:\s*pass(ed)?/im.test(fm[1])) {
                  console.log('SAFE');
                } else {
                  console.log('COMMIT_BLOCKED');
                }
                process.exit(0);
              }
            } catch(e) {}
            // No devcortex state file = no pipeline = allow commit
            console.log('SAFE');
            process.exit(0);
          }

          // Git push gate: block unless pipeline is completed/verified
          if (/^git\s+push\b/.test(cmd)) {
            try {
              const devcortexState = process.env.DEVCORTEX_STATE_PATH;
              if (devcortexState) {
                const fs = require('fs');
                const state = JSON.parse(fs.readFileSync(devcortexState, 'utf8'));
                const status = (state.phase && state.phase.status) || 'initialized';
                const completedStatuses = new Set(['verified', 'complete', 'completed']);
                if (completedStatuses.has(status)) {
                  console.log('SAFE');
                  process.exit(0);
                }
                // Active pipeline — block push (distinct signal so task bypass doesn't override)
                console.log('PUSH_BLOCKED');
                process.exit(0);
              }
            } catch {}
            // No devcortex state file = no pipeline = allow push
            console.log('SAFE');
            process.exit(0);
          }

          // File mutation patterns
          const mutations = [
            /\\bsed\\b[^|]*-i/,          // sed in-place editing
            /\\btee\\b/,                  // tee writes to file(s)
            /\\bpatch\\b/,               // applying patches
            /\\bchmod\\b/,               // changing permissions
            /\\bchown\\b/,               // changing ownership
            /\\bdd\\b.*\\bof=/,           // dd output file
            /[^12&]>\\s*[^&\\/\\s]/,      // stdout redirect to file (not 1>, 2>, &>, /dev/null)
            /(?:^|\\s)1>\\s*[^&\\/\\s]/,  // explicit fd1 redirect to file
            /^>/,                        // redirect at start of command
            />>\\s*[^\\/]/,              // append redirect to file (not /dev/null)
            // Interpreter one-liners that can write files
            /\\bpython[23]?\\b/,          // any python invocation
            /\\bperl\\b/,                 // perl can write files
            /\\bruby\\b/,                 // ruby can write files
            /\\bnode\\b\\s+(-e|--eval)\\b/,  // node -e/--eval (node --test is safe via fast-path)
            // File copy/move/create commands (match at start or after shell operators)
            /(?:^|[|;&])\\s*cp\\b/,       // copy files
            /(?:^|[|;&])\\s*mv\\b/,       // move/rename files
            /(?:^|[|;&])\\s*ln\\b/,       // create symlinks
            /(?:^|[|;&])\\s*touch\\b/,    // create/modify files
            /(?:^|[|;&])\\s*rsync\\b/,    // sync/copy file trees
            /(?:^|[|;&])\\s*install\\b/,  // GNU install
            // Network download to file
            /\\bcurl\\b.*\\s(-[^-]*o|--output)\\b/, // curl -o / --output
            /(?:^|[|;&])\\s*wget\\b/,     // wget (writes by default)
            // File removal
            /(?:^|[|;&]\\s*)rm\\b/,        // rm, rm -rf, rm -f, piped rm
            // Subshell execution (bypass vector)
            /(?:^|[|;&]\\s*)(?:sh|bash)\\s+-c\\b/, // sh -c / bash -c
            // File truncation
            /\\btruncate\\b/,              // truncate command
            // Archive extraction (writes files)
            /\\btar\\b.*-[a-zA-Z]*x[a-zA-Z]*\\b/,   // tar extraction (-x, -xf, -xzf, etc.)
            /\\bunzip\\b/,                 // unzip writes files
            // Destructive xargs pipelines
            /\\bxargs\\b.*\\b(?:rm|mv|cp)\\b/, // xargs with rm/mv/cp
            // Arbitrary package scripts (test/lint/typecheck are allow-listed above
            // and return before this point); anything else may write files.
            /(?:^|[|;&])\\s*(?:npm|pnpm|yarn)\\s+run\\b/,
          ];

          // Check if any mutation pattern matches
          if (mutations.some(p => p.test(cmd))) {
            // But allow if ALL redirects go to /dev/null
            const stripped = cmd.replace(/[12&]*>+\\s*\\/dev\\/null/g, '');
            if (mutations.some(p => p.test(stripped))) {
              console.log('MUTATION');
              process.exit(0);
            }
          }

          // Not a recognized mutation — allow (cognitive enforcement is backup)
          console.log('SAFE');
        } catch { console.log('SAFE'); process.exit(0); }
      });
    " 2>/dev/null)

    # Git commit gate: block if review not passed
    if [ "$IS_MUTATION" = "COMMIT_BLOCKED" ]; then
      echo "BLOCKED: git commit requires passed code review. Run /devcortex:review first." >&2
      exit 2
    fi

    # Git push gate: block unless pipeline is verified/complete (not overridable by task bypass)
    if [ "$IS_MUTATION" = "PUSH_BLOCKED" ]; then
      echo "BLOCKED: git push requires verified/complete pipeline. Run /devcortex:complete first." >&2
      exit 2
    fi

    if [ "$IS_MUTATION" != "MUTATION" ]; then
      exit 0
    fi
    # Fall through to blocking logic below
    ;;
  *) exit 0 ;;
esac

# Protect devcortex state files from direct modification via Write/Edit
if [ "$CLAUDE_TOOL_NAME" = "Write" ] || [ "$CLAUDE_TOOL_NAME" = "Edit" ] || [ "$CLAUDE_TOOL_NAME" = "MultiEdit" ]; then
  FILE_PATH=$(echo "$HOOK_INPUT" | node -e "
    let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
      try {
        const input = JSON.parse(d);
        console.log(input.tool_input && input.tool_input.file_path || '');
      } catch { console.log(''); }
    });
  " 2>/dev/null)
  case "$FILE_PATH" in
    */.devcortex/devcortex.json|*/.devcortex/STATE.md)
      echo "BLOCKED: Cannot modify devcortex state files directly. Use devcortex commands." >&2
      exit 2
      ;;
  esac
fi

# No devcortex state = no pipeline active = allow
if [ ! -f "$STATE" ]; then
  exit 0
fi

# DEVCORTEX_STATE_PATH already exported at top of script
# Re-export is a no-op but kept for readability
node -e "
  const fs = require('fs');
  try {
    const state = JSON.parse(fs.readFileSync(process.env.DEVCORTEX_STATE_PATH, 'utf8'));
    const phase = state.phase || {};
    const status = phase.status || 'initialized';

    // Active task in new-task pipeline -> allow mutations (task pipeline is independent of phase pipeline)
    // Tasks manage their own lifecycle: discuss -> research -> plan -> execute -> review -> verify -> complete
    // The phase pipeline gate should NOT block task operations.
    if (state.tasks && state.tasks.current != null) {
      const task = (state.tasks.active || []).find(t => t.num === state.tasks.current);
      if (task && task.status !== 'complete') {
        process.exit(0); // Task pipeline manages its own quality gates
      }
    }

    // Phases where file mutation IS allowed (coding phases only)
    const codingAllowed = new Set([
      'executing', 'partial',
      'review-failed', 'verification-failed'
    ]);

    if (codingAllowed.has(status)) process.exit(0);

    // Determine next action for guidance
    const nextMap = {
      'initialized': '/devcortex:new-project',
      'pending': '/devcortex:discuss',
      'ready': '/devcortex:discuss',
      'mapped': '/devcortex:discuss',
      'discussing': '/devcortex:plan',
      'discussed': '/devcortex:plan',
      'researching': '/devcortex:plan',
      'planning': '/devcortex:plan',
      'planned': '/devcortex:execute',
      'executing': '/devcortex:execute',
      'executed': '/devcortex:review',
      'reviewing': '/devcortex:review',
      'reviewed': '/devcortex:verify',
      'review-failed': '/devcortex:execute',
      'verifying': '/devcortex:verify',
      'verified': '/devcortex:complete',
      'verification-failed': '/devcortex:execute',
      'partial': '/devcortex:execute',
      'failed': '/devcortex:recover',
      'paused': '/devcortex:resume',
      'complete': '/devcortex:complete',
      'completed': '/devcortex:complete'
    };
    const next = nextMap[status] || '/devcortex:progress';

    const tool = process.env.CLAUDE_TOOL_NAME || 'unknown';
    const prefix = tool === 'Bash'
      ? 'BLOCKED: Bash file mutation blocked during'
      : 'BLOCKED: Cannot modify files during';

    // EXIT 2 = HARD BLOCK — stderr message shown to Claude, tool does NOT execute
    process.stderr.write(prefix + ' \\'' + status + '\\' phase. Run ' + next + ' first. Do NOT skip the devcortex pipeline.\\n');
    process.exit(2);
  } catch {
    // State unreadable -> allow (hook failure must not block work)
    process.exit(0);
  }
"

# Propagate node exit code (0=allow, 2=block)
exit $?
