'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Anti-pattern detection patterns for JS/CJS source files.
 * Each pattern has a name, regex, and severity level.
 */
const JS_PATTERNS = [
  {
    name: 'Empty Function Body',
    regex: /function\s+\w+\s*\([^)]*\)\s*\{\s*\}/,
    severity: 'block'
  },
  {
    name: 'TODO/FIXME Comment',
    regex: /\/\/\s*(TODO|FIXME|HACK)\b/,
    severity: 'block'
  },
  {
    name: 'Log-Only Error Handler',
    regex: /catch\s*\([^)]*\)\s*\{\s*console\.(log|error|warn)\([^)]*\);\s*\}/,
    severity: 'warning'
  },
  {
    name: 'Not Implemented',
    regex: /throw\s+new\s+Error\s*\(\s*['"]not\s+implemented['"]\s*\)/i,
    severity: 'block'
  },
  {
    name: 'Empty Return',
    regex: /return\s+(null|undefined|\[\s*\]|\{\s*\})\s*;/,
    severity: 'warning'
  },
  {
    name: 'Placeholder Content',
    regex: /['"`](placeholder|coming soon|lorem ipsum|sample data|test data|dummy)['"`]/i,
    severity: 'warning'
  }
];

/**
 * Anti-pattern detection patterns for test files.
 */
const TEST_PATTERNS = [
  {
    name: 'Skipped Test',
    regex: /(?:it\.skip|xit|xdescribe|describe\.skip)\s*\(/,
    severity: 'block'
  },
  {
    name: 'Empty Test Body',
    regex: /it\s*\(\s*['"][^'"]*['"]\s*,\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/,
    severity: 'block'
  }
];

/**
 * Anti-pattern detection patterns for Markdown files.
 */
const MD_PATTERNS = [
  {
    name: 'TBD/TODO Placeholder',
    regex: /^(TBD|TODO)\s*$/m,
    severity: 'block'
  },
  {
    name: 'Empty Section',
    regex: /^##\s+.+\n\s*\n(?=##\s|$)/m,
    severity: 'warning'
  }
];

/**
 * Get the appropriate pattern set for a file path.
 * @param {string} filePath - File path to determine patterns for
 * @returns {Array} Pattern array for the file type
 */
function getPatterns(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath).toLowerCase();

  // Test files get test patterns (check before JS patterns)
  if (base.includes('.test.') || base.includes('.spec.')) {
    return TEST_PATTERNS;
  }

  // JS/CJS files
  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
    return JS_PATTERNS;
  }

  // Markdown files
  if (ext === '.md') {
    return MD_PATTERNS;
  }

  return [];
}

/**
 * Scan content string for anti-patterns.
 * @param {string} content - Content to scan
 * @param {string} [filePath] - Optional file path for pattern selection and findings context
 * @returns {{ findings: Array<{ name: string, severity: string, file?: string, line?: number, match: string }> }}
 */
function scanContent(content, filePath) {
  const findings = [];
  const patterns = filePath ? getPatterns(filePath) : JS_PATTERNS;

  for (const pattern of patterns) {
    const match = content.match(pattern.regex);
    if (match) {
      const finding = {
        name: pattern.name,
        severity: pattern.severity,
        match: match[0]
      };
      if (filePath) {
        finding.file = filePath;
      }
      // Calculate line number
      if (content.includes('\n')) {
        const beforeMatch = content.slice(0, match.index);
        finding.line = (beforeMatch.match(/\n/g) || []).length + 1;
      }
      findings.push(finding);
    }
  }

  return { findings };
}

/**
 * Scan files for anti-patterns.
 * @param {string} rootDir - Root directory
 * @param {object} [options] - Scan options
 * @param {string[]} [options.files] - Array of relative file paths to scan (phase-scoped)
 * @returns {{ findings: object[], blockers: object[], warnings: object[] }}
 */
function scanFiles(rootDir, options = {}) {
  const filesToScan = options.files || [];

  const allFindings = [];
  const blockers = [];
  const warnings = [];

  for (const relPath of filesToScan) {
    const fullPath = path.join(rootDir, relPath);

    let content;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      // Skip files that don't exist or can't be read
      continue;
    }

    const result = scanContent(content, relPath);

    for (const finding of result.findings) {
      allFindings.push(finding);

      if (finding.severity === 'block') {
        blockers.push(finding);
      } else {
        warnings.push(finding);
      }
    }
  }

  return { findings: allFindings, blockers, warnings };
}

module.exports = {
  JS_PATTERNS,
  TEST_PATTERNS,
  MD_PATTERNS,
  scanContent,
  scanFiles,
  getPatterns
};
