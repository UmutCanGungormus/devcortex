#!/bin/bash
# Devcortex SessionStart hook -- injects project context into Claude Code
# Registered in .claude/settings.json during devcortex init

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"

# Timeout: kill after 8 seconds (bootstrap needs 3 npx calls, more than other hooks)
( sleep 8 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# Clean stale bridge files from previous session
rm -f "$DEVCORTEX_DIR/.context-bridge.json"
rm -f "$DEVCORTEX_DIR/.stuck-bridge.json"
rm -f "$DEVCORTEX_DIR/.test-bridge.json"

# Pre-project state
if [ ! -f "$DEVCORTEX_DIR/devcortex.json" ]; then
  echo "[devcortex] Ready. No project yet. Run /devcortex:new-project to begin."
  exit 0
fi

# Background update check (non-blocking, must run before any exit 0)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DEVCORTEX_STATE_DIR="$DEVCORTEX_DIR"
INSTALLED_VERSION=$(node -e "
  try {
    console.log(require('devcortex/package.json').version || 'unknown');
  } catch {
    try {
      const b = JSON.parse(require('fs').readFileSync(require('path').join(process.env.DEVCORTEX_STATE_DIR, 'devcortex.json'), 'utf8'));
      console.log(b.version || 'unknown');
    } catch { console.log('unknown'); }
  }
" 2>/dev/null)
bash "$SCRIPT_DIR/check-update.sh" "$DEVCORTEX_DIR" "$INSTALLED_VERSION" &>/dev/null &
disown

# Crash recovery check
RECOVERY=$(npx devcortex recover --json 2>/dev/null)
if [ $? -eq 0 ] && echo "$RECOVERY" | node -e "
  try {
    let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
      const r=JSON.parse(d);
      if(r.action==='recovery-detected') { console.log('[devcortex] WARNING: Previous session ended unexpectedly. Run /devcortex:recover to check state.'); process.exit(0); }
      process.exit(1);
    });
  } catch { process.exit(1); }
" 2>/dev/null; then
  true  # Warning was printed by the inline script
fi

# Get status and format for context injection
# Use npx to ensure devcortex is found regardless of install method
STATUS=$(npx devcortex status --json 2>/dev/null)

if [ $? -ne 0 ] || [ -z "$STATUS" ]; then
  echo "[devcortex] Warning: Could not read project state."
  exit 0
fi

# Format output for Claude Code context (target: 500-800 tokens)
echo "$STATUS" | node -e "
const fs = require('fs');
try {
  const raw = fs.readFileSync('/dev/stdin', 'utf8');
  const data = JSON.parse(raw);
  const lines = [
    '--- Devcortex Context ---',
    'Project: ' + (data.project && data.project.name || 'unnamed'),
    'Phase: ' + (data.phase && data.phase.current || 0) + ' (' + (data.phase && data.phase.status || 'initialized') + ')',
    'Next: ' + (data.nextAction || '/devcortex:new-project'),
    '',
    'Commands: /devcortex:new-project, /devcortex:story, /devcortex:discuss, /devcortex:plan, /devcortex:execute, /devcortex:review, /devcortex:verify, /devcortex:complete, /devcortex:quick, /devcortex:new-task, /devcortex:progress, /devcortex:pause, /devcortex:resume, /devcortex:health, /devcortex:update, /devcortex:upgrade, /devcortex:storm, /devcortex:adr, /devcortex:phase, /devcortex:config, /devcortex:map, /devcortex:recover, /devcortex:dashboard, /devcortex:auto',
    '',
    '<HARD-GATE>',
    'PIPELINE IRON LAWS (NON-NEGOTIABLE):',
    '',
    'NO FILE MODIFICATIONS WITHOUT EXECUTION PHASE.',
    'NO USING BASH TO BYPASS WRITE/EDIT BLOCKS (sed, echo >, tee, etc.).',
    'NO SKIPPING /devcortex:review — ZERO VALID REASONS.',
    'NO CLAIMS WITHOUT /devcortex:verify EVIDENCE.',
    '',
    'These are absolute. "Delete the rationalization, run the command."',
    '</HARD-GATE>',
    '',
    'RULES:',
    '1. ENTRY: When user describes ANY work, run the devcortex command FIRST.',
    '   Do NOT read code, run git, or analyze before running: npx devcortex <command>',
    '   If you catch yourself analyzing: STOP, run the CLI, restart with CLI context.',
    '',
    '2. FOLLOW: When devcortex command outputs, find the nextAction field.',
    '   Copy the exact command verbatim. Do NOT interpret, modify, or skip it.',
    '   EXCEPTION: If the user explicitly requests /devcortex:new-task, /devcortex:quick,',
    '   /devcortex:progress, or /devcortex:health, honor the user\\'s command first.',
    '',
    '3. NEVER ESCAPE: If you see EXECUTION FAILED, PLANNING BLOCKED, or gaps_found:',
    '   Follow the recovery instructions in that output ONLY.',
    '',
    '4. CHECKPOINTS: If you see CHECKPOINT REACHED:',
    '   Use AskUserQuestion. Do NOT pick an option yourself.',
    '',
    '5. AGENTS: When output says to spawn an agent, use Agent tool with specified subagent_type.',
    '',
    '6. STATE: Run /devcortex:progress before suggesting next steps.',
    '   For /devcortex:update, always use: npx devcortex@latest update',
    '',
    '7. REVIEW IS MANDATORY: After execute, ALWAYS run /devcortex:review before /devcortex:verify.',
    '   NEVER skip because changes seem "small" or "trivial".',
    '',
    '<RATIONALIZATION-PREVENTION>',
    'If you think any of these, STOP — you are rationalizing:',
    '',
    '| Thought | Reality |',
    '| "This is just a small fix" | ALL changes go through the pipeline. Run the devcortex command. |',
    '| "Let me read the code first" | The devcortex command reads code. Run it first. |',
    '| "Pipeline is overkill for this" | You do not decide. The pipeline decides. Run it. |',
    '| "I will be quick" | Speed is not a reason to skip. Run the devcortex command. |',
    '| "The user wants this done fast" | Fast = correct pipeline. Skip = rework. |',
    '| "Just one line change" | One line or one thousand — same process. |',
    '| "I will use sed/Bash instead" | Bash file mutations are blocked too. Same rules apply. |',
    '</RATIONALIZATION-PREVENTION>',
    '--- End Devcortex Context ---'
  ];
  console.log(lines.join('\n'));
} catch(e) {
  console.log('[devcortex] Ready. Run /devcortex:progress for status.');
}
" 2>/dev/null

# Quick health check: auto-repair safe issues silently
if [ -f "$DEVCORTEX_DIR/devcortex.json" ]; then
  npx devcortex health --quick 2>/dev/null
fi
