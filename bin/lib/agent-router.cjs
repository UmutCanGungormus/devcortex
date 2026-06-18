'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getCatalogEntry } = require('./stack-catalog.cjs');
const { readDetection } = require('./story-helpers.cjs');

/**
 * Domain keywords mapped to specialist focus areas.
 * Used to match phase goals to specialist agents.
 */
const DOMAIN_KEYWORDS = {
  'database': ['model', 'migration', 'schema', 'table', 'column', 'index', 'query', 'orm', 'eloquent', 'relation', 'foreign key', 'seed', 'factory'],
  'api': ['route', 'endpoint', 'controller', 'handler', 'rest', 'graphql', 'middleware', 'request', 'response', 'serializ', 'resource'],
  'auth': ['auth', 'login', 'register', 'password', 'token', 'jwt', 'session', 'permission', 'role', 'guard', 'policy'],
  'ui': ['component', 'page', 'layout', 'screen', 'view', 'template', 'form', 'modal', 'navigation', 'router', 'css', 'style'],
  'testing': ['test', 'spec', 'coverage', 'mock', 'fixture', 'assert', 'expect'],
  'infra': ['deploy', 'docker', 'ci', 'pipeline', 'config', 'environment', 'queue', 'cache', 'redis', 'worker'],
};

/**
 * Detect the primary domain of a phase based on its goal and requirements.
 * @param {string} phaseGoal - Phase name or goal description
 * @param {string} [planContent] - Optional plan content for deeper analysis
 * @returns {{ domain: string|null, confidence: number, keywords: string[] }}
 */
function detectDomain(phaseGoal, planContent) {
  if (!phaseGoal) return { domain: null, confidence: 0, keywords: [] };

  const text = ((phaseGoal || '') + ' ' + (planContent || '')).toLowerCase();
  const scores = {};
  const matchedKeywords = {};

  for (const [domain, keywords] of Object.entries(DOMAIN_KEYWORDS)) {
    scores[domain] = 0;
    matchedKeywords[domain] = [];
    for (const kw of keywords) {
      if (text.includes(kw)) {
        scores[domain]++;
        matchedKeywords[domain].push(kw);
      }
    }
  }

  // Find highest scoring domain
  let bestDomain = null;
  let bestScore = 0;
  for (const [domain, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score;
      bestDomain = domain;
    }
  }

  // Require at least 2 keyword matches for confidence
  if (bestScore < 2) return { domain: null, confidence: 0, keywords: [] };

  const confidence = Math.min(bestScore / 4, 1); // 4+ keywords = 100% confidence
  return { domain: bestDomain, confidence, keywords: matchedKeywords[bestDomain] };
}

/**
 * Find a specialist agent matching the phase domain and framework.
 * Returns the specialist agent name if one exists, otherwise null.
 * @param {string} devcortexDir - Project .devcortex/ directory
 * @param {string} phaseGoal - Phase name or goal
 * @param {string} [planContent] - Optional plan content
 * @returns {{ specialist: string|null, domain: string|null, focus: string|null }}
 */
function findSpecialistAgent(devcortexDir, phaseGoal, planContent) {
  const detection = readDetection(devcortexDir);
  if (!detection) return { specialist: null, domain: null, focus: null };

  const framework = detection.stack?.framework || detection.stack?.primary?.framework;
  if (!framework) return { specialist: null, domain: null, focus: null };

  const catalog = getCatalogEntry(framework);
  if (!catalog || !catalog.agents || catalog.agents.length === 0) {
    return { specialist: null, domain: null, focus: null };
  }

  const { domain, confidence } = detectDomain(phaseGoal, planContent);
  if (!domain || confidence < 0.5) return { specialist: null, domain, focus: null };

  // Match domain to specialist agent focus
  for (const agent of catalog.agents) {
    const focusLower = agent.focus.toLowerCase();
    if (domain === 'database' && (focusLower.includes('orm') || focusLower.includes('model') || focusLower.includes('migration') || focusLower.includes('query'))) {
      return { specialist: `devcortex-stack-${agent.name}`, domain, focus: agent.focus };
    }
    if (domain === 'api' && (focusLower.includes('route') || focusLower.includes('controller') || focusLower.includes('handler') || focusLower.includes('endpoint') || focusLower.includes('viewset'))) {
      return { specialist: `devcortex-stack-${agent.name}`, domain, focus: agent.focus };
    }
    if (domain === 'ui' && (focusLower.includes('component') || focusLower.includes('router') || focusLower.includes('composition') || focusLower.includes('navigation'))) {
      return { specialist: `devcortex-stack-${agent.name}`, domain, focus: agent.focus };
    }
    if (domain === 'auth' && (focusLower.includes('auth') || focusLower.includes('guard') || focusLower.includes('middleware'))) {
      return { specialist: `devcortex-stack-${agent.name}`, domain, focus: agent.focus };
    }
    if (domain === 'infra' && (focusLower.includes('cli') || focusLower.includes('command') || focusLower.includes('artisan') || focusLower.includes('deploy'))) {
      return { specialist: `devcortex-stack-${agent.name}`, domain, focus: agent.focus };
    }
    if (domain === 'testing' && (focusLower.includes('test') || focusLower.includes('spec') || focusLower.includes('mock') || focusLower.includes('coverage'))) {
      return { specialist: `devcortex-stack-${agent.name}`, domain, focus: agent.focus };
    }
  }

  return { specialist: null, domain, focus: null };
}

/**
 * Build specialist context section for injection into executor/planner prompts.
 * Even when no specialist agent is found, domain detection adds context.
 * @param {string} devcortexDir - Project .devcortex/ directory
 * @param {string} phaseGoal - Phase name or goal
 * @param {string} [planContent] - Optional plan content
 * @returns {string} Specialist context markdown section (empty string if none)
 */
function buildSpecialistContext(devcortexDir, phaseGoal, planContent) {
  const { specialist, domain, focus } = findSpecialistAgent(devcortexDir, phaseGoal, planContent);

  if (!domain) return '';

  const lines = [];
  lines.push(`## Task Domain: ${domain.toUpperCase()}`);

  if (specialist) {
    lines.push(`A specialist agent **${specialist}** is available for this domain (focus: ${focus}).`);
    lines.push('Use the specialist agent for domain-specific work by spawning it as a subagent.');
    lines.push('');

    // Check if specialist agent file exists and read its guidance
    const agentsDir = path.join(path.dirname(devcortexDir), '.claude', 'agents');
    const specialistPath = path.join(agentsDir, `${specialist}.md`);
    if (fs.existsSync(specialistPath)) {
      try {
        const content = fs.readFileSync(specialistPath, 'utf8');
        // Extract expertise section
        const expertiseMatch = content.match(/## Expertise\n([\s\S]*?)(?=\n## |$)/);
        if (expertiseMatch) {
          lines.push(`### Specialist Expertise`);
          lines.push(expertiseMatch[1].trim());
          lines.push('');
        }
      } catch { /* skip unreadable */ }
    }
  } else {
    lines.push(`Detected domain: **${domain}** — no specialist agent available, using general executor.`);
  }

  // Domain-specific tactical guidance
  const DOMAIN_GUIDANCE = {
    'database': '- Plan migrations BEFORE model code\n- Test with factories and seeders\n- Verify foreign key constraints and indexes',
    'api': '- Define route/endpoint contracts first\n- Validate all request inputs\n- Test both success and error response codes',
    'auth': '- Never store plaintext passwords\n- Test all permission boundaries\n- Verify token expiry and refresh flows',
    'ui': '- Follow component composition patterns\n- Test user interactions, not implementation\n- Verify responsive behavior',
    'testing': '- Match existing test patterns exactly\n- Test both happy path and error cases\n- Verify cleanup in teardown',
    'infra': '- Use environment variables for config\n- Test locally before deployment\n- Document all new env vars in .env.example'
  };

  if (DOMAIN_GUIDANCE[domain]) {
    lines.push('### Domain-Specific Guidance');
    lines.push(DOMAIN_GUIDANCE[domain]);
    lines.push('');
  }

  return lines.join('\n');
}

module.exports = { detectDomain, findSpecialistAgent, buildSpecialistContext, DOMAIN_KEYWORDS };
