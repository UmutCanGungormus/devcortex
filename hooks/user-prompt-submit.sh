#!/bin/bash
# hooks/user-prompt-submit.sh
# UserPromptSubmit hook — injects devcortex pipeline state before every user message
# Ensures Claude always knows the current phase, status, and next action

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"
STATE="$DEVCORTEX_DIR/devcortex.json"

# Timeout: kill after 5 seconds
( sleep 5 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# If no devcortex state, exit silently
if [ ! -f "$STATE" ]; then
  exit 0
fi

export DEVCORTEX_STATE_PATH="$STATE"
node -e "
  const fs = require('fs');
  try {
    const state = JSON.parse(fs.readFileSync(process.env.DEVCORTEX_STATE_PATH, 'utf8'));
    const phase = state.phase;
    if (!phase || !phase.current) process.exit(0);

    const phaseName = (phase.phases || []).find(p => p.number === phase.current)?.name || '';
    const hasTask = !!(state.tasks && state.tasks.current);

    let msg;
    if (hasTask) {
      const task = (state.tasks.active || []).find(t => t.num === state.tasks.current);
      const desc = task ? task.description : 'unknown';
      const truncated = desc.length > 60 ? desc.substring(0, 57) + '...' : desc;
      msg = '[devcortex] Active task #' + state.tasks.current + ': ' + truncated + '. Run: /devcortex:new-task --continue';
    } else {
      const statusMap = {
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
      const next = statusMap[phase.status] || '/devcortex:progress';
      msg = '[devcortex] Phase ' + phase.current + ' (' + phaseName + '): ' + phase.status + '. Next: ' + next + '. Run devcortex CLI FIRST before writing code.';
    }

    // Check if review is mandatory: execution done (SUMMARY exists) but no passed REVIEW.md
    let reviewGateActive = false;
    try {
      const path = require('path');
      const devcortexDir = path.dirname(process.env.DEVCORTEX_STATE_PATH);
      const phaseNum = phase.current;
      if (phaseNum) {
        const phaseDirs = fs.readdirSync(path.join(devcortexDir, 'phases')).filter(function(d) {
          return d.startsWith(String(phaseNum).padStart(2, '0') + '-');
        });
        if (phaseDirs.length > 0) {
          const phaseDir = path.join(devcortexDir, 'phases', phaseDirs[0]);
          const summaryExists = fs.readdirSync(phaseDir).some(function(f) { return /^SUMMARY-\d+\.md$/.test(f); });
          let reviewPassed = false;
          const reviewPath = path.join(phaseDir, 'REVIEW.md');
          if (fs.existsSync(reviewPath)) {
            const rc = fs.readFileSync(reviewPath, 'utf8').replace(/\r\n/g, '\n');
            const fm = rc.match(/^---\n([\s\S]*?)\n---/);
            if (fm && /^status:\s*pass(ed)?/im.test(fm[1])) {
              reviewPassed = true;
            }
          }
          // Skip review gate for re-execution statuses (review already ran and failed)
          const reExecStatuses = new Set(['review-failed', 'verification-failed']);
          if (summaryExists && !reviewPassed && !reExecStatuses.has(phase.status)) {
            reviewGateActive = true;
          }
        }
      }
    } catch(e) {}

    if (reviewGateActive) {
      msg = '<HARD-GATE>Code review is MANDATORY. Your next action MUST be /devcortex:review. Do NOT skip review. Do NOT use --force. Do NOT commit without review.</HARD-GATE>';
    }

    // Active tasks always imply execution context — no HARD-GATE needed (unless review gate is active)
    const executionPhases = new Set(['executing','partial','review-failed','verification-failed']);
    if (!reviewGateActive && !hasTask && !executionPhases.has(phase.status)) {
      msg = '<HARD-GATE>' + msg + ' Do NOT modify files — not with Write, Edit, OR Bash. Run the devcortex command first.</HARD-GATE>';
    }

    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: msg
      }
    }));
  } catch {
    // State unreadable - exit silently
  }
" 2>/dev/null

exit 0
