#!/bin/bash
# hooks/post-tool-use.sh
# PostToolUse hook for Claude Code
# 1. Reads context bridge for context window warnings
# 2. Reads devcortex state for pipeline enforcement injection

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"
BRIDGE="$DEVCORTEX_DIR/.context-bridge.json"
STATE="$DEVCORTEX_DIR/devcortex.json"

# Timeout: kill after 5 seconds
( sleep 5 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# If no devcortex directory, exit silently
if [ ! -d "$DEVCORTEX_DIR" ]; then
  exit 0
fi

export DEVCORTEX_BRIDGE_PATH="$BRIDGE"
export DEVCORTEX_STATE_PATH="$STATE"
node -e "
  const fs = require('fs');
  const messages = [];

  // 1. Context window warnings (from bridge)
  try {
    const bridge = JSON.parse(fs.readFileSync(process.env.DEVCORTEX_BRIDGE_PATH, 'utf8'));
    const level = bridge.level;
    const pct = bridge.context_remaining_pct;
    if (pct !== undefined && pct <= 15) {
      messages.push('<HARD-GATE>[devcortex] CONTEXT CRITICAL (' + pct + '%): Run /devcortex:pause NOW to preserve work.</HARD-GATE>');
    } else if (level === 'critical') {
      messages.push('[devcortex] CRITICAL: Context at ' + pct + '% remaining. Consider running /devcortex:pause.');
    } else if (level === 'warning') {
      messages.push('[devcortex] WARNING: Context at ' + pct + '% remaining. Start wrapping up.');
    }
  } catch {}

  // 2. Pipeline state-awareness (from devcortex.json)
  try {
    const state = JSON.parse(fs.readFileSync(process.env.DEVCORTEX_STATE_PATH, 'utf8'));
    const phase = state.phase;
    if (phase && phase.current && phase.status) {
      const phaseName = (phase.phases || []).find(p => p.number === phase.current)?.name || '';
      const hasTask = !!(state.tasks && state.tasks.current);

      if (hasTask) {
        messages.push('[devcortex] Active task #' + state.tasks.current + '. Run: /devcortex:new-task --continue');
      } else {
        // Determine next action from status
        const statusMap = {
          'pending': '/devcortex:discuss',
          'ready': '/devcortex:discuss',
          'initialized': '/devcortex:new-project',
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
        const next = statusMap[phase.status] || '/devcortex:progress';
        messages.push('[devcortex] Phase ' + phase.current + ' (' + phaseName + '): ' + phase.status + '. Next: ' + next);

        const executionPhases = new Set(['executing','partial','review-failed','verification-failed']);
        if (!executionPhases.has(phase.status)) {
          messages.push('<HARD-GATE>[devcortex] IRON LAW: No file modifications (Write, Edit, or Bash) until execution phase. Run ' + next + ' first.</HARD-GATE>');
        }
      }
    }
  } catch {}

  // Output combined message
  if (messages.length > 0) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: messages.join(' | ')
      }
    }));
  }
" 2>/dev/null

exit 0
