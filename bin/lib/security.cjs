'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Secret detection patterns for security scanning.
 * Each pattern has a name, regex, and severity level.
 */
const PATTERNS = [
  {
    name: 'Stripe Key',
    regex: /sk_(?:live|test)_[a-zA-Z0-9]{10,}/g,
    severity: 'block'
  },
  {
    name: 'OpenAI Key',
    regex: /sk-(?:proj-)?[a-zA-Z0-9_-]{20,}/g,
    severity: 'block'
  },
  {
    name: 'AWS Access Key',
    regex: /AKIA[0-9A-Z]{16}/g,
    severity: 'block'
  },
  {
    name: 'GitHub Token',
    regex: /gh[ps]_[A-Za-z0-9_]{36,}/g,
    severity: 'block'
  },
  {
    name: 'Password Assignment',
    regex: /(?:password|passwd|pwd)\s*[:=]\s*['"][^'"]+['"]/gi,
    severity: 'block'
  },
  {
    name: 'PEM Key',
    regex: /-----BEGIN (?:RSA |EC |DSA )?PRIVATE KEY-----/g,
    severity: 'block'
  },
  {
    name: 'MongoDB URI',
    regex: /mongodb(?:\+srv)?:\/\/[^\s]+/g,
    severity: 'block'
  },
  {
    name: 'Postgres URI',
    regex: /postgres(?:ql)?:\/\/[^\s]+/g,
    severity: 'block'
  },
  {
    name: 'Bearer Token',
    regex: /Bearer\s+[a-zA-Z0-9\-._~+/]+=*/g,
    severity: 'block'
  }
];

/**
 * Scan content string for secret patterns.
 * @param {string} content - Content to scan
 * @param {string} [filePath] - Optional file path for findings context
 * @returns {{ findings: Array<{ name: string, pattern: string, match: string, file?: string, line?: number }> }}
 */
function scanContent(content, filePath) {
  const findings = [];

  for (const pattern of PATTERNS) {
    // Reset lastIndex for global regexes to ensure matching starts from the beginning
    pattern.regex.lastIndex = 0;
    for (const match of content.matchAll(pattern.regex)) {
      const finding = {
        name: pattern.name,
        pattern: pattern.regex.source,
        match: match[0].slice(0, 4) + '***REDACTED***'
      };
      if (filePath) {
        finding.file = filePath;
      }
      // Calculate line number if content has newlines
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
 * Parse .gitignore file from a root directory.
 * Returns array of non-empty, non-comment patterns.
 * @param {string} rootDir - Directory containing .gitignore
 * @returns {string[]} Array of patterns
 */
function parseGitignore(rootDir) {
  const gitignorePath = path.join(rootDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    return [];
  }

  const content = fs.readFileSync(gitignorePath, 'utf8');
  return content
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'));
}

/**
 * Check if a file path matches any .gitignore-style pattern.
 * Supports: exact prefix match, glob * matching, directory patterns.
 * @param {string} filePath - Relative file path to check
 * @param {string[]} patterns - Array of gitignore patterns
 * @returns {boolean}
 */
function isIgnored(filePath, patterns) {
  for (const pattern of patterns) {
    let clean = pattern.replace(/\/$/, '');

    // Detect rooted patterns (leading /) — should only match at repo root
    let rooted = false;
    if (clean.startsWith('/')) {
      rooted = true;
      clean = clean.slice(1);
    }

    // Glob pattern with * or ?
    if (clean.includes('*') || clean.includes('?')) {
      const regexStr = clean
        .replace(/[+^${}()|[\]\\]/g, '\\$&')  // escape regex metacharacters (NOT ? — it's a gitignore wildcard)
        .replace(/\./g, '\\.')  // escape literal dots BEFORE wildcard expansion
        .replace(/\?/g, '[^/]')  // gitignore ? = any single char except /
        .replace(/\*\*/g, '{{DOUBLESTAR}}')
        .replace(/\*/g, '[^/]*')
        .replace(/\{\{DOUBLESTAR\}\}/g, '.*');
      const prefix = rooted ? '^' : '(^|/)';
      const regex = new RegExp(`${prefix}${regexStr}$`);
      if (regex.test(filePath)) return true;
    } else {
      if (rooted) {
        // Rooted exact pattern — only match at repo root
        if (filePath === clean || filePath.startsWith(clean + '/') || filePath.startsWith(clean + path.sep)) {
          return true;
        }
      } else {
        // Exact or prefix match
        if (filePath === clean || filePath.startsWith(clean + '/') || filePath.startsWith(clean + path.sep)) {
          return true;
        }
        // Also check basename match
        const basename = path.basename(filePath);
        if (basename === clean) return true;
      }
    }
  }
  return false;
}

/**
 * Recursively walk a directory, returning relative file paths.
 * Skips .git, node_modules, and binary files by default.
 * @param {string} dir - Directory to walk
 * @param {string} rootDir - Root directory for relative paths
 * @param {string[]} ignorePatterns - Gitignore patterns to skip
 * @returns {string[]} Array of relative file paths
 */
function walkDir(dir, rootDir, ignorePatterns) {
  const results = [];
  const SKIP_DIRS = new Set(['.git', 'node_modules', '.devcortex']);
  const BINARY_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.eot', '.zip', '.tar', '.gz']);

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    // Skip symlinks to prevent escaping project root
    if (entry.isSymbolicLink()) continue;

    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath);

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (isIgnored(relPath, ignorePatterns)) continue;
      results.push(...walkDir(fullPath, rootDir, ignorePatterns));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTS.has(ext)) continue;
      if (isIgnored(relPath, ignorePatterns)) continue;
      results.push(relPath);
    }
  }

  return results;
}

/**
 * Scan all files in a directory tree for secrets.
 * Respects .gitignore patterns. Relaxes severity for test directories.
 * @param {string} rootDir - Root directory to scan
 * @param {object} [options] - Scan options
 * @param {string[]} [options.relaxDirs] - Directories where findings are warnings instead of blockers (e.g. ['test/', '__tests__/'])
 * @returns {{ findings: object[], blockers: object[], warnings: object[] }}
 */
function scanFiles(rootDir, options = {}) {
  const relaxDirs = options.relaxDirs || ['test/', '__tests__/'];
  const ignorePatterns = parseGitignore(rootDir);
  const files = walkDir(rootDir, rootDir, ignorePatterns);

  const allFindings = [];
  const blockers = [];
  const warnings = [];

  for (const relPath of files) {
    const fullPath = path.join(rootDir, relPath);
    let content;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    const result = scanContent(content, relPath);
    if (result.findings.length === 0) continue;

    // Check if file is in a relaxed directory
    const isRelaxed = relaxDirs.some(dir => {
      const clean = dir.replace(/\/$/, '');
      return relPath.startsWith(clean + '/') || relPath.startsWith(clean + path.sep) || relPath === clean;
    });

    for (const finding of result.findings) {
      finding.severity = isRelaxed ? 'warning' : 'block';
      allFindings.push(finding);

      if (isRelaxed) {
        warnings.push(finding);
      } else {
        blockers.push(finding);
      }
    }
  }

  return { findings: allFindings, blockers, warnings };
}

/**
 * Check if a file path resolves within the allowed root directory.
 * Prevents path traversal attacks via ../../ etc.
 * @param {string} filePath - Relative or absolute path to check
 * @param {string} rootDir - Allowed root directory
 * @returns {boolean} true if path is within root
 */
function isPathWithinRoot(filePath, rootDir) {
  const resolved = path.resolve(rootDir, filePath);
  const normalizedRoot = path.resolve(rootDir);
  return resolved.startsWith(normalizedRoot + path.sep) || resolved === normalizedRoot;
}

module.exports = {
  PATTERNS,
  scanContent,
  parseGitignore,
  scanFiles,
  isIgnored,
  isPathWithinRoot
};
