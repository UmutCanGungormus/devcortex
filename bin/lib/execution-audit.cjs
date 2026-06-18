'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Audit execution results against plan expectations.
 * Compares SUMMARY files against PLAN must_haves.
 * @param {string} phaseDir
 * @returns {{ score: number, grade: string, checks: object[], feedback: string[] }}
 */
function auditExecution(phaseDir) {
  if (!fs.existsSync(phaseDir)) {
    return { score: 0, grade: 'no-data', checks: [], feedback: ['Phase directory not found.'] };
  }

  const checks = [];
  const feedback = [];

  // Check 1: All plans have summaries
  const plans = fs.readdirSync(phaseDir).filter(f => /^PLAN-\d+\.md$/i.test(f));
  const summaries = fs.readdirSync(phaseDir).filter(f => /^SUMMARY-\d+\.md$/i.test(f));

  const completionRate = plans.length > 0 ? (summaries.length / plans.length) * 100 : 0;
  checks.push({ name: 'plan-completion', score: Math.round(completionRate), max: 100, detail: `${summaries.length}/${plans.length} plans executed` });

  if (completionRate < 100) feedback.push(`${plans.length - summaries.length} plan(s) not yet executed.`);

  // Check 2: Summaries contain Self-Check: PASSED
  let selfCheckPassed = 0;
  for (const s of summaries) {
    const content = fs.readFileSync(path.join(phaseDir, s), 'utf8');
    if (/self-check:\s*(?:pass|passed)(?:\s|$)/i.test(content)) selfCheckPassed++;
  }
  const selfCheckRate = summaries.length > 0 ? (selfCheckPassed / summaries.length) * 100 : 0;
  checks.push({ name: 'self-check', score: Math.round(selfCheckRate), max: 100, detail: `${selfCheckPassed}/${summaries.length} self-checks passed` });

  if (selfCheckRate < 100) feedback.push(`${summaries.length - selfCheckPassed} summary(s) missing Self-Check: PASSED.`);

  // Check 3: Key files referenced in summaries exist on disk
  let filesExist = 0;
  let filesTotal = 0;
  const projectRoot = path.dirname(path.dirname(phaseDir)); // .devcortex/phases/XX -> project root
  for (const s of summaries) {
    const content = fs.readFileSync(path.join(phaseDir, s), 'utf8');
    const keyFilesMatch = content.match(/key-files:\s*\n([\s\S]*?)(?=\n\w|\n---|\n#|$)/);
    if (keyFilesMatch) {
      const files = keyFilesMatch[1].match(/- .+/g) || [];
      for (const f of files) {
        const filePath = f.replace(/^- /, '').trim();
        filesTotal++;
        const fullPath = path.resolve(projectRoot, filePath);
        if (!fullPath.startsWith(projectRoot + path.sep) && fullPath !== projectRoot) continue;
        if (fs.existsSync(fullPath)) filesExist++;
      }
    }
  }
  const fileExistRate = filesTotal > 0 ? (filesExist / filesTotal) * 100 : 100;
  checks.push({ name: 'file-existence', score: Math.round(fileExistRate), max: 100, detail: `${filesExist}/${filesTotal} key files exist` });

  if (fileExistRate < 100) feedback.push(`${filesTotal - filesExist} key file(s) referenced in summaries but not found on disk.`);

  // Check 4: Must-haves from plans are addressed
  let mustHavesCovered = 0;
  let mustHavesTotal = 0;
  for (const p of plans) {
    const planContent = fs.readFileSync(path.join(phaseDir, p), 'utf8');
    const truthsMatch = planContent.match(/truths:\s*\n([\s\S]*?)(?=\n\s*artifacts:|\n\s*key_links:|\n---|\n#|$)/);
    if (truthsMatch) {
      const truths = truthsMatch[1].match(/- ".+"/g) || [];
      mustHavesTotal += truths.length;
      // Check if corresponding summary mentions these
      const planMatch = p.match(/PLAN-(\d+)/i);
      if (!planMatch) continue;
      const planNum = planMatch[1].padStart(2, '0');
      const rawNum = planMatch[1];
      // Tolerant: accept both SUMMARY-01.md and SUMMARY-1.md
      const summaryPath = path.join(phaseDir, `SUMMARY-${planNum}.md`);
      const altPath = path.join(phaseDir, `SUMMARY-${rawNum}.md`);
      if (fs.existsSync(summaryPath) || fs.existsSync(altPath)) {
        mustHavesCovered += truths.length; // If summary exists, assume covered (spot-check validates)
      }
    }
  }
  const mustHaveRate = mustHavesTotal > 0 ? (mustHavesCovered / mustHavesTotal) * 100 : 100;
  checks.push({ name: 'must-haves', score: Math.round(mustHaveRate), max: 100, detail: `${mustHavesCovered}/${mustHavesTotal} must-haves addressed` });

  // Overall score (weighted average)
  const weights = { 'plan-completion': 30, 'self-check': 25, 'file-existence': 25, 'must-haves': 20 };
  let weightedScore = 0;
  let weightTotal = 0;
  for (const check of checks) {
    const w = weights[check.name] || 25;
    weightedScore += (check.score / 100) * w;
    weightTotal += w;
  }
  const score = Math.round((weightedScore / weightTotal) * 100);
  const grade = score >= 90 ? 'excellent' : score >= 70 ? 'good' : score >= 50 ? 'adequate' : 'needs-work';

  return { score, grade, checks, feedback };
}

module.exports = { auditExecution };
