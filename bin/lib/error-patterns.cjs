'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readLog } = require('./logger.cjs');
const { padPhaseNumber, findPhaseDir } = require('./phase-utils.cjs');

/**
 * Error categories for pattern classification.
 */
const ERROR_CATEGORIES = {
  test_failure: /test.*(fail|error)|assert|expect.*not/i,
  import_error: /cannot find module|import.*not found|require.*failed|module not found/i,
  type_error: /typeerror|type.*mismatch|property.*undefined|null reference/i,
  syntax_error: /syntaxerror|unexpected token|parse error/i,
  build_error: /build.*fail|compilation.*error|webpack|vite.*error|tsc.*error/i,
  permission_error: /eacces|permission denied|eperm/i,
  network_error: /econnrefused|timeout|network|fetch.*fail/i,
  framework_error: /artisan|next.*error|django.*error|rails.*error/i,
};

/**
 * Compile error patterns from execution logs across all phases.
 * Analyzes JSONL events with type 'error' or 'spot-check' (failed).
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} [upToPhase] - Analyze up to this phase number (inclusive). Default: all.
 * @returns {{ patterns: object[], summary: string, topIssues: string[] }}
 */
function compileErrorPatterns(devcortexDir, upToPhase) {
  const logsDir = path.join(devcortexDir, 'logs');
  if (!fs.existsSync(logsDir)) return { patterns: [], summary: '', topIssues: [] };

  if (upToPhase !== undefined && upToPhase < 1) return { patterns: [], summary: '', topIssues: [] };

  const errorEvents = [];
  const maxPhase = upToPhase ?? 99;

  // Scan phase logs
  for (let i = 1; i <= maxPhase; i++) {
    const events = readLog(devcortexDir, i);
    for (const event of events) {
      if (event.type === 'error' || (event.type === 'spot-check' && !event.passed)) {
        errorEvents.push({ phase: i, ...event });
      }
    }
  }

  if (errorEvents.length === 0) return { patterns: [], summary: '', topIssues: [] };

  // Categorize errors
  const categorized = {};
  for (const event of errorEvents) {
    const msg = event.message || event.error || JSON.stringify(event);
    let category = 'unknown';
    for (const [cat, regex] of Object.entries(ERROR_CATEGORIES)) {
      if (regex.test(msg)) {
        category = cat;
        break;
      }
    }
    if (!categorized[category]) categorized[category] = [];
    categorized[category].push({
      phase: event.phase,
      message: (event.message || event.error || '').slice(0, 200),
      timestamp: event.timestamp,
      task: event.task || event.plan || null
    });
  }

  // Build patterns array
  const patterns = Object.entries(categorized)
    .map(([category, errors]) => ({
      category,
      count: errors.length,
      examples: errors.slice(-3), // last 3 occurrences
      phases: [...new Set(errors.map(e => e.phase))]
    }))
    .sort((a, b) => b.count - a.count);

  // Top issues summary
  const topIssues = patterns.slice(0, 5).map(p =>
    `${p.category} (${p.count}x across phases ${p.phases.join(',')}): ${p.examples[0]?.message || 'unknown'}`
  );

  // Build summary markdown
  const summary = buildErrorSummary(patterns, errorEvents.length);

  return { patterns, summary, topIssues };
}

/**
 * Build a markdown summary of error patterns for injection into agent prompts.
 * @param {object[]} patterns - Categorized error patterns
 * @param {number} totalErrors - Total error count
 * @returns {string} Markdown summary
 */
function buildErrorSummary(patterns, totalErrors) {
  if (patterns.length === 0) return '';

  const lines = [];
  lines.push('## Error History (from prior phases)');
  lines.push(`${totalErrors} error(s) detected across ${patterns.length} categories. Learn from these to avoid repeating:`);
  lines.push('');

  for (const p of patterns.slice(0, 5)) {
    lines.push(`### ${p.category.replace(/_/g, ' ')} (${p.count}x)`);
    lines.push(`- Phases affected: ${p.phases.join(', ')}`);
    if (p.examples[0]?.message) {
      lines.push(`- Example: ${p.examples[0].message}`);
    }
    const mitigation = ERROR_MITIGATIONS[p.category];
    if (mitigation) {
      lines.push(`- **Prevention:** ${mitigation}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Mitigation strategies for each error category.
 */
const ERROR_MITIGATIONS = {
  test_failure: 'Run tests after each code change. Use TDD. Check assertion messages carefully.',
  import_error: 'Verify import paths against actual file locations. Check package.json for dependencies.',
  type_error: 'Add null checks before property access. Verify function return types.',
  syntax_error: 'Run linter before committing. Check for unclosed brackets/quotes.',
  build_error: 'Run build command locally before committing. Check for TypeScript type errors.',
  permission_error: 'Check file permissions. Ensure directories exist before writing.',
  network_error: 'Add retry logic for API calls. Check service availability.',
  framework_error: 'Check framework version compatibility. Consult Context7 for latest patterns.',
};

/**
 * Detect the type of a phase based on its position, name, and goal.
 * @param {number} phaseNumber - Phase number
 * @param {number} totalPhases - Total phases in roadmap
 * @param {string} [phaseName] - Phase name (optional)
 * @param {string} [phaseGoal] - Phase goal (optional)
 * @returns {{ type: string, traits: object }}
 */
function detectPhaseType(phaseNumber, totalPhases, phaseName, phaseGoal) {
  const text = ((phaseName || '') + ' ' + (phaseGoal || '')).toLowerCase();
  const position = totalPhases > 0 ? phaseNumber / totalPhases : 0.5;

  // Keyword-based detection
  const scaffoldingKeywords = ['setup', 'scaffold', 'foundation', 'bootstrap', 'init', 'boilerplate', 'structure', 'skeleton'];
  const productionKeywords = ['deploy', 'production', 'release', 'ship', 'harden', 'security', 'performance', 'monitor', 'optimize'];
  const testingKeywords = ['test', 'coverage', 'qa', 'quality', 'validation', 'e2e'];
  const refactorKeywords = ['refactor', 'cleanup', 'technical debt', 'consolidat', 'simplif', 'reorganiz'];

  const isScaffolding = scaffoldingKeywords.some(kw => text.includes(kw)) || (position <= 0.2 && phaseNumber <= 2);
  const isProduction = productionKeywords.some(kw => text.includes(kw)) || (position >= 0.85);
  const isTesting = testingKeywords.some(kw => text.includes(kw));
  const isRefactor = refactorKeywords.some(kw => text.includes(kw));

  if (isScaffolding) {
    return {
      type: 'scaffolding',
      traits: {
        deviationTolerance: 'high',
        mustHaveDepth: 'shallow',
        focusAreas: ['directory structure', 'dependency setup', 'basic patterns', 'initial tests'],
        skipAreas: ['performance optimization', 'monitoring', 'advanced error handling']
      }
    };
  }

  if (isProduction) {
    return {
      type: 'production',
      traits: {
        deviationTolerance: 'low',
        mustHaveDepth: 'deep',
        focusAreas: ['security', 'error handling', 'performance', 'monitoring', 'documentation'],
        skipAreas: []
      }
    };
  }

  if (isTesting) {
    return {
      type: 'testing',
      traits: {
        deviationTolerance: 'medium',
        mustHaveDepth: 'deep',
        focusAreas: ['test coverage', 'edge cases', 'error scenarios', 'integration tests'],
        skipAreas: ['new features', 'refactoring']
      }
    };
  }

  if (isRefactor) {
    return {
      type: 'refactor',
      traits: {
        deviationTolerance: 'medium',
        mustHaveDepth: 'standard',
        focusAreas: ['code quality', 'DRY', 'separation of concerns', 'test preservation'],
        skipAreas: ['new features', 'UI changes']
      }
    };
  }

  return {
    type: 'standard',
    traits: {
      deviationTolerance: 'medium',
      mustHaveDepth: 'standard',
      focusAreas: ['feature implementation', 'testing', 'code quality'],
      skipAreas: []
    }
  };
}

/**
 * Build phase-type context section for agent prompts.
 * @param {number} phaseNumber
 * @param {number} totalPhases
 * @param {string} [phaseName]
 * @param {string} [phaseGoal]
 * @returns {string} Markdown section
 */
function buildPhaseTypeContext(phaseNumber, totalPhases, phaseName, phaseGoal) {
  const { type, traits } = detectPhaseType(phaseNumber, totalPhases, phaseName, phaseGoal);

  const lines = [];
  lines.push(`## Phase Type: ${type.toUpperCase()}`);
  lines.push(`Phase ${phaseNumber} of ${totalPhases} — deviation tolerance: **${traits.deviationTolerance}**, must_have depth: **${traits.mustHaveDepth}**`);
  lines.push('');

  if (traits.focusAreas.length > 0) {
    lines.push('**Focus areas for this phase type:**');
    for (const area of traits.focusAreas) {
      lines.push(`- ${area}`);
    }
    lines.push('');
  }

  if (traits.skipAreas.length > 0) {
    lines.push('**Out of scope for this phase type:**');
    for (const area of traits.skipAreas) {
      lines.push(`- ${area} (defer to later phases)`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

module.exports = {
  compileErrorPatterns,
  buildErrorSummary,
  detectPhaseType,
  buildPhaseTypeContext,
  ERROR_CATEGORIES,
  ERROR_MITIGATIONS
};
