// bin/lib/plan-scorer.cjs
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Score a single plan file on six quality dimensions.
 * Returns a composite 0-100 score with per-dimension breakdown.
 *
 * Dimensions:
 *   coverage        (0-20) — requirements addressed by tasks
 *   taskCompleteness (0-20) — tasks have behavior/action/verify/done
 *   dependencySoundness (0-15) — file dependencies between tasks are consistent
 *   tddPresence     (0-15) — tasks specify test behaviors
 *   scopeControl    (0-15) — plan within bounds (<=8 files, 2-4 tasks)
 *   specificity     (0-15) — file paths explicit, not vague
 *
 * @param {string} planContent - Raw markdown content of a PLAN-*.md file
 * @returns {{ score: number, grade: string, dimensions: object, feedback: string[] }}
 */
function scorePlan(planContent) {
  if (!planContent || typeof planContent !== 'string') {
    return { score: 0, grade: 'needs-work', dimensions: {}, feedback: ['No plan content provided.'] };
  }

  const trimmed = planContent.trim();
  if (!trimmed) {
    return { score: 0, grade: 'needs-work', dimensions: {}, feedback: ['Plan content is empty.'] };
  }

  const dimensions = {
    coverage: scoreCoverage(trimmed),
    taskCompleteness: scoreTaskCompleteness(trimmed),
    dependencySoundness: scoreDependencySoundness(trimmed),
    tddPresence: scoreTddPresence(trimmed),
    scopeControl: scoreScopeControl(trimmed),
    specificity: scoreSpecificity(trimmed)
  };

  const score = Object.values(dimensions).reduce((sum, d) => sum + d.score, 0);
  const grade = determineGrade(score);
  const feedback = Object.values(dimensions).flatMap(d => d.feedback || []);

  return { score, grade, dimensions, feedback };
}

/**
 * Determine letter grade from numeric score.
 * @param {number} score
 * @returns {string}
 */
function determineGrade(score) {
  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 40) return 'adequate';
  return 'needs-work';
}

// ---------------------------------------------------------------------------
// Dimension 1: Coverage (0-20)
// Does the plan address requirements listed in frontmatter?
// ---------------------------------------------------------------------------
function scoreCoverage(content) {
  let score = 0;
  const feedback = [];

  // Extract requirements from YAML frontmatter
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  const frontmatter = fmMatch ? fmMatch[1] : '';

  // Count requirements listed in frontmatter (e.g., "requirements:\n  - REQ-01")
  const reqLines = [];
  const reqBlockMatch = frontmatter.match(/requirements:\s*\n((?:\s+-[^\n]*\n?)*)/);
  if (reqBlockMatch) {
    const lines = reqBlockMatch[1].split('\n').filter(l => l.trim().startsWith('-'));
    for (const line of lines) {
      const id = line.replace(/^[\s-]+/, '').trim();
      if (id) reqLines.push(id);
    }
  }

  // Count tasks
  const taskBlocks = extractTaskBlocks(content);
  const taskCount = taskBlocks.length;

  // Also check for <tasks> wrapper as a basic structural signal
  const hasTasksWrapper = /<tasks[\s>]/i.test(content);

  if (taskCount === 0 && !hasTasksWrapper) {
    feedback.push('No <task> elements found in plan.');
    return { score: 0, feedback };
  }

  // Base: tasks exist (+8)
  if (taskCount > 0) score += 8;

  // Requirements coverage: if requirements listed, check they are referenced in task body
  // Search only in the content AFTER frontmatter to avoid false positives
  if (reqLines.length > 0) {
    const afterFrontmatter = fmMatch ? content.slice(fmMatch[0].length) : content;
    const bodyLower = afterFrontmatter.toLowerCase();
    let covered = 0;
    for (const req of reqLines) {
      if (bodyLower.includes(req.toLowerCase())) covered++;
    }
    const ratio = covered / reqLines.length;
    score += Math.round(ratio * 12);
    if (ratio < 1) {
      const missing = reqLines.filter(r => !bodyLower.includes(r.toLowerCase()));
      feedback.push(`Requirements not covered in tasks: ${missing.join(', ')}`);
    }
  } else {
    // No explicit requirements — give partial credit if tasks + objective exist
    const hasObjective = /<objective[\s>]/i.test(content);
    if (hasObjective) score += 8;
    else {
      score += 4;
      feedback.push('No requirements listed in frontmatter and no <objective> section.');
    }
  }

  return { score: Math.min(20, score), feedback };
}

// ---------------------------------------------------------------------------
// Dimension 2: Task Completeness (0-20)
// Do tasks have behavior, action, verify, done fields?
// ---------------------------------------------------------------------------
function scoreTaskCompleteness(content) {
  let score = 0;
  const feedback = [];

  const taskBlocks = extractTaskBlocks(content);
  if (taskBlocks.length === 0) {
    feedback.push('No tasks to evaluate for completeness.');
    return { score: 0, feedback };
  }

  const requiredFields = ['behavior', 'action', 'verify', 'done'];
  let totalFieldScore = 0;

  for (const task of taskBlocks) {
    let taskFieldCount = 0;
    for (const field of requiredFields) {
      const regex = new RegExp(`<${field}[\\s>]`, 'i');
      if (regex.test(task)) taskFieldCount++;
    }
    totalFieldScore += taskFieldCount / requiredFields.length;
  }

  const avgCompleteness = totalFieldScore / taskBlocks.length;
  score = Math.round(avgCompleteness * 20);

  if (avgCompleteness < 1) {
    const missingFields = [];
    for (const field of requiredFields) {
      const regex = new RegExp(`<${field}[\\s>]`, 'i');
      const tasksWithField = taskBlocks.filter(t => regex.test(t)).length;
      if (tasksWithField < taskBlocks.length) {
        missingFields.push(`<${field}> missing in ${taskBlocks.length - tasksWithField}/${taskBlocks.length} tasks`);
      }
    }
    feedback.push(...missingFields);
  }

  return { score: Math.min(20, score), feedback };
}

// ---------------------------------------------------------------------------
// Dimension 3: Dependency Soundness (0-15)
// Are file dependencies between tasks consistent?
// ---------------------------------------------------------------------------
function scoreDependencySoundness(content) {
  let score = 0;
  const feedback = [];

  // Extract files_modified from frontmatter
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  const frontmatter = fmMatch ? fmMatch[1] : '';

  const fmFiles = [];
  const filesBlock = frontmatter.match(/files_modified:\s*\n((?:\s+-[^\n]*\n?)*)/);
  if (filesBlock) {
    const lines = filesBlock[1].split('\n').filter(l => l.trim().startsWith('-'));
    for (const line of lines) {
      const f = line.replace(/^[\s-]+/, '').trim();
      if (f) fmFiles.push(f);
    }
  }

  // Extract <files> from each task
  const taskBlocks = extractTaskBlocks(content);
  const taskFiles = [];
  for (const task of taskBlocks) {
    const filesMatch = task.match(/<files>([\s\S]*?)<\/files>/i);
    if (filesMatch) {
      const parsed = filesMatch[1].split(/[,\n]/).map(f => f.trim()).filter(Boolean);
      taskFiles.push(...parsed);
    }
  }

  const uniqueTaskFiles = [...new Set(taskFiles)];

  if (fmFiles.length === 0 && uniqueTaskFiles.length === 0) {
    feedback.push('No file declarations found in frontmatter or tasks.');
    return { score: 3, feedback }; // Minimal baseline
  }

  // Check 1: frontmatter files_modified declared (+5)
  if (fmFiles.length > 0) score += 5;
  else feedback.push('No files_modified in YAML frontmatter.');

  // Check 2: task-level <files> declared (+5)
  if (uniqueTaskFiles.length > 0) score += 5;
  else feedback.push('No <files> declarations in tasks.');

  // Check 3: consistency — task files should be subset of frontmatter files (+5)
  if (fmFiles.length > 0 && uniqueTaskFiles.length > 0) {
    const fmSet = new Set(fmFiles);
    const orphaned = uniqueTaskFiles.filter(f => !fmSet.has(f));
    if (orphaned.length === 0) {
      score += 5;
    } else {
      score += 2;
      feedback.push(`Task files not in frontmatter files_modified: ${orphaned.join(', ')}`);
    }
  }

  return { score: Math.min(15, score), feedback };
}

// ---------------------------------------------------------------------------
// Dimension 4: TDD Presence (0-15)
// Do tasks specify test behaviors?
// ---------------------------------------------------------------------------
function scoreTddPresence(content) {
  let score = 0;
  const feedback = [];

  const taskBlocks = extractTaskBlocks(content);
  if (taskBlocks.length === 0) {
    feedback.push('No tasks to evaluate for TDD presence.');
    return { score: 0, feedback };
  }

  // Check 1: tasks with tdd="true" attribute (+5)
  const tddTasks = taskBlocks.filter(t => /tdd\s*=\s*["']true["']/i.test(t));
  if (tddTasks.length > 0) {
    score += Math.round((tddTasks.length / taskBlocks.length) * 5);
  } else {
    feedback.push('No tasks have tdd="true" attribute.');
  }

  // Check 2: <behavior> sections with "Test:" lines (+5)
  let behaviorTestCount = 0;
  for (const task of taskBlocks) {
    const behaviorMatch = task.match(/<behavior>([\s\S]*?)<\/behavior>/i);
    if (behaviorMatch) {
      const testLines = behaviorMatch[1].split('\n').filter(l => /^\s*-?\s*Test:/i.test(l));
      if (testLines.length > 0) behaviorTestCount++;
    }
  }
  if (behaviorTestCount > 0) {
    score += Math.round((behaviorTestCount / taskBlocks.length) * 5);
  } else {
    feedback.push('No <behavior> sections contain "Test:" specifications.');
  }

  // Check 3: test files referenced (+5)
  const hasTestFiles = /test\/.*\.test\.(cjs|mjs|js|ts)/i.test(content) ||
                       /\.test\.(cjs|mjs|js|ts)/i.test(content) ||
                       /\.spec\.(cjs|mjs|js|ts)/i.test(content);
  const hasVerifyAutomated = /<automated>/i.test(content);

  if (hasTestFiles && hasVerifyAutomated) {
    score += 5;
  } else if (hasTestFiles || hasVerifyAutomated) {
    score += 3;
    if (!hasTestFiles) feedback.push('No test file paths referenced in plan.');
    if (!hasVerifyAutomated) feedback.push('No <automated> verification commands found.');
  } else {
    feedback.push('No test files or automated verification referenced.');
  }

  return { score: Math.min(15, score), feedback };
}

// ---------------------------------------------------------------------------
// Dimension 5: Scope Control (0-15)
// Is the plan within bounds? (<=8 files, 2-4 tasks)
// ---------------------------------------------------------------------------
function scoreScopeControl(content) {
  let score = 0;
  const feedback = [];

  const taskBlocks = extractTaskBlocks(content);
  const taskCount = taskBlocks.length;

  // Extract all file paths from the plan
  const allFiles = extractFilePaths(content);
  const fileCount = allFiles.length;

  // Task count scoring: 2-4 is ideal
  if (taskCount >= 2 && taskCount <= 4) {
    score += 8;
  } else if (taskCount === 1) {
    score += 4;
    feedback.push('Only 1 task — consider breaking into smaller units.');
  } else if (taskCount >= 5 && taskCount <= 6) {
    score += 5;
    feedback.push(`${taskCount} tasks — consider splitting into multiple plans.`);
  } else if (taskCount > 6) {
    score += 2;
    feedback.push(`${taskCount} tasks is too many — split into multiple plans (target 2-4).`);
  } else {
    feedback.push('No tasks found for scope evaluation.');
  }

  // File count scoring: <=8 is ideal
  if (fileCount > 0 && fileCount <= 8) {
    score += 7;
  } else if (fileCount > 8 && fileCount <= 12) {
    score += 4;
    feedback.push(`${fileCount} files modified — consider narrowing scope (target <=8).`);
  } else if (fileCount > 12) {
    score += 1;
    feedback.push(`${fileCount} files modified — plan scope too broad (target <=8).`);
  } else if (fileCount === 0) {
    score += 3; // Some plans may not list explicit files
  }

  return { score: Math.min(15, score), feedback };
}

// ---------------------------------------------------------------------------
// Dimension 6: Specificity (0-15)
// Are file paths explicit, not vague?
// ---------------------------------------------------------------------------
function scoreSpecificity(content) {
  let score = 0;
  const feedback = [];

  const detectedFiles = extractFilePaths(content);

  // Check 1: explicit file paths present (+5)
  if (detectedFiles.length > 0) {
    score += 5;
  } else {
    feedback.push('No explicit file paths found in plan.');
    return { score: 0, feedback, detectedFiles: [] };
  }

  // Check 2: file paths have extensions (not vague like "the config file") (+5)
  const withExtension = detectedFiles.filter(f => /\.\w{1,5}$/.test(f));
  const extensionRatio = withExtension.length / detectedFiles.length;
  score += Math.round(extensionRatio * 5);
  if (extensionRatio < 0.8) {
    feedback.push('Some file references lack explicit extensions.');
  }

  // Check 3: file paths have directory structure (e.g., bin/lib/foo.cjs not just foo.cjs) (+5)
  const withDirStructure = detectedFiles.filter(f => f.includes('/'));
  const dirRatio = withDirStructure.length / detectedFiles.length;
  score += Math.round(dirRatio * 5);
  if (dirRatio < 0.5) {
    feedback.push('File paths should include directory structure (e.g., bin/lib/foo.cjs).');
  }

  return { score: Math.min(15, score), feedback, detectedFiles };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract individual <task> blocks from plan content.
 * @param {string} content
 * @returns {string[]}
 */
function extractTaskBlocks(content) {
  const matches = [];
  const regex = /<task[\s>][\s\S]*?<\/task>/gi;
  let match;
  while ((match = regex.exec(content)) !== null) {
    matches.push(match[0]);
  }
  return matches;
}

/**
 * Extract file paths from plan content.
 * Looks in frontmatter files_modified, <files> tags, and inline path patterns.
 * @param {string} content
 * @returns {string[]}
 */
function extractFilePaths(content) {
  const files = new Set();

  // From YAML frontmatter files_modified
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  if (fmMatch) {
    const filesBlock = fmMatch[1].match(/files_modified:\s*\n((?:\s+-[^\n]*\n?)*)/);
    if (filesBlock) {
      const lines = filesBlock[1].split('\n').filter(l => l.trim().startsWith('-'));
      for (const line of lines) {
        const f = line.replace(/^[\s-]+/, '').trim();
        if (f) files.add(f);
      }
    }
  }

  // From <files> tags in tasks
  const filesTagMatches = content.matchAll(/<files>([\s\S]*?)<\/files>/gi);
  for (const m of filesTagMatches) {
    const parsed = m[1].split(/[,\n]/).map(f => f.trim()).filter(Boolean);
    for (const f of parsed) files.add(f);
  }

  // From inline path patterns (e.g., bin/lib/foo.cjs, test/bar.test.cjs)
  const pathRegex = /(?:^|\s)((?:[\w.-]+\/)+[\w.-]+\.(?:cjs|mjs|js|ts|jsx|tsx|json|md|yml|yaml|css|html|php|py|rb|go|rs|sh))\b/gm;
  let pathMatch;
  while ((pathMatch = pathRegex.exec(content)) !== null) {
    files.add(pathMatch[1]);
  }

  return [...files];
}

// ---------------------------------------------------------------------------
// Plan Set Scoring
// ---------------------------------------------------------------------------

/**
 * Score all PLAN-*.md files in a directory.
 * Returns aggregate score with per-plan breakdown and cross-plan analysis.
 *
 * @param {string} phaseDir - Path to the phase directory
 * @returns {{ score: number, grade: string, plans: object[], crossPlanFeedback: string[] }}
 */
function scorePlanSet(phaseDir) {
  if (!phaseDir || !fs.existsSync(phaseDir)) {
    return { score: 0, grade: 'needs-work', plans: [], feedback: ['Phase directory not found.'], crossPlanFeedback: [] };
  }

  let entries;
  try {
    entries = fs.readdirSync(phaseDir);
  } catch {
    return { score: 0, grade: 'needs-work', plans: [], feedback: ['Cannot read phase directory.'], crossPlanFeedback: [] };
  }

  const planFiles = entries.filter(f => /^PLAN-\d+\.md$/i.test(f)).sort();
  if (planFiles.length === 0) {
    return { score: 0, grade: 'needs-work', plans: [], feedback: ['No PLAN-*.md files found.'], crossPlanFeedback: [] };
  }

  const plans = planFiles.map(f => {
    const content = fs.readFileSync(path.join(phaseDir, f), 'utf8');
    return { file: f, ...scorePlan(content) };
  });

  const avgScore = Math.round(plans.reduce((s, p) => s + p.score, 0) / plans.length);
  const crossPlanFeedback = checkCrossPlanIssues(plans);

  return {
    score: avgScore,
    grade: determineGrade(avgScore),
    plans,
    crossPlanFeedback
  };
}

/**
 * Detect cross-plan issues: file overlap, missing sequencing, etc.
 * @param {object[]} plans - Array of plan score results with .file and .dimensions
 * @returns {string[]}
 */
function checkCrossPlanIssues(plans) {
  const feedback = [];

  // Check for file overlap between plans (same file modified in multiple plans)
  const fileMap = new Map();
  for (const plan of plans) {
    const files = plan.dimensions?.specificity?.detectedFiles || [];
    for (const f of files) {
      if (!fileMap.has(f)) fileMap.set(f, []);
      fileMap.get(f).push(plan.file);
    }
  }

  for (const [file, planNames] of fileMap) {
    if (planNames.length > 1) {
      feedback.push(`File "${file}" modified in multiple plans: ${planNames.join(', ')} — potential merge conflict.`);
    }
  }

  return feedback;
}

module.exports = { scorePlan, scorePlanSet };
