'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseRequirements } = require('./requirements.cjs');
const { atomicWriteSync } = require('./state.cjs');
const { parseRoadmap } = require('./roadmap.cjs');
const { output, error } = require('./core.cjs');
const { isPhaseComplete } = require('./phase-utils.cjs');

/**
 * Build a requirement matrix Map for the given scoped requirement IDs.
 * Each entry: { required: true, verified: false, built: false }
 * @param {string[]} scopedReqIds
 * @returns {Map<string, {required: boolean, verified: boolean, built: boolean}>}
 */
function buildRequirementMatrix(scopedReqIds) {
  const matrix = new Map();
  for (const reqId of scopedReqIds) {
    matrix.set(reqId, { required: true, verified: false, built: false });
  }
  return matrix;
}

/**
 * Walk .devcortex/phases/VERIFICATION.md files and mark verified=true in matrix.
 * Tolerant matching: accepts checkbox format (- [x] ID), plain mentions of req IDs,
 * and common AI agent output variations.
 * @param {string} devcortexDir
 * @param {Map} matrix
 */
function crossReferenceVerifications(devcortexDir, matrix) {
  const phasesDir = path.join(devcortexDir, 'phases');
  if (!fs.existsSync(phasesDir)) return;

  const reqIds = [...matrix.keys()];
  if (reqIds.length === 0) return;

  for (const dir of fs.readdirSync(phasesDir)) {
    const verPath = path.join(phasesDir, dir, 'VERIFICATION.md');
    if (!fs.existsSync(verPath)) continue;

    const content = fs.readFileSync(verPath, 'utf8');

    // Strategy 1: checkbox format — "- [x] REQ_ID"
    const checkboxRegex = /- \[x\] (\S+)/g;
    let match;
    while ((match = checkboxRegex.exec(content)) !== null) {
      if (matrix.has(match[1])) {
        matrix.get(match[1]).verified = true;
      }
    }

    // Strategy 2: scan for any mention of requirement IDs in the content
    // This catches formats like "1.1: PASSED", "**1.1** verified", "REQ 1.1 — done" etc.
    for (const reqId of reqIds) {
      if (matrix.get(reqId).verified) continue; // already found
      // Look for the reqId as a distinct token (not part of a larger number)
      const escaped = reqId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const idRegex = new RegExp(`(?:^|[\\s|*_\\-:])${escaped}(?:[\\s|*_\\-:,;)]|$)`, 'm');
      if (idRegex.test(content)) {
        matrix.get(reqId).verified = true;
      }
    }
  }
}

/**
 * Walk .devcortex/phases/SUMMARY-*.md files and mark built=true in matrix.
 * Tolerant matching: accepts frontmatter format (requirements-completed: [...]),
 * plain mentions of req IDs, and common AI agent output variations.
 * @param {string} devcortexDir
 * @param {Map} matrix
 */
function crossReferenceSummaries(devcortexDir, matrix) {
  const phasesDir = path.join(devcortexDir, 'phases');
  if (!fs.existsSync(phasesDir)) return;

  const reqIds = [...matrix.keys()];
  if (reqIds.length === 0) return;

  for (const dir of fs.readdirSync(phasesDir)) {
    const phaseDir = path.join(phasesDir, dir);
    if (!fs.statSync(phaseDir).isDirectory()) continue;

    for (const f of fs.readdirSync(phaseDir)) {
      if (!/^SUMMARY-?\d*\.md$/i.test(f)) continue;

      const content = fs.readFileSync(path.join(phaseDir, f), 'utf8');

      // Strategy 1: frontmatter format — "requirements-completed: [1.1, 1.2]"
      const fmMatch = content.match(/requirements-completed:\s*\[([^\]]*)\]/);
      if (fmMatch) {
        const fmIds = fmMatch[1].split(',').map(s => s.trim()).filter(Boolean);
        for (const reqId of fmIds) {
          if (matrix.has(reqId)) {
            matrix.get(reqId).built = true;
          }
        }
      }

      // Strategy 2: scan for any mention of requirement IDs in the content
      for (const reqId of reqIds) {
        if (matrix.get(reqId).built) continue; // already found
        const escaped = reqId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const idRegex = new RegExp(`(?:^|[\\s|*_\\-:])${escaped}(?:[\\s|*_\\-:,;)]|$)`, 'm');
        if (idRegex.test(content)) {
          matrix.get(reqId).built = true;
        }
      }
    }
  }
}

/**
 * Find discrepancies in the requirement matrix.
 * @param {Map} matrix
 * @returns {Array<{reqId: string, type: string, detail: string}>}
 */
function findDiscrepancies(matrix) {
  const discrepancies = [];

  for (const [reqId, entry] of matrix) {
    if (entry.required && !entry.verified) {
      discrepancies.push({
        reqId,
        type: 'not-verified',
        detail: `Requirement ${reqId} exists but has no verification evidence`
      });
    }
    if (entry.required && !entry.built) {
      discrepancies.push({
        reqId,
        type: 'not-built',
        detail: `Requirement ${reqId} exists but has no summary/build evidence`
      });
    }
    if (!entry.required && entry.verified) {
      discrepancies.push({
        reqId,
        type: 'orphan',
        detail: `Verification found for ${reqId} but it is not a scoped requirement`
      });
    }
  }

  return discrepancies;
}

/**
 * Generate a Markdown audit report.
 * @param {Map} matrix
 * @param {Array} discrepancies
 * @param {string} version
 * @returns {string}
 */
function generateReport(matrix, discrepancies, version) {
  const total = [...matrix.values()].filter(e => e.required).length;
  const verified = [...matrix.values()].filter(e => e.required && e.verified).length;
  const built = [...matrix.values()].filter(e => e.required && e.built).length;
  const date = new Date().toISOString().slice(0, 10);
  const verdict = discrepancies.length === 0 ? 'PASS' : 'FAIL';

  const lines = [
    '---',
    `version: ${version}`,
    `date: ${date}`,
    `total: ${total}`,
    `verified: ${verified}`,
    `built: ${built}`,
    `discrepancy_count: ${discrepancies.length}`,
    `verdict: ${verdict}`,
    '---',
    '',
    `# Milestone Audit: ${version}`,
    '',
    '## Requirement Matrix',
    '',
    '| Req | Required | Verified | Built | Status |',
    '|-----|----------|----------|-------|--------|'
  ];

  for (const [reqId, entry] of matrix) {
    const status = entry.required && entry.verified && entry.built
      ? 'OK'
      : entry.required ? 'GAP' : 'ORPHAN';
    lines.push(
      `| ${reqId} | ${entry.required ? 'Yes' : 'No'} | ${entry.verified ? 'Yes' : 'No'} | ${entry.built ? 'Yes' : 'No'} | ${status} |`
    );
  }

  lines.push('');

  if (discrepancies.length > 0) {
    lines.push('## Discrepancies');
    lines.push('');
    for (const d of discrepancies) {
      lines.push(`- **${d.reqId}** (${d.type}): ${d.detail}`);
    }
    lines.push('');
  }

  lines.push('## Summary');
  lines.push('');
  lines.push(`Verdict: **${verdict}**`);
  lines.push('');
  if (verdict === 'PASS') {
    lines.push('All scoped requirements have both verification and build evidence.');
  } else {
    lines.push(`${discrepancies.length} discrepancy(ies) found. Resolve gaps before milestone completion.`);
  }
  lines.push('');

  return lines.join('\n');
}

/**
 * Write audit report file to .devcortex/audits/.
 * Creates directory if missing.
 * @param {string} devcortexDir
 * @param {string} version
 * @param {string} report
 */
function writeAuditFile(devcortexDir, version, report) {
  const auditsDir = path.join(devcortexDir, 'audits');
  if (!fs.existsSync(auditsDir)) {
    fs.mkdirSync(auditsDir, { recursive: true });
  }
  const filePath = path.join(auditsDir, `${version}-audit.md`);
  atomicWriteSync(filePath, report);
}

/**
 * Run the full audit flow.
 * @param {string} devcortexDir
 * @param {object} state - Devcortex state object
 * @param {object} opts - Options
 * @returns {{ action: string, discrepancies: Array, report_path: string, verifiedReqIds: string[] }}
 */
function runAudit(devcortexDir, state, opts = {}) {
  // 1. Parse requirements
  const { requirements } = parseRequirements(devcortexDir);
  const allReqIds = requirements.map(r => r.id);

  // 2. Scope to completed/verified phases (reuse logic from complete.cjs)
  const completedPhaseReqs = new Set();
  try {
    const roadmap = parseRoadmap(devcortexDir);
    for (const phase of roadmap.phases) {
      const phaseSt = (phase.status || '').toLowerCase();
      if (isPhaseComplete(phase.status) || phaseSt === 'verified') {
        for (const req of phase.requirements) {
          completedPhaseReqs.add(req);
        }
      }
    }
  } catch {
    // If roadmap parse fails, use all requirements
    allReqIds.forEach(r => completedPhaseReqs.add(r));
  }

  const scopedReqIds = allReqIds.filter(r => completedPhaseReqs.has(r));

  // 3. Build matrix and cross-reference
  const matrix = buildRequirementMatrix(scopedReqIds);
  crossReferenceVerifications(devcortexDir, matrix);
  crossReferenceSummaries(devcortexDir, matrix);

  // 4. Find discrepancies
  const discrepancies = findDiscrepancies(matrix);

  // 5. Generate and write report
  const version = state.milestone ? state.milestone.current : 'v1.0';
  const report = generateReport(matrix, discrepancies, version);
  writeAuditFile(devcortexDir, version, report);

  // 6. Collect verifiedReqIds (both verified AND built)
  const verifiedReqIds = [];
  for (const [reqId, entry] of matrix) {
    if (entry.required && entry.verified && entry.built) {
      verifiedReqIds.push(reqId);
    }
  }

  const reportPath = path.join(devcortexDir, 'audits', `${version}-audit.md`);

  return {
    action: 'audit-complete',
    discrepancies,
    report_path: reportPath,
    verifiedReqIds
  };
}

module.exports = {
  buildRequirementMatrix,
  crossReferenceVerifications,
  crossReferenceSummaries,
  findDiscrepancies,
  generateReport,
  writeAuditFile,
  runAudit
};
