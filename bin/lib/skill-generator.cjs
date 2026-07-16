'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { STACK_PATTERNS } = require('./stack-expert.cjs');
const { openLedger } = require('./ledger.cjs');
const { compileErrorPatterns } = require('./error-patterns.cjs');

/**
 * Stack command definitions per framework.
 * Each framework has an array of commands with name, description, and template content.
 * Body and steps are derived from STACK_PATTERNS data.
 */
const STACK_COMMANDS = {
  'Laravel': [
    {
      name: 'migrate',
      description: 'Run Laravel database migrations',
      body: 'Run database migrations and manage migration state.',
      steps: [
        'Check current migration status: `php artisan migrate:status`',
        'Run pending migrations: `php artisan migrate`',
        'If migration fails, check the error output and fix the migration file',
        'Verify the migration applied correctly by checking the database schema',
        'If rollback is needed: `php artisan migrate:rollback`'
      ]
    },
    {
      name: 'model',
      description: 'Generate Laravel model with migration and factory',
      body: 'Scaffold a new Eloquent model with its migration, factory, and optional controller.',
      steps: [
        'Generate model with migration and factory: `php artisan make:model {ModelName} -mf`',
        'Edit the migration file in database/migrations/ to define columns and indexes',
        'Define $fillable, $casts, and relationships in the model (app/Models/)',
        'Update the factory in database/factories/ with realistic test data',
        'Run migration: `php artisan migrate`',
        'Create Form Request if needed: `php artisan make:request {ModelName}Request`',
        'Create API Resource if needed: `php artisan make:resource {ModelName}Resource`'
      ]
    },
    {
      name: 'test',
      description: 'Run Laravel tests with PHPUnit/Pest',
      body: 'Run the project test suite. Uses PHPUnit or Pest depending on project configuration.',
      steps: [
        'Run all tests: `php artisan test`',
        'Run specific test file: `php artisan test --filter={TestName}`',
        'Run with coverage: `php artisan test --coverage`',
        'Feature tests are in tests/Feature/, Unit tests in tests/Unit/',
        'Use RefreshDatabase trait and factories for test data',
        'Review test output and fix any failures'
      ]
    },
    {
      name: 'tinker',
      description: 'Open Laravel Tinker REPL',
      body: 'Launch an interactive REPL session to test Eloquent queries, debug data, and run quick experiments.',
      steps: [
        'Start Tinker: `php artisan tinker`',
        'Use Tinker to test Eloquent queries, inspect models, and debug',
        'Example: `User::where("email", "test@example.com")->first()`',
        'Example: `User::factory()->count(5)->create()`',
        'Exit with `exit` or Ctrl+D'
      ]
    }
  ],
  'Next.js': [
    {
      name: 'dev',
      description: 'Start Next.js dev server',
      body: 'Start the Next.js development server with hot module replacement.',
      steps: [
        'Start dev server: `npx next dev`',
        'Server runs on http://localhost:3000 by default',
        'Use `npx next dev -p 3001` to change port',
        'Check terminal output for compilation errors',
        'Pages use App Router (app/) with Server Components by default'
      ]
    },
    {
      name: 'build',
      description: 'Build Next.js application',
      body: 'Create an optimized production build of the Next.js application.',
      steps: [
        'Run production build: `npx next build`',
        'Review build output for page sizes and warnings',
        'Check for any build errors or missing dependencies',
        'Test production build locally: `npx next start`',
        'Ensure loading.tsx and error.tsx exist for async routes'
      ]
    },
    {
      name: 'lint',
      description: 'Run Next.js linting',
      body: 'Run ESLint with Next.js-specific rules to check code quality.',
      steps: [
        'Run linting: `npx next lint`',
        'Fix auto-fixable issues: `npx next lint --fix`',
        'Review remaining warnings and errors',
        'Verify "use client" directives are present on client components',
        'Check that Server Components do not import client-only code'
      ]
    }
  ],
  'Django': [
    {
      name: 'migrate',
      description: 'Run Django database migrations',
      body: 'Create and apply Django database migrations for model changes.',
      steps: [
        'Create migrations from model changes: `python manage.py makemigrations`',
        'Review the generated migration file for correctness',
        'Apply migrations: `python manage.py migrate`',
        'Check migration status: `python manage.py showmigrations`',
        'To rollback: `python manage.py migrate {app_name} {migration_number}`'
      ]
    },
    {
      name: 'createsuperuser',
      description: 'Create Django superuser',
      body: 'Create an admin superuser account for the Django admin panel.',
      steps: [
        'Run: `python manage.py createsuperuser`',
        'Enter username, email, and password when prompted',
        'Access admin panel at /admin/ after starting the server',
        'Verify login works with the created credentials'
      ]
    },
    {
      name: 'test',
      description: 'Run Django tests',
      body: 'Run the Django test suite using pytest-django or the built-in test runner.',
      steps: [
        'Run all tests: `python manage.py test`',
        'Run specific app tests: `python manage.py test {app_name}`',
        'With pytest: `pytest`',
        'With coverage: `pytest --cov`',
        'Tests use TestCase or pytest fixtures with factory_boy'
      ]
    }
  ],
  'FastAPI': [
    {
      name: 'dev',
      description: 'Start FastAPI dev server with uvicorn',
      body: 'Start the FastAPI development server with auto-reload enabled.',
      steps: [
        'Start dev server: `uvicorn app.main:app --reload`',
        'Server runs on http://localhost:8000 by default',
        'API docs available at http://localhost:8000/docs (Swagger UI)',
        'Alternative docs at http://localhost:8000/redoc',
        'Use `--port 8001` to change port if needed'
      ]
    },
    {
      name: 'test',
      description: 'Run FastAPI tests with pytest',
      body: 'Run the test suite using pytest with httpx AsyncClient.',
      steps: [
        'Run all tests: `pytest`',
        'Run with verbose output: `pytest -v`',
        'Run with coverage: `pytest --cov=app`',
        'Run specific test: `pytest tests/test_users.py -v`',
        'Tests use httpx AsyncClient for async endpoint testing'
      ]
    }
  ],
  'Express': [
    {
      name: 'dev',
      description: 'Start Express dev server',
      body: 'Start the Express development server with file watching.',
      steps: [
        'Start dev server: `npm run dev` or `node server.js`',
        'If using nodemon: `npx nodemon server.js`',
        'Server typically runs on http://localhost:3000',
        'Check terminal for route registration and startup errors',
        'Verify error handling middleware is active (4 params: err, req, res, next)'
      ]
    },
    {
      name: 'test',
      description: 'Run Express tests',
      body: 'Run the Express test suite using Jest/Mocha with supertest for HTTP assertions.',
      steps: [
        'Run all tests: `npm test`',
        'Run with coverage: `npm test -- --coverage`',
        'Run specific test: `npx jest tests/users.test.js`',
        'Tests use supertest for HTTP request testing',
        'Verify error middleware returns correct status codes'
      ]
    }
  ],
  'React Native': [
    {
      name: 'start',
      description: 'Start React Native/Expo dev server',
      body: 'Start the React Native or Expo development server for mobile app development.',
      steps: [
        'Start Expo dev server: `npx expo start`',
        'Press `i` for iOS simulator, `a` for Android emulator',
        'Press `w` for web browser (if configured)',
        'Scan QR code with Expo Go app for physical device testing',
        'Use `--clear` flag to clear bundler cache if needed'
      ]
    },
    {
      name: 'build',
      description: 'Build React Native app',
      body: 'Build the React Native application for production or preview distribution.',
      steps: [
        'Prebuild native projects: `npx expo prebuild`',
        'Build for iOS: `eas build --platform ios`',
        'Build for Android: `eas build --platform android`',
        'Build preview: `eas build --profile preview`',
        'Check build status: `eas build:list`'
      ]
    },
    {
      name: 'test',
      description: 'Run React Native tests',
      body: 'Run React Native tests using Jest and React Native Testing Library.',
      steps: [
        'Run all tests: `npx jest`',
        'Run with watch: `npx jest --watch`',
        'Run with coverage: `npx jest --coverage`',
        'Run specific test: `npx jest __tests__/Button.test.tsx`',
        'Tests use @testing-library/react-native for component testing'
      ]
    }
  ],
  'Vue.js': [
    {
      name: 'dev',
      description: 'Start Vue.js dev server',
      body: 'Start the Vue.js Vite development server with hot module replacement.',
      steps: [
        'Start dev server: `npm run dev`',
        'Server runs on http://localhost:5173 by default (Vite)',
        'Check terminal for compilation warnings',
        'Use Composition API for new components',
        'Stores managed with Pinia in src/stores/'
      ]
    },
    {
      name: 'build',
      description: 'Build Vue.js application',
      body: 'Create an optimized production build of the Vue.js application.',
      steps: [
        'Run production build: `npm run build`',
        'Output goes to dist/ directory',
        'Preview build locally: `npm run preview`',
        'Check build output for chunk sizes and warnings',
        'Verify router and store work in production mode'
      ]
    },
    {
      name: 'test',
      description: 'Run Vue.js tests',
      body: 'Run the Vue.js test suite using Vitest and Vue Test Utils.',
      steps: [
        'Run all tests: `npx vitest`',
        'Run in watch mode: `npx vitest --watch`',
        'Run with coverage: `npx vitest --coverage`',
        'Run specific test: `npx vitest src/components/Button.test.ts`',
        'Tests use @vue/test-utils for component mounting'
      ]
    }
  ],
  'NestJS': [
    {
      name: 'generate',
      description: 'Generate NestJS resource',
      body: 'Scaffold a new NestJS resource (module, controller, service, DTOs).',
      steps: [
        'Generate a full resource: `nest generate resource {name}`',
        'Choose REST API or GraphQL when prompted',
        'This creates: module, controller, service, DTOs, and test files',
        'Alternatively generate individually:',
        '  - `nest generate module {name}`',
        '  - `nest generate controller {name}`',
        '  - `nest generate service {name}`',
        'Register the module in app.module.ts if not auto-imported'
      ]
    },
    {
      name: 'dev',
      description: 'Start NestJS dev server',
      body: 'Start the NestJS development server with file watching.',
      steps: [
        'Start dev server: `nest start --watch`',
        'Server runs on http://localhost:3000 by default',
        'Swagger docs at /api if @nestjs/swagger is configured',
        'Check terminal for dependency injection errors',
        'Verify all modules are properly imported'
      ]
    },
    {
      name: 'test',
      description: 'Run NestJS tests',
      body: 'Run the NestJS test suite using Jest with @nestjs/testing utilities.',
      steps: [
        'Run unit tests: `npm test`',
        'Run e2e tests: `npm run test:e2e`',
        'Run with coverage: `npm run test:cov`',
        'Run specific test: `npx jest src/users/users.service.spec.ts`',
        'Tests use @nestjs/testing TestingModule for DI container setup'
      ]
    }
  ],
  'SvelteKit': [
    {
      name: 'dev',
      description: 'Start SvelteKit dev server',
      body: 'Start the SvelteKit development server with Vite.',
      steps: [
        'Start dev server: `npm run dev`',
        'Server runs on http://localhost:5173 by default',
        'Use `npm run dev -- --open` to open browser automatically',
        'Routes are file-based in src/routes/',
        'Use load functions in +page.server.ts for server-side data'
      ]
    },
    {
      name: 'build',
      description: 'Build SvelteKit application',
      body: 'Create an optimized production build of the SvelteKit application.',
      steps: [
        'Run production build: `npm run build`',
        'Preview build: `npm run preview`',
        'Check adapter configuration in svelte.config.js',
        'Verify all routes render correctly',
        'Check build output for prerendered vs server-rendered pages'
      ]
    },
    {
      name: 'test',
      description: 'Run SvelteKit tests',
      body: 'Run the SvelteKit test suite using Vitest and Playwright.',
      steps: [
        'Run unit tests: `npx vitest`',
        'Run e2e tests: `npx playwright test`',
        'Run with coverage: `npx vitest --coverage`',
        'Unit tests use @testing-library/svelte',
        'E2E tests use Playwright for browser testing'
      ]
    }
  ]
};

/**
 * Build command markdown content with YAML frontmatter.
 * @param {string} name - Command name (without stack: prefix)
 * @param {string} description - Command description
 * @param {string} framework - Framework name
 * @param {string} body - Context body text
 * @param {string[]} steps - Process steps array
 * @returns {string} Full markdown with YAML frontmatter
 */
function buildCommandMarkdown(name, description, framework, body, steps) {
  const fwInfo = STACK_PATTERNS.frameworks[framework];
  const contextParts = [`Framework: ${framework}`];
  if (body) contextParts.push(body);

  // Add relevant framework info from STACK_PATTERNS
  if (fwInfo) {
    if (fwInfo.structure) contextParts.push(`File structure: ${fwInfo.structure}`);
    if (fwInfo.keyCommands) contextParts.push(`Key commands: ${fwInfo.keyCommands}`);
    if (fwInfo.patterns) contextParts.push(`Patterns: ${fwInfo.patterns}`);
    if (fwInfo.antiPatterns) contextParts.push(`Anti-patterns to AVOID: ${fwInfo.antiPatterns}`);
  }

  const stepLines = steps.map((s, i) => `${i + 1}. ${s}`).join('\n');

  return `---
name: stack:${name}
description: ${description}
allowed-tools:
  - Bash
  - Read
  - Write
  - Edit
---
<objective>
${description}
</objective>

<context>
${contextParts.join('\n')}
</context>

<process>
${stepLines}
</process>
`;
}

/**
 * Generate framework-specific stack commands in .claude/commands/stack/.
 * Each command creates a .md file with YAML frontmatter, objective, context, and process.
 *
 * @param {string} cwd - Project working directory
 * @param {object} detection - Detection result from detectProject()
 * @returns {{ generated: string[], framework: string|null }}
 */
function generateStackCommands(cwd, detection) {
  const result = { generated: [], framework: null };

  if (!detection || !detection.stack) {
    return result;
  }

  const framework = detection.stack.framework || detection.stack.primary?.framework;
  if (!framework) {
    // No known framework detected — try generic commands from package.json
    const generic = generateGenericCommands(cwd);
    result.generated = generic.generated;
    return result;
  }

  const commands = STACK_COMMANDS[framework];
  if (!commands || commands.length === 0) {
    // Framework detected but no predefined commands — try generic
    const generic = generateGenericCommands(cwd);
    result.generated = generic.generated;
    return result;
  }

  result.framework = framework;

  // Ensure .claude/commands/stack/ directory exists
  const stackDir = path.join(cwd, '.claude', 'commands', 'stack');
  try {
    fs.mkdirSync(stackDir, { recursive: true });
  } catch (err) {
    process.stderr.write(`[devcortex] Warning: failed to create stack commands dir: ${err.message}\n`);
    return result;
  }

  // Generate each command
  for (const cmd of commands) {
    const filePath = path.join(stackDir, `${cmd.name}.md`);
    const content = buildCommandMarkdown(
      cmd.name,
      cmd.description,
      framework,
      cmd.body,
      cmd.steps
    );

    try {
      fs.writeFileSync(filePath, content, 'utf8');
      result.generated.push(`stack:${cmd.name}`);
    } catch (err) {
      process.stderr.write(`[devcortex] Warning: failed to write stack command ${cmd.name}: ${err.message}\n`);
    }
  }

  return result;
}

/**
 * Generate generic commands from package.json scripts.
 * When no framework-specific commands exist, creates /stack:* from npm scripts.
 * @param {string} cwd - Project root
 * @returns {{ generated: string[] }}
 */
function generateGenericCommands(cwd) {
  const result = { generated: [] };

  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return result;
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch {
    return result;
  }

  const scripts = pkg.scripts;
  if (!scripts || typeof scripts !== 'object') {
    return result;
  }

  // Map common npm script names to descriptions
  const scriptDescriptions = {
    'dev': 'Start development server',
    'start': 'Start application',
    'build': 'Build application for production',
    'test': 'Run test suite',
    'lint': 'Run linter checks',
    'format': 'Format code',
    'preview': 'Preview production build',
    'serve': 'Serve application',
    'typecheck': 'Run type checking',
    'check': 'Run checks'
  };

  const stackDir = path.join(cwd, '.claude', 'commands', 'stack');
  try {
    fs.mkdirSync(stackDir, { recursive: true });
  } catch (err) {
    process.stderr.write(`[devcortex] Warning: failed to create stack commands dir: ${err.message}\n`);
    return result;
  }

  for (const [scriptName, scriptCmd] of Object.entries(scripts)) {
    // Only generate for well-known script names to avoid clutter
    if (!scriptDescriptions[scriptName]) continue;

    const description = scriptDescriptions[scriptName];
    const filePath = path.join(stackDir, `${scriptName}.md`);

    const content = `---
name: stack:${scriptName}
description: ${description}
allowed-tools:
  - Bash
  - Read
---
<objective>
${description}
</objective>

<context>
Script: npm run ${scriptName}
Command: ${scriptCmd}
</context>

<process>
1. Run the script: \`npm run ${scriptName}\`
2. Review the output for errors or warnings
3. Take corrective action if the command fails
</process>
`;

    try {
      fs.writeFileSync(filePath, content, 'utf8');
      result.generated.push(`stack:${scriptName}`);
    } catch (err) {
      process.stderr.write(`[devcortex] Warning: failed to write generic command ${scriptName}: ${err.message}\n`);
    }
  }

  return result;
}

// ===========================================================================
// Experience mining — learn skills from what actually happened, not templates.
//
// generateStackCommands() (above) scaffolds commands from a STATIC per-framework
// table. This layer instead reads the activity LEDGER (what subagents actually
// did) plus the error-pattern history, and surfaces recurring, mostly-successful
// workflows as candidate skills. Defaults to suggestion-only output; auto-write
// is opt-in (skills.auto_mine).
// ===========================================================================

const SUCCESS_RE = /\b(ok|pass|passed|complete|completed|verified|success|done|merged)\b/i;
const FAILURE_RE = /\b(fail|failed|error|blocked|abort|aborted)\b/i;

/**
 * Classify a free-form ledger status string.
 * @param {string} status
 * @returns {'ok'|'fail'|'unknown'}
 */
function classifyStatus(status) {
  const s = String(status || '').toLowerCase();
  if (FAILURE_RE.test(s)) return 'fail';
  if (SUCCESS_RE.test(s)) return 'ok';
  return 'unknown';
}

/**
 * Slugify a step/action label into a safe command filename.
 * @param {string} s
 * @returns {string}
 */
function slugifySkill(s) {
  return String(s || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'workflow';
}

/**
 * Mine recurring, mostly-successful workflows from the activity ledger.
 * Groups activity rows by their `step` (falling back to `action`), then keeps
 * groups that recur often enough and succeed often enough to be worth codifying.
 *
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {object} [opts] - { projectPath, framework, minOccurrences, minSuccessRate, scan }
 * @returns {{ candidates: object[], framework: string|null, errorNote: string, scanned: number }}
 */
function mineSkillsFromExperience(devcortexDir, opts = {}) {
  const minOccurrences = opts.minOccurrences || 3;
  const minSuccessRate = opts.minSuccessRate ?? 0.6;
  const projectPath = opts.projectPath || path.dirname(devcortexDir);
  const framework = opts.framework || null;

  let rows = [];
  try {
    const ledger = openLedger();
    rows = ledger.recent(projectPath, opts.scan || 1000) || [];
    ledger.close();
  } catch { rows = []; }

  const tally = new Map();
  for (const r of rows) {
    const key = String(r.step || r.action || '').trim();
    if (!key) continue;
    const t = tally.get(key) || { key, total: 0, ok: 0, fail: 0, actions: new Map(), files: new Map(), agents: new Set() };
    t.total++;
    const cls = classifyStatus(r.status);
    if (cls === 'ok') t.ok++; else if (cls === 'fail') t.fail++;
    if (r.action && r.action !== key) t.actions.set(r.action, (t.actions.get(r.action) || 0) + 1);
    for (const f of (Array.isArray(r.files) ? r.files : [])) t.files.set(f, (t.files.get(f) || 0) + 1);
    if (r.agent) t.agents.add(r.agent);
    tally.set(key, t);
  }

  const candidates = [];
  for (const t of tally.values()) {
    if (t.total < minOccurrences) continue;
    const rated = t.ok + t.fail;
    const successRate = rated > 0 ? t.ok / rated : 1;
    if (successRate < minSuccessRate) continue;
    const topActions = [...t.actions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([a]) => a);
    const topFiles = [...t.files.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([f]) => f);
    candidates.push({
      name: slugifySkill(t.key),
      title: t.key,
      occurrences: t.total,
      successRate: Math.round(successRate * 100),
      agents: [...t.agents],
      steps: topActions.length ? topActions : [t.key],
      files: topFiles
    });
  }
  candidates.sort((a, b) => b.occurrences - a.occurrences || b.successRate - a.successRate);

  let errorNote = '';
  try {
    const ep = compileErrorPatterns(devcortexDir);
    if (ep && Array.isArray(ep.topIssues) && ep.topIssues.length) {
      errorNote = ep.topIssues.slice(0, 5).join('; ');
    }
  } catch { /* error history is optional */ }

  return { candidates, framework, errorNote, scanned: rows.length };
}

/**
 * Render mined candidates as a human-reviewable markdown digest (suggestion mode).
 * @param {object} mineResult - output of mineSkillsFromExperience()
 * @returns {string}
 */
function renderSkillCandidatesDoc(mineResult) {
  const lines = ['# Mined Skill Candidates', ''];
  lines.push(`_Derived from ${mineResult.scanned} ledger activity rows. Suggestion-only — review before promoting to /stack commands (or enable skills.auto_mine)._`, '');
  if (mineResult.errorNote) lines.push(`**Recurring pitfalls to watch:** ${mineResult.errorNote}`, '');
  if (!mineResult.candidates.length) {
    lines.push('_No recurring successful workflows found yet. Mining needs repetition — keep working._');
    return lines.join('\n') + '\n';
  }
  for (const c of mineResult.candidates) {
    lines.push(`## ${c.title}`);
    lines.push(`- Occurrences: ${c.occurrences} (${c.successRate}% success)`);
    if (c.agents.length) lines.push(`- Agents: ${c.agents.join(', ')}`);
    if (c.files.length) lines.push(`- Files often touched: ${c.files.join(', ')}`);
    lines.push('- Steps:');
    c.steps.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`));
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Write mined candidates as real slash-commands under .claude/commands/learned/.
 * Only used when skills.auto_mine is enabled.
 * @param {string} cwd - Project root
 * @param {object} mineResult - output of mineSkillsFromExperience()
 * @returns {{ generated: string[] }}
 */
function writeMinedSkills(cwd, mineResult) {
  const result = { generated: [] };
  if (!mineResult.candidates.length) return result;
  const dir = path.join(cwd, '.claude', 'commands', 'learned');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return result; }
  for (const c of mineResult.candidates) {
    const bodyParts = [`Mined from ${c.occurrences} recorded runs (${c.successRate}% success).`];
    if (mineResult.errorNote) bodyParts.push(`Watch out for: ${mineResult.errorNote}`);
    const content = buildCommandMarkdown(
      `learned-${c.name}`,
      `Learned workflow: ${c.title}`,
      mineResult.framework || 'generic',
      bodyParts.join(' '),
      c.steps
    );
    const filePath = path.join(dir, `${c.name}.md`);
    try {
      fs.writeFileSync(filePath, content, 'utf8');
      result.generated.push(`stack:learned-${c.name}`);
    } catch { /* non-fatal */ }
  }
  return result;
}

module.exports = {
  generateStackCommands, generateGenericCommands, buildCommandMarkdown, STACK_COMMANDS,
  mineSkillsFromExperience, renderSkillCandidatesDoc, writeMinedSkills, classifyStatus, slugifySkill
};
