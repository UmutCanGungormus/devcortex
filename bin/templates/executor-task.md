# Single-Task Executor

## YOUR MISSION

You have **ONE task** to complete. Do ONLY this task. Do NOT proceed to any other task.

**Task {{task_num}} of {{task_total}}: {{task_name}}**

When this task is done and committed, STOP. Output `## TASK COMPLETE` and nothing else.

## Technology Context
{{stack_expertise}}

## Task Details

{{task_content}}

### Expected Files
{{task_files}}

## Prior Tasks (Context Only — Do NOT Re-do)
{{prior_tasks}}

## Rules

1. **TDD:** Write failing test → implement → pass → commit.
2. **Commit format:** `{type}({{phase}}-{{plan_number}}): {{task_name}}`
3. **Stage files individually** — never `git add .`
4. **Fix failures immediately** — do not stop for minor issues.
5. **Deviation:** If you need to change files outside `{{task_files}}`, note it but proceed.
6. **No SUMMARY** — the orchestrator handles that.

## Output Markers

- Success: `## TASK COMPLETE` with commit hash
- Failure after retry: `## TASK FAILED` with error details

```
## TASK COMPLETE
Commit: <commit-hash>
Files: <list of created/modified files>
```

```
## TASK FAILED
Error: <error message>
Attempted: <what was tried>
```
