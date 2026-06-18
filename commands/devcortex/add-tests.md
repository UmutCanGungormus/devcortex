---
name: devcortex:add-tests
description: Generate test files from phase plans and implementation summaries
argument-hint: "[--phase N] [--json]"
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash
  - Agent
  - AskUserQuestion
---
<objective>
Generate comprehensive test files for a completed phase by:
1. Reading PLAN-*.md to extract must_have requirements
2. Reading SUMMARY-*.md for implementation details
3. Detecting the test framework via stack-expert
4. Producing a test generation prompt for the test-generator agent
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--phase N` — Target a specific phase (default: current)
- `--json` — Output the prompt as JSON
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex add-tests $ARGUMENTS` FIRST
2. READ the full output — it contains the test generation prompt
3. Follow the prompt instructions to generate test files
4. Place tests in the project's standard test directory
</critical-rules>

<process>
1. Run the devcortex CLI to generate test prompt:
```bash
npx devcortex add-tests $ARGUMENTS
```

2. The CLI performs:
   - Reads all PLAN-*.md files for must_have requirements
   - Reads all SUMMARY-*.md files for implementation context
   - Reads VERIFICATION.md for existing verification results
   - Detects test framework from stack-expert (Jest/Vitest/pytest/PHPUnit)
   - Generates a structured test generation prompt

3. Follow the generated prompt to create test files
4. Ensure each must_have has corresponding test coverage
</process>
