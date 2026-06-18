'use strict';

const { findFrameworkPattern, STACK_PATTERNS } = require('./stack-expert.cjs');

/**
 * Map from directory-style names to STACK_PATTERNS display-style names.
 * Inverse of the map in getDetectedFramework().
 */
const DIR_TO_DISPLAY = {
  'laravel': 'Laravel',
  'nextjs': 'Next.js',
  'react-native': 'React Native',
  'express': 'Express',
  'django': 'Django',
  'fastapi': 'FastAPI',
  'rails': 'Rails',
  'vuejs': 'Vue.js',
  'nestjs': 'NestJS',
  'flutter': 'Flutter',
  'spring-boot': 'Spring Boot',
  'sveltekit': 'SvelteKit',
  'astro': 'Astro'
};

/**
 * Resolve a framework name to a STACK_PATTERNS key.
 * Accepts both directory-style ('django') and display-style ('Django').
 * @param {string} framework
 * @returns {string|null} Display-style framework name, or null
 */
function resolveFrameworkName(framework) {
  if (!framework) return null;

  // If it matches a directory-style key, convert to display-style
  const lower = framework.toLowerCase();
  if (DIR_TO_DISPLAY[lower]) return DIR_TO_DISPLAY[lower];

  // Try as display-style directly via findFrameworkPattern
  const pattern = findFrameworkPattern(framework);
  if (pattern) {
    // Find the canonical key that matched
    for (const key of Object.keys(STACK_PATTERNS.frameworks)) {
      if (STACK_PATTERNS.frameworks[key] === pattern) return key;
    }
  }

  return null;
}

/**
 * Generate a framework-specific overlay for a given role.
 * Used when no static overlay file exists in bin/templates/overlays/{framework}/.
 * @param {string} framework - Framework name (e.g., 'Django', 'django', 'fastapi')
 * @param {string} role - Template/role name (e.g., 'planner', 'executor', 'verifier', 'reviewer')
 * @returns {string|null} Generated overlay markdown, or null if no data available
 */
function generateOverlay(framework, role) {
  const displayName = resolveFrameworkName(framework);
  if (!displayName) return null;

  const fw = STACK_PATTERNS.frameworks[displayName];
  if (!fw) return null;

  switch (role) {
    case 'planner':
      return generatePlannerOverlay(displayName, fw);
    case 'executor':
      return generateExecutorOverlay(displayName, fw);
    case 'verifier':
      return generateVerifierOverlay(displayName, fw);
    case 'reviewer':
      return generateReviewerOverlay(displayName, fw);
    default:
      return null;
  }
}

/**
 * Generate planner overlay: structure, key commands, planning hints,
 * migration commands, verification rules as must_haves.
 */
function generatePlannerOverlay(name, fw) {
  const lines = [];

  lines.push(`## ${name}-Specific Planning`);
  lines.push('');

  // Task ordering based on planning hints
  if (fw.planningHints && fw.planningHints.length > 0) {
    lines.push('### Task Ordering');
    for (let i = 0; i < fw.planningHints.length; i++) {
      lines.push(`${i + 1}. ${fw.planningHints[i]}`);
    }
    lines.push('');
  }

  // File structure
  if (fw.structure) {
    lines.push('### Project Structure');
    lines.push(`- **Standard layout:** ${fw.structure}`);
    lines.push('');
  }

  // Key commands
  if (fw.keyCommands) {
    lines.push('### Key Commands');
    lines.push(`- ${fw.keyCommands}`);
    lines.push('');
  }

  // Migration commands
  if (fw.migration) {
    lines.push('### Migration Commands');
    lines.push(`- ${fw.migration}`);
    lines.push('');
  }

  // must_haves template from verification rules
  if (fw.verificationRules && fw.verificationRules.length > 0) {
    lines.push(`### must_haves Template for ${name}`);
    lines.push('```yaml');
    lines.push('truths:');
    for (const rule of fw.verificationRules) {
      lines.push(`  - "${rule}"`);
    }
    lines.push('```');
  }

  return lines.join('\n');
}

/**
 * Generate executor overlay: structure, patterns, anti-patterns,
 * common bugs, test examples.
 */
function generateExecutorOverlay(name, fw) {
  const lines = [];

  lines.push(`## ${name}-Specific Execution Rules`);
  lines.push('');

  // Project structure
  if (fw.structure) {
    lines.push('### Project Structure');
    lines.push(`- **Standard layout:** ${fw.structure}`);
    lines.push('');
  }

  // Patterns to follow
  if (fw.patterns) {
    lines.push('### Patterns to Follow');
    lines.push(`- ${fw.patterns}`);
    lines.push('');
  }

  // Anti-patterns to avoid
  if (fw.antiPatterns) {
    lines.push('### Anti-Patterns to AVOID');
    lines.push(`- ${fw.antiPatterns}`);
    lines.push('');
  }

  // Common bugs
  if (fw.commonBugs && fw.commonBugs.length > 0) {
    lines.push(`### Common ${name} Bugs to Avoid`);
    const bugs = Array.isArray(fw.commonBugs) ? fw.commonBugs : [fw.commonBugs];
    for (let i = 0; i < bugs.length; i++) {
      lines.push(`${i + 1}. ${bugs[i]}`);
    }
    lines.push('');
  }

  // Testing guidance
  if (fw.testing) {
    lines.push('### Testing');
    lines.push(`- ${fw.testing}`);
    lines.push('');
  }

  // Test examples
  if (fw.testExamples) {
    if (fw.testExamples.unit) {
      lines.push('### Unit Test Example');
      lines.push('```');
      lines.push(fw.testExamples.unit);
      lines.push('```');
      lines.push('');
    }
    if (fw.testExamples.integration) {
      lines.push('### Integration Test Example');
      lines.push('```');
      lines.push(fw.testExamples.integration);
      lines.push('```');
    }
  }

  return lines.join('\n');
}

/**
 * Generate verifier overlay: verification rules as checklist,
 * common bugs to scan for.
 */
function generateVerifierOverlay(name, fw) {
  const lines = [];

  lines.push(`## ${name}-Specific Verification`);
  lines.push('');

  // Verification checklist
  if (fw.verificationRules && fw.verificationRules.length > 0) {
    lines.push('### Verification Checklist');
    for (const rule of fw.verificationRules) {
      lines.push(`- [ ] ${rule}`);
    }
    lines.push('');
  }

  // Structure check
  if (fw.structure) {
    lines.push('### Structure Checks');
    lines.push(`- [ ] Files follow standard layout: ${fw.structure}`);
    lines.push('');
  }

  // Common bugs to scan for
  if (fw.commonBugs && fw.commonBugs.length > 0) {
    lines.push(`### Common ${name} Bugs to Scan For`);
    const bugs = Array.isArray(fw.commonBugs) ? fw.commonBugs : [fw.commonBugs];
    for (const bug of bugs) {
      lines.push(`- [ ] NOT present: ${bug}`);
    }
    lines.push('');
  }

  // Anti-pattern checks
  if (fw.antiPatterns) {
    lines.push('### Anti-Pattern Checks');
    lines.push(`- [ ] None of these present: ${fw.antiPatterns}`);
  }

  return lines.join('\n');
}

/**
 * Generate reviewer overlay: anti-patterns, patterns,
 * verification rules.
 */
function generateReviewerOverlay(name, fw) {
  const lines = [];

  lines.push(`## ${name}-Specific Review`);
  lines.push('');

  // Anti-patterns to flag
  if (fw.antiPatterns) {
    lines.push('### Anti-Patterns to Flag');
    lines.push(`- ${fw.antiPatterns}`);
    lines.push('');
  }

  // Patterns that should be present
  if (fw.patterns) {
    lines.push('### Expected Patterns');
    lines.push(`- ${fw.patterns}`);
    lines.push('');
  }

  // Review checklist from verification rules
  if (fw.verificationRules && fw.verificationRules.length > 0) {
    lines.push(`### ${name} Review Checklist`);
    for (const rule of fw.verificationRules) {
      lines.push(`- [ ] ${rule}`);
    }
    lines.push('');
  }

  // Structure review
  lines.push('### Structure Review');
  if (fw.structure) {
    lines.push(`- [ ] Files follow standard layout: ${fw.structure}`);
  }
  lines.push(`- [ ] Code follows ${name} conventions and naming`);
  lines.push('- [ ] No over-engineering: unnecessary abstractions, premature optimization');

  return lines.join('\n');
}

module.exports = { generateOverlay };
