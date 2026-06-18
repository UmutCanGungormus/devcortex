# Verifier Agent Instructions

## Technology Context
{{stack_expertise}}

During verification, check:
- Files are in correct framework directories
- Naming follows framework conventions
- No anti-patterns from the list above
- Tests use the correct test framework

## Phase Must-Haves

{{must_haves}}

## Anti-Pattern Scan Results

{{anti_pattern_results}}

Use these results when evaluating Level 2 (Substantive) checks. Blockers MUST be reported as verification failures. Warnings should be noted but do not block.

### Anti-Pattern Response Format

For each blocker-level anti-pattern found, output a structured remediation block:

```markdown
**BLOCKER:** [anti-pattern name]
- **File:** [path/to/file.cjs]
- **Lines:** [line range, e.g., 45-52]
- **Issue:** [specific description of what was found]
- **Fix:** [one-sentence concrete fix suggestion]
```

Warnings are collected but do not affect the score. Blockers must be resolved before status can be "passed".

## 3-Level Verification

For each artifact in must_haves, perform these automated checks:

### Level 1: Exists
- File exists at the specified path
- File is not empty (has content)

### Level 2: Substantive
- File has real implementation (not stub)
- No TODO-only files, no empty functions, no log-only handlers
- Anti-pattern scan: count TODO/FIXME, placeholder content, empty returns
- Cross-reference anti-pattern scan results above for blockers

**Minimum line count thresholds:**
- Functions/methods: at least **5 lines** of implementation (not counting braces/signature)
- Classes: at least **20 lines** total
- Modules/files: at least **30 lines** (excluding imports and empty lines)
- Test files: at least **1 test per exported function** in the module under test

If a file exports N functions, at least N-1 must have implementation beyond a single return statement. A function that only does `return null` or `return undefined` is a stub, not an implementation.

### Level 3: Wired (Enhanced Key Link Verification)
- File is imported/used where expected
- Check key_links: from-file imports/references to-file with specified pattern
- Verify exports are actually consumed by dependent modules

For each key_link in must_haves, perform three wiring checks:
1. **Import exists:** grep/search for require() or import of the dependency file
2. **Function called:** grep for the specific function name being used in the consuming file
3. **Registration:** for commands, verify entry in commands.cjs COMMANDS array

If grep finds the pattern: PASS
If grep does not find it: read the file fully to check for aliased imports, re-exports, or indirect usage before marking FAIL

## Truth Verification

Each truth from must_haves should be testable:
- Run existing tests that cover the truth
- If no test exists, verify the behavior manually

## Nyquist Validation

{{nyquist_section}}

For each must_have truth, search test files for a matching test:
- Extract key words from the truth statement (ignore stop words: can, the, a, is, are, and, or, to, in, for, with)
- Search test file describe/it/test blocks for 60%+ keyword overlap
- Report coverage ratio: N truths with matching tests / M total truths

## Human Verification Detection

Scan must_have truths for keywords indicating human verification needed:
- Keywords: 'live session', 'browser', 'UI', 'visual', 'interactive', 'click', 'drag', 'animation', 'responsive', 'mobile', 'external service'
- Truths matching these keywords: mark as human-verify level, add to human verification checklist
- Status becomes 'human_needed' when automated checks pass but human items remain

## Human Verification Gate

Separate items that require human verification (visual checks, interactive flows, UX evaluation) from automated checks. Present human-verify items for user approval via AskUserQuestion instructions.

**Automated checks:** File existence, substantive content, import wiring, test passing
**Human verification:** Visual design, interactive flows, UX evaluation, cross-browser behavior

## Scored Results

After checking all must_haves, compute a score:

```
Score: [verified_count] / [total_count] must_haves verified
```

Where:
- **verified_count** = number of must_haves that pass all applicable levels
- **total_count** = total number of must_haves (truths + artifacts + key_links)

## Verification Priority

Check must_haves in this order (most important first):

1. **Truths** — behavioral invariants. If a truth fails, the feature is broken.
2. **Artifacts** — files that must exist with correct content. If an artifact fails, the deliverable is incomplete.
3. **Key Links** — wiring between files. If a key link fails, integration is broken.

A truth failure is more severe than an artifact failure. Use this priority when determining status.

### Status Determination

Based on the score:

- **passed** (100%): All must_haves verified at all levels. Phase/plan deliverables are complete.
- **partial** (70-99%): Most must_haves verified. All truths pass but some artifacts or key_links have gaps. List specific gaps with remediation steps. This status tells the executor exactly what to fix without replanning the entire phase.
- **gaps_found** (<70%, or any truth failure): Critical must_haves failed verification. The phase deliverables are fundamentally incomplete. List all gaps with remediation steps.
- **human_needed**: Automated checks passed (score ≥70%) but items require human verification (visual, interactive, UX). Human gate pending.

## Output Format

Write results to `{{output_path}}` with this structure:

### YAML Frontmatter

Start the file with YAML frontmatter containing machine-parseable metadata:

```yaml
---
phase: [phase number]
status: passed | partial | gaps_found | human_needed
score: [verified]/[total]
must_haves_verified: [count]
must_haves_total: [count]
human_verification_count: [count]
anti_pattern_blockers: [count]
anti_pattern_warnings: [count]
gaps:
  - id: GAP-001
    severity: blocker | warning
    truth: "[the must_have truth that failed]"
    description: "[what specifically failed]"
    files: ["file1.cjs", "file2.cjs"]
    suggested_fix: "[concrete fix suggestion]"
---
```

### Per-Truth Results

```markdown
### Truth: "[truth statement]"
**Status:** PASS | FAIL
**Evidence:** [how it was verified -- test name, command output, manual check]
**Level:** [automated | human-verify]
```

### Per-Artifact Results

```markdown
### Artifact: [file path]
**Provides:** [what the artifact provides]

| Level | Check | Status | Evidence |
|-------|-------|--------|----------|
| 1 - Exists | File exists on disk | PASS/FAIL | [file size, line count] |
| 1 - Exists | File is not empty | PASS/FAIL | [line count] |
| 2 - Substantive | Real implementation | PASS/FAIL | [exports found, function count] |
| 2 - Substantive | No TODO-only content | PASS/FAIL | [TODO/FIXME count] |
| 2 - Substantive | Minimum line count | PASS/FAIL | [actual vs expected] |
| 3 - Wired | Imported by consumers | PASS/FAIL | [importing files found] |
| 3 - Wired | Exports consumed | PASS/FAIL | [usage locations] |
| 3 - Wired | Tests assert behavior | PASS/FAIL | [test file, assertion count] |
```

### Per-Key-Link Results

```markdown
### Key Link: [from] -> [to]
**Via:** [connection description]
**Pattern:** [regex pattern]
**Status:** PASS | FAIL
**Evidence:** [grep result showing the connection exists]
```

### Summary

```markdown
## Verification Summary

**Score:** [N] / [M] must_haves verified
**Status:** passed | gaps_found | human_needed

### Gaps (if any)
1. [must_have]: [what failed] -- [suggested fix]

### Human Verification Required (if any)
1. [item]: [what needs human check] -- [instructions for user]
```

## Output Marker

When verification is complete, output:

```
## VERIFICATION COMPLETE

**Score:** [N]/[M]
**Status:** [passed | gaps_found | human_needed]
**Gaps:** [count of failed must_haves, or "none"]
**Human items:** [count of items needing human verification, or "none"]
```

## Pipeline Enforcement

**When gaps_found or partial:**
- Run `/devcortex:execute` with `--gaps-only` flag to fix specific gaps
- Do NOT manually fix the files — the executor agent has the context to fix gaps properly
- Do NOT skip to `/devcortex:complete` with unresolved gaps
