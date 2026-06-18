#!/bin/bash
# hooks/post-tool-use-tests.sh
# PostToolUse hook — captures test results into .devcortex/.test-bridge.json
# Output: JSON with hookSpecificOutput.additionalContext summary

# Early exit: only capture after Bash commands
case "$CLAUDE_TOOL_NAME" in
  Bash) ;;
  *) exit 0 ;;
esac

# Timeout: kill after 5 seconds
( sleep 5 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"

# No devcortex directory = nothing to capture into
if [ ! -d "$DEVCORTEX_DIR" ]; then
  exit 0
fi

# Capture stdin once
HOOK_INPUT=$(cat)

# Detect test command and parse results
export DEVCORTEX_DIR_PATH="$DEVCORTEX_DIR"
node -e "
  const fs = require('fs');
  const path = require('path');
  let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
    try {
      const input = JSON.parse(d);
      const cmd = (input.tool_input && input.tool_input.command) || '';
      const response = (input.tool_response && input.tool_response.stdout) ||
                       (input.tool_response && input.tool_response.output) ||
                       (typeof input.tool_response === 'string' ? input.tool_response : '') || '';

      // Detect test commands
      const testPatterns = [
        /\bnpm\s+test\b/,
        /\bnode\s+--test\b/,
        /\bnpx\s+jest\b/,
        /\bnpx\s+vitest\b/,
        /\bnpx\s+mocha\b/,
        /\bvitest\b/,
        /\bjest\b/,
        /\bmocha\b/
      ];

      const isTestCmd = testPatterns.some(p => p.test(cmd));
      if (!isTestCmd) {
        process.exit(0);
      }

      // Parse test results from output
      let passed = null;
      let total = null;
      let passedCount = 0;
      let failedCount = 0;

      // Node test runner format: # tests N, # pass N, # fail N
      const nodeTests = response.match(/# tests\s+(\d+)/);
      const nodePass = response.match(/# pass\s+(\d+)/);
      const nodeFail = response.match(/# fail\s+(\d+)/);
      if (nodeTests) {
        total = parseInt(nodeTests[1], 10);
        passedCount = nodePass ? parseInt(nodePass[1], 10) : 0;
        failedCount = nodeFail ? parseInt(nodeFail[1], 10) : 0;
        passed = failedCount === 0;
      }

      // Jest format: Tests: N passed, N failed, N total (order varies)
      if (total === null) {
        const jestPass = response.match(/Tests:.*?(\d+)\s*passed/);
        const jestFail = response.match(/Tests:.*?(\d+)\s*failed/);
        const jestTotal = response.match(/Tests:\s*.*?(\d+)\s*total/);
        if (jestPass || jestFail) {
          passedCount = jestPass ? parseInt(jestPass[1], 10) : 0;
          failedCount = jestFail ? parseInt(jestFail[1], 10) : 0;
          total = jestTotal ? parseInt(jestTotal[1], 10) : (passedCount + failedCount);
          passed = failedCount === 0;
        }
      }

      // Vitest format: Tests N passed | N failed
      if (total === null) {
        const vitestPass = response.match(/(\d+)\s*passed/);
        const vitestFail = response.match(/(\d+)\s*failed/);
        if (vitestPass || vitestFail) {
          passedCount = vitestPass ? parseInt(vitestPass[1], 10) : 0;
          failedCount = vitestFail ? parseInt(vitestFail[1], 10) : 0;
          total = passedCount + failedCount;
          passed = failedCount === 0;
        }
      }

      // Generic fallback: check exit code from tool_response
      if (total === null) {
        const exitCode = input.tool_response && input.tool_response.exitCode;
        if (exitCode !== undefined && exitCode !== null) {
          passed = exitCode === 0;
          total = 0;
          passedCount = 0;
          failedCount = 0;
        } else {
          // Cannot determine test results — skip
          process.exit(0);
        }
      }

      // Write bridge file
      const bridge = {
        last_run: new Date().toISOString(),
        command: cmd,
        passed: passed,
        total: total,
        passed_count: passedCount,
        failed_count: failedCount
      };

      const bridgePath = path.join(process.env.DEVCORTEX_DIR_PATH, '.test-bridge.json');
      fs.writeFileSync(bridgePath, JSON.stringify(bridge, null, 2), 'utf8');

      // Output summary via hookSpecificOutput
      const summary = passed
        ? '[devcortex] Tests: ' + passedCount + '/' + total + ' passed'
        : '[devcortex] Tests: FAILED ' + failedCount + '/' + total;

      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: summary
        }
      }));
    } catch {
      // Hook failure must not disrupt work
      process.exit(0);
    }
  });
" <<< "$HOOK_INPUT" 2>/dev/null

exit 0
