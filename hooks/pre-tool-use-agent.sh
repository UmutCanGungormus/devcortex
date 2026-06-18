#!/bin/bash
# hooks/pre-tool-use-agent.sh
# PreToolUse hook — HARD BLOCKS non-devcortex agents during active pipeline phases
# exit 0 = allow, exit 2 = BLOCK (tool does NOT execute)

# Early exit: only gate Agent tool
case "$CLAUDE_TOOL_NAME" in
  Agent) ;;
  *) exit 0 ;;
esac

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"
STATE="$DEVCORTEX_DIR/devcortex.json"

# Timeout: kill after 5 seconds
( sleep 5 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# No devcortex state = no pipeline = allow all agents
if [ ! -f "$STATE" ]; then
  exit 0
fi

# Capture stdin once
HOOK_INPUT=$(cat)

# Check agent type and pipeline phase
export DEVCORTEX_STATE_PATH="$STATE"
RESULT=$(echo "$HOOK_INPUT" | node -e "
  const fs = require('fs');
  let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
    try {
      const input = JSON.parse(d);
      const subagentType = (input.tool_input && input.tool_input.subagent_type) || '';

      // Read pipeline state
      const state = JSON.parse(fs.readFileSync(process.env.DEVCORTEX_STATE_PATH, 'utf8'));
      const phase = state.phase || {};
      const status = phase.status || 'initialized';

      // Only enforce during active pipeline phases
      const activePipelinePhases = new Set([
        'executing', 'planning', 'reviewing', 'verifying',
        'partial', 'review-failed', 'verification-failed'
      ]);

      if (!activePipelinePhases.has(status)) {
        console.log('ALLOW');
        process.exit(0);
      }

      // No subagent_type specified — warn but allow (some uses are generic)
      if (!subagentType) {
        process.stderr.write('[devcortex] WARNING: Agent spawned without subagent_type during ' + status + ' phase. Consider using devcortex-* agents.\n');
        console.log('ALLOW');
        process.exit(0);
      }

      // devcortex-* agents are always allowed (explicit allowlist)
      const DEVCORTEX_AGENTS = new Set([
        'devcortex-researcher', 'devcortex-planner', 'devcortex-checker', 'devcortex-executor',
        'devcortex-verifier', 'devcortex-debugger', 'devcortex-synthesizer', 'devcortex-reviewer',
        'devcortex-mapper', 'devcortex-requirements-generator', 'devcortex-roadmap-architect',
        'devcortex-spec-reviewer', 'devcortex-test-generator'
      ]);
      if (DEVCORTEX_AGENTS.has(subagentType)) {
        console.log('ALLOW');
        process.exit(0);
      }

      // Non-devcortex agent during active pipeline — BLOCK
      console.log('BLOCK:' + [...DEVCORTEX_AGENTS].join(', '));
      process.exit(2);
    } catch {
      // Hook failure must not block work
      console.log('ALLOW');
      process.exit(0);
    }
  });
" 2>/dev/null)

EXIT_CODE=$?
if [ $EXIT_CODE -eq 2 ]; then
  AGENT_LIST=$(echo "$RESULT" | sed 's/^BLOCK://')
  echo "BLOCKED: Use devcortex agents during pipeline. Available: ${AGENT_LIST}" >&2
  exit 2
fi

exit 0
