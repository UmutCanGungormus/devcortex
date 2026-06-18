#!/bin/bash
# hooks/pre-tool-use-secrets.sh
# PreToolUse hook — HARD BLOCKS Write/Edit containing secret patterns
# exit 0 = allow, exit 2 = BLOCK (tool does NOT execute)
# Reuses patterns from bin/lib/security.cjs

# Early exit: only gate Write/Edit tools
case "$CLAUDE_TOOL_NAME" in
  Write|Edit|MultiEdit) ;;
  *) exit 0 ;;
esac

# Timeout: kill after 5 seconds
( sleep 5 && kill $$ 2>/dev/null ) &
WATCHDOG_PID=$!
trap "kill $WATCHDOG_PID 2>/dev/null" EXIT

# Capture stdin once
HOOK_INPUT=$(cat)

# Extract content to scan and run secret detection via inline Node.js
RESULT=$(echo "$HOOK_INPUT" | node -e "
  let d=''; process.stdin.on('data',c=>d+=c); process.stdin.on('end',()=>{
    try {
      const input = JSON.parse(d);
      const toolName = process.env.CLAUDE_TOOL_NAME || '';

      // Extract content based on tool type
      let content = '';
      let filePath = '';
      if (toolName === 'Write') {
        content = (input.tool_input && input.tool_input.content) || '';
        filePath = (input.tool_input && input.tool_input.file_path) || '';
      } else if (toolName === 'Edit') {
        content = (input.tool_input && input.tool_input.new_string) || '';
        filePath = (input.tool_input && input.tool_input.file_path) || '';
      } else if (toolName === 'MultiEdit') {
        filePath = (input.tool_input && input.tool_input.file_path) || '';
        const edits = (input.tool_input && input.tool_input.edits) || [];
        content = edits.map(e => e.new_string || '').join('\\n');
      }

      if (!content) {
        console.log('ALLOW');
        process.exit(0);
      }

      // Check if file is in a test directory (relaxed — warn, don't block)
      const isTest = /[/\\\\](test|__tests__|tests)[/\\\\]/.test(filePath) ||
                     /\.(test|spec)\.(js|cjs|mjs|ts)$/.test(filePath);

      // 9 secret patterns from security.cjs
      const PATTERNS = [
        { name: 'Stripe Key',         regex: /sk_(?:live|test)_[a-zA-Z0-9]{10,}/ },
        { name: 'OpenAI Key',         regex: /sk-(?:proj-)?[a-zA-Z0-9_-]{20,}/ },
        { name: 'AWS Access Key',     regex: /AKIA[0-9A-Z]{16}/ },
        { name: 'GitHub Token',       regex: /gh[ps]_[A-Za-z0-9_]{36,}/ },
        { name: 'Password Assignment', regex: /(?:password|passwd|pwd)\s*[:=]\s*['\"][^'\"]+['\"]/i },
        { name: 'PEM Key',            regex: /-----BEGIN (?:RSA |EC |DSA )?PRIVATE KEY-----/ },
        { name: 'MongoDB URI',        regex: /mongodb(?:\+srv)?:\/\/[^\s]+/ },
        { name: 'Postgres URI',       regex: /postgres(?:ql)?:\/\/[^\s]+/ },
        { name: 'Bearer Token',       regex: /Bearer\s+[a-zA-Z0-9\-._~+\/]+=*/ }
      ];

      const matches = [];
      for (const p of PATTERNS) {
        if (p.regex.test(content)) {
          matches.push(p.name);
        }
      }

      if (matches.length === 0) {
        console.log('ALLOW');
        process.exit(0);
      }

      if (isTest) {
        // Test files: warn but don't block
        process.stderr.write('[devcortex] WARNING: Secret pattern detected in test file: ' + matches.join(', ') + '. Consider using env vars or fixtures.\n');
        console.log('ALLOW');
        process.exit(0);
      }

      // Production code: BLOCK
      console.log('BLOCK:' + matches.join(', '));
      process.exit(2);
    } catch {
      // Hook failure must not block work
      console.log('ALLOW');
      process.exit(0);
    }
  });
" 2>/dev/null)

# If node exited with 2, propagate the block with stderr message
EXIT_CODE=$?
if [ $EXIT_CODE -eq 2 ]; then
  MATCH_NAMES=$(echo "$RESULT" | sed 's/^BLOCK://')
  echo "BLOCKED: ${MATCH_NAMES} detected. Remove secret before writing." >&2
  exit 2
fi

exit 0
