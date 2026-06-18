#!/bin/bash
# hooks/post-tool-use-quality.sh
# PostToolUse hook — ADVISORY anti-pattern scanner after Write/Edit
# Reuses patterns from bin/lib/anti-patterns.cjs
# Output: JSON with hookSpecificOutput.additionalContext

# Early exit: only scan after Write/Edit
case "$CLAUDE_TOOL_NAME" in
  Write|Edit) ;;
  *) exit 0 ;;
esac

# Timeout: kill after 5 seconds
( sleep 5 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# Capture stdin once
HOOK_INPUT=$(cat)

# Extract file path from tool input
FILE_PATH=$(echo "$HOOK_INPUT" | node -e "
  let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
    try {
      const input = JSON.parse(d);
      console.log((input.tool_input && input.tool_input.file_path) || '');
    } catch { console.log(''); }
  });
" 2>/dev/null)

# No file path = nothing to scan
if [ -z "$FILE_PATH" ] || [ ! -f "$FILE_PATH" ]; then
  exit 0
fi

# Scan the file for anti-patterns via inline Node.js
export SCAN_FILE="$FILE_PATH"
node -e "
  const fs = require('fs');
  const path = require('path');

  try {
    const filePath = process.env.SCAN_FILE;
    const content = fs.readFileSync(filePath, 'utf8');
    const ext = path.extname(filePath).toLowerCase();
    const base = path.basename(filePath).toLowerCase();

    // Determine pattern set based on file type
    let patterns = [];

    if (base.includes('.test.') || base.includes('.spec.')) {
      // Test file patterns
      patterns = [
        { name: 'Skipped Test',    regex: /(?:it\.skip|xit|xdescribe|describe\.skip)\s*\(/, severity: 'block' },
        { name: 'Empty Test Body', regex: /it\s*\(\s*['\"][^'\"]*['\"]\s*,\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/, severity: 'block' }
      ];
    } else if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
      // JS patterns
      patterns = [
        { name: 'Empty Function Body',  regex: /function\s+\w+\s*\([^)]*\)\s*\{\s*\}/, severity: 'block' },
        { name: 'TODO/FIXME Comment',   regex: /\/\/\s*(TODO|FIXME|HACK)\b/, severity: 'block' },
        { name: 'Log-Only Error Handler', regex: /catch\s*\([^)]*\)\s*\{\s*console\.(log|error|warn)\([^)]*\);\s*\}/, severity: 'warning' },
        { name: 'Not Implemented',       regex: /throw\s+new\s+Error\s*\(\s*['\"]not\s+implemented['\"]\s*\)/i, severity: 'block' },
        { name: 'Empty Return',          regex: /return\s+(null|undefined|\[\s*\]|\{\s*\})\s*;/, severity: 'warning' },
        { name: 'Placeholder Content',   regex: /['\"\`](placeholder|coming soon|lorem ipsum|sample data|test data|dummy)['\"\`]/i, severity: 'warning' }
      ];
    } else if (ext === '.md') {
      // Markdown patterns
      patterns = [
        { name: 'TBD/TODO Placeholder', regex: /^(TBD|TODO)\s*$/m, severity: 'block' },
        { name: 'Empty Section',        regex: /^##\s+.+\n\s*\n(?=##\s|$)/m, severity: 'warning' }
      ];
    } else {
      // Unknown file type — skip
      process.exit(0);
    }

    const messages = [];
    for (const p of patterns) {
      const match = content.match(p.regex);
      if (match) {
        const line = content.slice(0, match.index).split('\n').length;
        if (p.severity === 'block') {
          messages.push('<HARD-GATE>[devcortex] Anti-pattern: ' + p.name + ' at line ' + line + ' in ' + path.basename(filePath) + '. Fix before proceeding.</HARD-GATE>');
        } else {
          messages.push('[devcortex] Anti-pattern warning: ' + p.name + ' at line ' + line + ' in ' + path.basename(filePath));
        }
      }
    }

    if (messages.length > 0) {
      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: messages.join(' | ')
        }
      }));
    }
  } catch {
    // Hook failure must not disrupt work
    process.exit(0);
  }
" 2>/dev/null

exit 0
