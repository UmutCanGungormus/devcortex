'use strict';

// skill-builder.cjs — generate MODEL-TRIGGERED Claude Code Skills from the
// detected stack. Unlike the stack /commands (user-invoked) and specialist
// agents (orchestrator-invoked), a Skill auto-loads whenever the model's work
// matches its `description` — so framework guardrails (anti-patterns, common
// bugs, verification rules) reach Claude exactly when it touches that stack,
// with no command to remember.

const fs = require('node:fs');
const path = require('node:path');
const { findFrameworkPattern } = require('./stack-expert.cjs');

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Generate a `.claude/skills/devcortex-<framework>/SKILL.md` from stack-expert
 * knowledge for the detected framework.
 * @param {string} cwd
 * @param {object} detection
 * @returns {{ generated: string[], framework: string|null, skipped?: boolean }}
 */
function generateStackSkills(cwd, detection) {
  const framework = detection?.stack?.framework || detection?.stack?.primary?.framework;
  if (!framework) return { generated: [], framework: null };
  const fw = findFrameworkPattern(framework);
  if (!fw) return { generated: [], framework };

  const name = `devcortex-${slug(framework)}`;
  const skillDir = path.join(cwd, '.claude', 'skills', name);
  try { fs.mkdirSync(skillDir, { recursive: true }); } catch { return { generated: [], framework }; }
  const skillPath = path.join(skillDir, 'SKILL.md');
  if (fs.existsSync(skillPath)) return { generated: [], framework, skipped: true }; // never clobber edits

  // The description is the trigger — keep it concrete about WHEN to apply.
  const description = `${framework} engineering guardrails — idiomatic patterns, the anti-patterns to avoid, common bugs, and pre-"done" verification rules. Use when writing, editing, reviewing, debugging, or planning ${framework} code.`;

  const lines = [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    `# ${framework} guardrails`,
    '',
    `Apply whenever you touch ${framework} code in this project.`,
    ''
  ];
  if (fw.patterns) lines.push('## Idiomatic patterns', '', fw.patterns, '');
  if (fw.antiPatterns) lines.push('## Anti-patterns — AVOID these', '', fw.antiPatterns, '');
  if (Array.isArray(fw.commonBugs) && fw.commonBugs.length) {
    lines.push('## Common bugs to check for', '');
    for (const b of fw.commonBugs) lines.push(`- ${b}`);
    lines.push('');
  }
  if (fw.testing) lines.push('## Testing', '', fw.testing, '');
  if (Array.isArray(fw.verificationRules) && fw.verificationRules.length) {
    lines.push('## Verification rules (must hold before calling work done)', '');
    for (const r of fw.verificationRules) lines.push(`- ${r}`);
    lines.push('');
  }

  try {
    fs.writeFileSync(skillPath, lines.join('\n'));
    return { generated: [name], framework, path: skillPath };
  } catch { return { generated: [], framework }; }
}

/**
 * Remove generated devcortex-* skills from .claude/skills/.
 * @param {string} cwd
 * @returns {number}
 */
function cleanStackSkills(cwd) {
  const skillsDir = path.join(cwd, '.claude', 'skills');
  if (!fs.existsSync(skillsDir)) return 0;
  let removed = 0;
  for (const d of fs.readdirSync(skillsDir)) {
    if (d.startsWith('devcortex-')) {
      try { fs.rmSync(path.join(skillsDir, d), { recursive: true, force: true }); removed++; } catch { /* best effort */ }
    }
  }
  return removed;
}

module.exports = { generateStackSkills, cleanStackSkills };
