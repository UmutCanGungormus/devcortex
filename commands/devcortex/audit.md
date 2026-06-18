---
name: devcortex:audit
description: Audit milestone completion with cross-phase integration verification
argument-hint: "[--phase N]"
allowed-tools:
  - Read
  - Glob
  - Grep
  - Bash
  - Agent
  - AskUserQuestion
---
<objective>
Run a comprehensive milestone audit that verifies:
1. All phase requirements are met (3-source cross-reference)
2. Cross-phase integration wiring is complete (API routes, imports, schemas)
3. Requirements traceability is complete
Blocks milestone completion if critical gaps exist.
</objective>

<context>
`$ARGUMENTS` contains optional flags:
- `--phase N` — Audit a single phase instead of the full milestone
</context>

<critical-rules>
PIPELINE ENFORCEMENT (NON-NEGOTIABLE):
1. Run `npx devcortex audit $ARGUMENTS` FIRST
2. READ the full output — it contains the audit report
3. If gaps are found, fix them before running `/devcortex:complete`
4. Cross-phase integration issues MUST be resolved before milestone completion
</critical-rules>

<process>
1. Run the devcortex CLI to audit:
```bash
npx devcortex audit $ARGUMENTS
```

2. The CLI performs:
   - 3-source cross-reference (PLAN must_haves vs SUMMARY vs VERIFICATION)
   - Cross-phase wiring check (imports, API routes, schema references)
   - Requirements traceability (REQUIREMENTS.md → ROADMAP.md → phase coverage)

3. Review the `.devcortex/audits/<version>-milestone-audit.md` report

4. If gaps found: fix via `/devcortex:execute`, then re-audit
5. If clean: proceed to `/devcortex:complete`
</process>
