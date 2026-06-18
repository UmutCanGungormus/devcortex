'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readDetection } = require('./story-helpers.cjs');

// Knowledge base: language → framework → expertise rules
// NOT hardcoded content — generates guidance from PATTERNS
const STACK_PATTERNS = {
  // Language-level patterns
  languages: {
    php: { testFramework: 'PHPUnit', packageManager: 'composer', naming: 'PSR-4 namespacing, snake_case for DB columns' },
    javascript: { testFramework: 'Jest/Vitest', packageManager: 'npm/yarn', naming: 'camelCase functions, PascalCase components' },
    typescript: { testFramework: 'Jest/Vitest', packageManager: 'npm/yarn', naming: 'camelCase, PascalCase types, interfaces prefixed with I optional' },
    python: { testFramework: 'pytest', packageManager: 'pip/poetry', naming: 'snake_case everywhere, PascalCase classes' },
    go: { testFramework: 'go test', packageManager: 'go mod', naming: 'camelCase private, PascalCase exported' },
    ruby: { testFramework: 'RSpec/Minitest', packageManager: 'bundler', naming: 'snake_case methods, PascalCase classes' },
    rust: { testFramework: 'cargo test', packageManager: 'cargo', naming: 'snake_case, PascalCase types' },
    java: { testFramework: 'JUnit', packageManager: 'maven/gradle', naming: 'camelCase methods, PascalCase classes' },
    swift: { testFramework: 'XCTest', packageManager: 'SPM', naming: 'camelCase, PascalCase types' },
    kotlin: { testFramework: 'JUnit/Kotest', packageManager: 'gradle', naming: 'camelCase, PascalCase classes' }
  },

  // Framework-level patterns (file structure, key concepts)
  frameworks: {
    'Laravel': {
      structure: 'app/Models, app/Http/Controllers, app/Http/Requests, app/Services, routes/api.php, database/migrations',
      keyCommands: 'php artisan make:model -mf, make:controller --api, make:migration, make:request, make:resource, migrate, test',
      patterns: 'Eloquent ORM, Form Requests for validation, API Resources for serialization, Resource controllers, Middleware, Service classes for business logic, Action classes for single-purpose operations',
      antiPatterns: 'N+1 queries (use eager loading with/load), fat controllers (extract to Services/Actions), raw SQL in controllers, logic in models (use Services), not using Form Requests for validation',
      testing: 'Feature tests in tests/Feature, Unit tests in tests/Unit, use RefreshDatabase trait, factories for test data',
      migration: 'php artisan make:migration create_X_table, php artisan migrate, php artisan migrate:rollback',
      commonBugs: ['N+1 query on relationships (use ->with())', 'Mass assignment vulnerability (use $fillable)', 'Missing foreign key constraints', 'Not using transactions for multi-table writes', 'Queue job serialization with deleted models'],
      verificationRules: ['Migrations exist for all new models', '.env.example has all required keys', 'Routes registered in routes/api.php or routes/web.php', 'Form Requests validate all user input', 'API Resources used for JSON responses', 'Factories exist for all models'],
      planningHints: ['Plan migration tasks BEFORE model/controller tasks', 'Each model needs: migration, model, factory, controller, request, resource, test', 'Group related migrations in same plan', 'Include seeder tasks for test data'],
      testExamples: {
        unit: "public function test_user_can_be_created(): void {\n    $user = User::factory()->create(['email' => 'test@example.com']);\n    $this->assertDatabaseHas('users', ['email' => 'test@example.com']);\n}",
        integration: "$response = $this->postJson('/api/users', ['name' => 'Test', 'email' => 'test@example.com']);\n$response->assertStatus(201)->assertJsonStructure(['data' => ['id', 'name', 'email']]);"
      }
    },
    'Next.js': {
      structure: 'app/ (App Router), app/api/ for Route Handlers, components/, lib/, public/',
      keyCommands: 'npx next dev, next build, next start, next lint',
      patterns: 'Server Components by default, use client directive for interactivity, Server Actions for mutations, Route Handlers for API, Metadata API for SEO, Suspense for loading states',
      antiPatterns: 'useEffect for data fetching (use Server Components), client-side state for server data, large client bundles, not using loading.tsx/error.tsx, fetching in client when server component suffices',
      testing: 'Jest + React Testing Library, or Vitest, test in __tests__/ or *.test.tsx',
      commonBugs: ['Hydration mismatch (server vs client render difference)', 'Importing server-only code in client components', 'Not handling loading/error states', 'Stale cache in fetch()', 'Middleware running on every request'],
      verificationRules: ['Page components exist in app/ directory', 'loading.tsx exists for async pages', 'error.tsx exists for error boundaries', 'API Route Handlers use correct HTTP method exports', 'Client components have "use client" directive', 'Metadata exported for SEO pages'],
      planningHints: ['Plan layout components before page components', 'Server Components first, add "use client" only when needed', 'Plan API Route Handlers separate from page components', 'Include loading.tsx and error.tsx for each route group'],
      testExamples: {
        unit: "import { render, screen } from '@testing-library/react';\nimport Page from './page';\n\ntest('renders heading', () => {\n  render(<Page />);\n  expect(screen.getByRole('heading')).toBeInTheDocument();\n});",
        integration: "const response = await fetch('/api/users', { method: 'POST', body: JSON.stringify({name: 'Test'}) });\nexpect(response.status).toBe(201);"
      }
    },
    'React Native': {
      structure: 'app/ (Expo Router) or src/screens, components/, hooks/, services/, assets/',
      keyCommands: 'npx expo start, expo prebuild, eas build, npx jest',
      patterns: 'Functional components + hooks, React Navigation/Expo Router, AsyncStorage, StyleSheet.create, Platform.select for platform-specific code',
      antiPatterns: 'Inline styles (use StyleSheet.create), heavy computation on JS thread, large FlatList without getItemLayout/keyExtractor, not using Platform.OS for platform checks, synchronous storage calls',
      testing: 'Jest + React Native Testing Library, detox for E2E',
      commonBugs: ['Platform-specific rendering not tested on both OS', 'Keyboard covering inputs (use KeyboardAvoidingView)', 'Memory leaks from unsubscribed listeners', 'Navigation state persistence issues', 'StatusBar behavior differences iOS vs Android'],
      verificationRules: ['Platform-specific code uses Platform.OS or Platform.select', 'FlatList has keyExtractor and getItemLayout', 'Navigation screens registered in navigator', 'Assets imported correctly (require() for local)', 'No web-only APIs used (document, window)'],
      planningHints: ['Plan shared components before screen-specific ones', 'Consider both iOS and Android in task descriptions', 'Plan navigation structure before individual screens', 'Include platform-specific testing tasks'],
      testExamples: {
        unit: "import { render, screen } from '@testing-library/react-native';\nimport { Button } from './Button';\n\ntest('renders button text', () => {\n  render(<Button title='Press me' />);\n  expect(screen.getByText('Press me')).toBeTruthy();\n});",
        integration: "const { getByTestId, getByText } = render(<LoginScreen />);\nfireEvent.changeText(getByTestId('email-input'), 'test@example.com');\nfireEvent.press(getByText('Login'));"
      }
    },
    'Express': {
      structure: 'routes/, middleware/, controllers/, models/, validators/',
      keyCommands: 'node server.js, npm start, npm test',
      patterns: 'Router middleware chain, error handling middleware, async/await with express-async-errors, request validation with Joi/Zod, controller-service separation',
      antiPatterns: 'Callback hell, no error middleware, sync operations blocking event loop, not validating request body, try/catch in every route (use express-async-errors)',
      testing: 'Jest/Mocha + supertest for HTTP assertions',
      commonBugs: ['Unhandled promise rejections crashing server', 'Missing error middleware (must have 4 params: err, req, res, next)', 'Route order matters (specific before generic)', 'CORS misconfiguration', 'Not closing DB connections on shutdown'],
      verificationRules: ['Error handling middleware exists (4 params: err, req, res, next)', 'Routes validate input before processing', 'Async handlers properly catch errors', 'CORS configured for production origins', 'Graceful shutdown handler exists'],
      planningHints: ['Plan middleware before routes', 'Error handling middleware is a separate task at the end', 'Group related routes in same router file', 'Plan validation schemas alongside route handlers'],
      testExamples: {
        unit: "const request = require('supertest');\nconst app = require('../app');\n\ntest('GET /api/users returns 200', async () => {\n  const res = await request(app).get('/api/users');\n  expect(res.status).toBe(200);\n});",
        integration: "const res = await request(app).post('/api/users').send({name: 'Test', email: 'test@example.com'});\nexpect(res.status).toBe(201);\nexpect(res.body.data).toHaveProperty('id');"
      }
    },
    'Django': {
      structure: 'apps/<name>/models.py, views.py, urls.py, serializers.py, admin.py, templates/',
      keyCommands: 'python manage.py runserver, makemigrations, migrate, createsuperuser, test, shell',
      patterns: 'Class-based views, Django ORM, DRF Serializers, ModelViewSet, middleware, signals, management commands',
      antiPatterns: 'N+1 queries (use select_related/prefetch_related), logic in views (use services), not using serializers for validation, raw SQL without parameterization',
      testing: 'pytest-django or TestCase, factory_boy for fixtures',
      migration: 'python manage.py makemigrations, python manage.py migrate, python manage.py migrate <app> zero (rollback)',
      commonBugs: ['Circular imports between apps', 'Migration conflicts in teams', 'Not using select_related causing N+1', 'Signals firing during tests unexpectedly', 'Timezone-naive datetime comparisons'],
      verificationRules: ['Migrations created for all model changes', 'URLs registered in app urls.py and included in root urls.py', 'Admin registered for all models', 'Serializers validate all user input', 'Permissions set on views'],
      planningHints: ['Plan models and migrations before views', 'Each app should be self-contained', 'Plan serializers alongside models', 'Include admin registration tasks', 'Plan management commands for data operations'],
      testExamples: {
        unit: "from django.test import TestCase\nfrom .models import User\n\nclass UserModelTest(TestCase):\n    def test_create_user(self):\n        user = User.objects.create(email='test@example.com')\n        self.assertEqual(user.email, 'test@example.com')",
        integration: "from rest_framework.test import APITestCase\n\nclass UserAPITest(APITestCase):\n    def test_create_user(self):\n        response = self.client.post('/api/users/', {'email': 'test@example.com'})\n        self.assertEqual(response.status_code, 201)"
      }
    },
    'Rails': {
      structure: 'app/models, app/controllers, config/routes.rb, db/migrate',
      keyCommands: 'rails generate model, rails generate controller, rails db:migrate, rails server, bundle exec rspec',
      patterns: 'ActiveRecord, RESTful routes, concerns, service objects, strong parameters',
      antiPatterns: 'Fat models (extract services), callbacks abuse, N+1 (use includes/preload), skip_before_action overuse',
      testing: 'RSpec + FactoryBot, system tests with Capybara',
      migration: 'rails generate migration CreateX, rails db:migrate, rails db:rollback',
      commonBugs: ['N+1 queries (use .includes or .preload)', 'Mass assignment without strong params', 'Missing database indexes on foreign keys', 'Callback chains causing side effects', 'Not using transactions for multi-record writes'],
      verificationRules: ['Migrations exist for all new tables/columns', 'Routes defined in config/routes.rb', 'Strong parameters in controllers', 'Factory defined for each model', 'Indexes exist on foreign key columns'],
      planningHints: ['Plan migrations before models', 'Each resource needs: migration, model, controller, factory, spec', 'Use concerns for shared model behavior', 'Group API endpoints by resource'],
      testExamples: {
        unit: "RSpec.describe User, type: :model do\n  it 'validates email presence' do\n    user = build(:user, email: nil)\n    expect(user).not_to be_valid\n  end\nend",
        integration: "RSpec.describe 'Users API', type: :request do\n  it 'creates a user' do\n    post '/api/users', params: { user: { email: 'test@example.com' } }\n    expect(response).to have_http_status(:created)\n  end\nend"
      }
    },
    'Vue.js': {
      structure: 'src/components, src/views, src/stores (Pinia), src/router',
      keyCommands: 'npm run dev, npm run build',
      patterns: 'Composition API, Pinia stores, Vue Router, SFC (Single File Components)',
      antiPatterns: 'Options API in new code, mutating props, watchers for everything',
      testing: 'Vitest + Vue Test Utils'
    },
    'NestJS': {
      structure: 'src/modules/<name>/, <name>.controller.ts, <name>.service.ts, <name>.module.ts, <name>.dto.ts',
      keyCommands: 'nest generate resource, nest generate module, nest start --watch, npm run test, npm run test:e2e',
      patterns: 'Dependency injection, decorators, guards, interceptors, pipes, DTOs with class-validator',
      antiPatterns: 'Business logic in controllers, skipping DTOs, circular dependencies, field injection',
      testing: 'Jest with @nestjs/testing, e2e with supertest',
      commonBugs: ['Circular dependency between modules', 'Missing @Injectable() decorator', 'Not using DTOs for request validation', 'Guards not applied to entire controller', 'Missing global exception filter'],
      verificationRules: ['DTOs defined for all request/response types', 'Services use @Injectable() decorator', 'Guards applied to protected routes', 'Modules properly import/export providers', 'Global filters/pipes registered in main.ts'],
      planningHints: ['Plan module structure before implementation', 'Each resource needs: module, controller, service, DTOs, spec', 'Plan guards and interceptors as cross-cutting concerns'],
      testExamples: {
        unit: "describe('UsersService', () => {\n  let service: UsersService;\n  beforeEach(async () => {\n    const module = await Test.createTestingModule({\n      providers: [UsersService],\n    }).compile();\n    service = module.get(UsersService);\n  });\n  it('should create user', () => {\n    expect(service.create({ email: 'test@test.com' })).toBeDefined();\n  });\n});",
        integration: "describe('Users (e2e)', () => {\n  it('/users (POST)', () => {\n    return request(app.getHttpServer())\n      .post('/users')\n      .send({ email: 'test@test.com' })\n      .expect(201);\n  });\n});"
      }
    },
    'Flutter': {
      structure: 'lib/screens, lib/widgets, lib/models, lib/services',
      keyCommands: 'flutter run, flutter build, flutter test',
      patterns: 'BLoC/Provider/Riverpod state management, Widget composition, Navigator 2.0',
      antiPatterns: 'Deep widget trees (extract widgets), setState everywhere, blocking UI thread',
      testing: 'flutter_test, widget tests, integration_test'
    },
    'Spring Boot': {
      structure: 'src/main/java/com/example/, controllers/, services/, repositories/, entities/, dto/',
      keyCommands: 'mvn spring-boot:run, ./gradlew bootRun, mvn test, ./gradlew test',
      patterns: '@RestController, @Service, @Repository, JPA entities, constructor injection, @Transactional',
      antiPatterns: 'Field injection (use constructor), business logic in controllers, N+1 JPA (use @EntityGraph), mutable entities in DTOs',
      testing: 'JUnit 5 + Mockito, @SpringBootTest, @WebMvcTest, @DataJpaTest',
      commonBugs: ['N+1 queries with JPA relationships (use @EntityGraph or JOIN FETCH)', 'Missing @Transactional on service methods', 'LazyInitializationException outside session', 'Not using DTOs (exposing entities to API)', 'Missing @Valid on controller parameters'],
      verificationRules: ['DTOs separate from JPA entities', 'Constructor injection (no @Autowired on fields)', '@Transactional on service write operations', 'Repository tests with @DataJpaTest', 'Controller tests with @WebMvcTest'],
      planningHints: ['Plan JPA entities and DTOs before controllers', 'Each resource: entity, repository, service, controller, DTO, tests', 'Plan database migrations with Flyway/Liquibase', 'Group by domain module'],
      testExamples: {
        unit: "@WebMvcTest(UserController.class)\nclass UserControllerTest {\n    @Autowired MockMvc mockMvc;\n    @MockBean UserService service;\n    @Test\n    void shouldCreateUser() throws Exception {\n        mockMvc.perform(post(\"/users\").contentType(\"application/json\")\n            .content(\"{\\\"email\\\":\\\"test@test.com\\\"}\"))\n            .andExpect(status().isCreated());\n    }\n}",
        integration: "@SpringBootTest\n@AutoConfigureMockMvc\nclass UserIntegrationTest {\n    @Autowired MockMvc mockMvc;\n    @Test\n    void shouldReturnUsers() throws Exception {\n        mockMvc.perform(get(\"/users\")).andExpect(status().isOk());\n    }\n}"
      }
    },
    'FastAPI': {
      structure: 'app/main.py, app/routers/, app/models/, app/schemas/, app/dependencies.py, app/crud/',
      keyCommands: 'uvicorn app.main:app --reload, pytest, alembic upgrade head',
      patterns: 'Pydantic models for validation, Depends() for dependency injection, async/await, path operations, background tasks, lifespan events',
      antiPatterns: 'Sync database calls in async endpoints, no Pydantic validation, global mutable state, not using Depends() for shared logic, blocking the event loop',
      testing: 'pytest + httpx AsyncClient',
      migration: 'alembic init, alembic revision --autogenerate -m "description", alembic upgrade head',
      commonBugs: ['Mixing sync/async database drivers', 'Pydantic v2 model_validator vs v1 validator', 'Circular imports in routers', 'Not closing DB connections in lifespan', 'CORS middleware order matters'],
      verificationRules: ['Pydantic schemas exist for all request/response models', 'Dependencies use Depends() injection', 'Async endpoints use async database driver', 'Alembic migrations exist for schema changes', 'Error handlers return consistent JSON format'],
      planningHints: ['Plan Pydantic schemas before routers', 'Plan database models with Alembic migrations', 'Group related endpoints in same router', 'Plan dependency injection for shared resources (DB, auth)'],
      testExamples: {
        unit: "from httpx import AsyncClient, ASGITransport\nfrom app.main import app\n\nasync def test_read_users():\n    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as ac:\n        response = await ac.get('/users')\n    assert response.status_code == 200",
        integration: "async def test_create_user(client: AsyncClient):\n    response = await client.post('/users', json={'email': 'test@example.com'})\n    assert response.status_code == 201\n    assert response.json()['email'] == 'test@example.com'"
      }
    },
    'Astro': {
      structure: 'src/pages, src/components, src/layouts, public/',
      keyCommands: 'npm run dev, astro build',
      patterns: 'Islands architecture, .astro components, content collections, SSG by default',
      antiPatterns: 'Client-side JS when static works, large island components, ignoring content collections',
      testing: 'Vitest for logic, Playwright for E2E'
    },
    'SvelteKit': {
      structure: 'src/routes, src/lib, src/lib/components',
      keyCommands: 'npm run dev, npm run build',
      patterns: 'File-based routing, load functions, stores, form actions',
      antiPatterns: 'Client-side fetching in load functions, reactive statements abuse',
      testing: 'Vitest + @testing-library/svelte, Playwright'
    }
  }
};

/**
 * Generate role-specific technology expertise from 3 layers.
 * @param {string} devcortexDir
 * @param {string} [role='general'] - 'planner' | 'executor' | 'verifier' | 'general'
 * @returns {string} Markdown expertise block for template injection
 */
function generateExpertise(devcortexDir, role = 'general') {
  const detection = readDetection(devcortexDir);
  if (!detection) return '';

  const sections = [];
  const stack = detection.stack || {};
  const lang = stack.language || stack.primary?.language;
  const framework = stack.framework || stack.primary?.framework;
  const frontend = stack.frontend;
  const features = detection.features || [];

  sections.push('## Stack Expertise');
  sections.push('');

  // Language guidance
  const langInfo = lang ? STACK_PATTERNS.languages[lang.toLowerCase()] : null;
  if (langInfo) {
    sections.push(`### Language: ${lang}`);
    sections.push(`- Test framework: ${langInfo.testFramework}`);
    sections.push(`- Package manager: ${langInfo.packageManager}`);
    sections.push(`- Naming: ${langInfo.naming}`);
    sections.push('');
  }

  // Primary framework guidance
  const fwInfo = framework ? findFrameworkPattern(framework) : null;
  if (fwInfo) {
    sections.push(`### Framework: ${framework}`);
    sections.push(`- **File structure:** ${fwInfo.structure}`);
    sections.push(`- **Key commands:** ${fwInfo.keyCommands}`);
    sections.push(`- **Patterns to follow:** ${fwInfo.patterns}`);
    sections.push(`- **Anti-patterns to AVOID:** ${fwInfo.antiPatterns}`);
    sections.push(`- **Testing:** ${fwInfo.testing}`);
    sections.push('');
  }

  // Frontend framework (multi-stack)
  if (frontend?.framework) {
    const frontendInfo = findFrameworkPattern(frontend.framework);
    if (frontendInfo) {
      sections.push(`### Frontend: ${frontend.framework}`);
      sections.push(`- **Structure:** ${frontendInfo.structure}`);
      sections.push(`- **Patterns:** ${frontendInfo.patterns}`);
      sections.push(`- **Anti-patterns:** ${frontendInfo.antiPatterns}`);
      if (frontend.css) sections.push(`- **CSS:** ${frontend.css}`);
      if (frontend.bundler) sections.push(`- **Bundler:** ${frontend.bundler}`);
      sections.push('');
    }
  }

  // Feature-specific guidance
  if (features.length > 0) {
    sections.push(`### Detected Features`);
    sections.push(`This project already has: ${features.join(', ')}`);
    sections.push('When modifying these features, extend existing patterns rather than rebuilding.');
    sections.push('');
  }

  // Workspace siblings
  if (detection.workspace?.siblings?.length > 0) {
    sections.push(`### Related Projects`);
    for (const s of detection.workspace.siblings) {
      sections.push(`- **${s.name}:** ${s.stack?.framework || s.stack?.language || 'unknown'}`);
    }
    sections.push('Consider API contract compatibility when modifying shared interfaces.');
    sections.push('');
  }

  // LAYER 2: Codebase analysis (project-specific patterns) — expanded data feed
  const codebaseDir = path.join(devcortexDir, 'codebase');
  if (fs.existsSync(codebaseDir)) {
    const conventionsPath = path.join(codebaseDir, 'CONVENTIONS.md');
    const stackPath = path.join(codebaseDir, 'STACK.md');
    const testingPath = path.join(codebaseDir, 'TESTING.md');
    const concernsPath = path.join(codebaseDir, 'CONCERNS.md');

    if (fs.existsSync(conventionsPath)) {
      try {
        const conventions = fs.readFileSync(conventionsPath, 'utf8');
        const limit = role === 'executor' || role === 'reviewer' ? 4000 : 2000;
        sections.push('### Project-Specific Conventions (from codebase analysis)');
        sections.push('```conventions');
        sections.push(conventions.slice(0, limit));
        sections.push('```');
        sections.push('');
      } catch { /* skip unreadable */ }
    }

    if (['planner', 'executor', 'reviewer'].includes(role) && fs.existsSync(stackPath)) {
      try {
        const stackAnalysis = fs.readFileSync(stackPath, 'utf8');
        sections.push('### Existing Stack Details');
        sections.push('```stack');
        sections.push(stackAnalysis.slice(0, 2000));
        sections.push('```');
        sections.push('');
      } catch { /* skip unreadable */ }
    }

    if (['executor', 'test-generator', 'reviewer'].includes(role) && fs.existsSync(testingPath)) {
      try {
        const testingInfo = fs.readFileSync(testingPath, 'utf8');
        sections.push('### Project Testing Patterns (from codebase analysis)');
        sections.push('```testing');
        sections.push(testingInfo.slice(0, 2000));
        sections.push('```');
        sections.push('Follow these existing test patterns when writing new tests.');
        sections.push('');
      } catch { /* skip unreadable */ }
    }

    if (['reviewer', 'verifier', 'planner'].includes(role) && fs.existsSync(concernsPath)) {
      try {
        const concerns = fs.readFileSync(concernsPath, 'utf8');
        sections.push('### Known Concerns & Technical Debt');
        sections.push('```concerns');
        sections.push(concerns.slice(0, 1500));
        sections.push('```');
        sections.push('Be aware of these issues when reviewing or planning changes.');
        sections.push('');
      } catch { /* skip unreadable */ }
    }
  }

  // LAYER 2b: ADR references — architectural decisions feed
  const adrsDir = path.join(devcortexDir, 'adrs');
  if (fs.existsSync(adrsDir)) {
    try {
      const adrFiles = fs.readdirSync(adrsDir).filter(f => /^ADR-\d+\.md$/.test(f)).sort();
      if (adrFiles.length > 0) {
        sections.push('### Architecture Decision Records');
        sections.push('These decisions MUST be respected in all new code:');
        for (const f of adrFiles.slice(-10)) { // last 10 ADRs
          try {
            const content = fs.readFileSync(path.join(adrsDir, f), 'utf8');
            const titleMatch = content.match(/^#\s+(.+)/m);
            const statusMatch = content.match(/status:\s*(\w+)/i);
            const decisionMatch = content.match(/## Decision\s*\n([\s\S]*?)(?=\n## |$)/);
            const title = titleMatch ? titleMatch[1] : f;
            const status = statusMatch ? statusMatch[1] : 'unknown';
            const decision = decisionMatch ? decisionMatch[1].trim().slice(0, 150) : '';
            if (status !== 'superseded' && status !== 'deprecated') {
              sections.push(`- **${f.replace('.md', '')}** [${status}]: ${title}${decision ? ' — ' + decision : ''}`);
            }
          } catch { /* skip unreadable ADR */ }
        }
        sections.push('');
      }
    } catch { /* skip if dir unreadable */ }
  }

  // LAYER 2c: Prior phase context — inter-phase awareness
  if (['planner', 'executor', 'reviewer'].includes(role)) {
    const phasesDir = path.join(devcortexDir, 'phases');
    if (fs.existsSync(phasesDir)) {
      try {
        const phaseDirs = fs.readdirSync(phasesDir, { withFileTypes: true })
          .filter(d => d.isDirectory())
          .map(d => d.name)
          .sort();
        const priorSummaries = [];
        for (const dir of phaseDirs.slice(-5)) { // last 5 phases
          const summaryFiles = fs.readdirSync(path.join(phasesDir, dir))
            .filter(f => f.startsWith('SUMMARY'));
          for (const sf of summaryFiles.slice(0, 2)) { // first 2 summaries per phase
            try {
              const content = fs.readFileSync(path.join(phasesDir, dir, sf), 'utf8');
              const excerpt = content.slice(0, 500);
              priorSummaries.push(`#### ${dir}/${sf}\n${excerpt}`);
            } catch { /* skip */ }
          }
        }
        if (priorSummaries.length > 0) {
          sections.push('### Prior Phase Context');
          sections.push('Previous phases established these patterns and decisions:');
          sections.push(priorSummaries.join('\n\n'));
          sections.push('');
          sections.push('Build on these established patterns. Do NOT contradict prior decisions unless explicitly required.');
          sections.push('');
        }
      } catch { /* skip if phases unreadable */ }
    }
  }

  // LAYER 3: Context7 live documentation queries
  if (framework || lang) {
    const ctx7 = generateContext7Queries(detection);
    if (ctx7) sections.push(ctx7);
  }

  // Unknown framework: Context7 becomes PRIMARY (not fallback)
  if (!fwInfo && (framework || lang)) {
    sections.push(`### ${framework || lang} Project`);
    sections.push(`IMPORTANT: No built-in patterns for ${framework || lang}.`);
    sections.push('You MUST use Context7 to look up framework conventions BEFORE writing code:');
    sections.push(`1. Use resolve-library-id to find "${framework || lang}"`);
    sections.push('2. Query for: file structure, naming conventions, testing patterns');
    sections.push('3. Follow the retrieved conventions strictly');
    sections.push('');
  }

  // Role-specific deep guidance with framework-specific content
  if (role === 'planner' && fwInfo) {
    sections.push('### Planner Guidance');
    sections.push('- Ensure task file paths match framework directory structure');
    sections.push('- Include test tasks using the detected test framework');
    sections.push('- Set must_haves that reference framework conventions');
    if (fwInfo.planningHints) {
      sections.push('');
      sections.push(`### ${framework} Planning Rules`);
      for (const hint of fwInfo.planningHints) {
        sections.push(`- ${hint}`);
      }
    }
    if (fwInfo.migration) {
      sections.push(`- Migration commands: ${fwInfo.migration}`);
    }
    if (fwInfo.testExamples) {
      sections.push('');
      sections.push(`### Example must_haves for ${framework}`);
      sections.push('```yaml');
      sections.push('truths:');
      if (fwInfo.verificationRules) {
        for (const rule of fwInfo.verificationRules.slice(0, 3)) {
          sections.push(`  - "${rule}"`);
        }
      }
      sections.push('```');
    }
    sections.push('');
  } else if (role === 'executor' && fwInfo) {
    sections.push('### Executor Guidance');
    sections.push('- Use framework CLI commands (listed above) to scaffold where possible');
    sections.push('- Follow naming conventions strictly');
    sections.push('- AVOID all listed anti-patterns');
    sections.push('- Write tests in the detected test framework');
    if (fwInfo.commonBugs) {
      sections.push('');
      sections.push(`### Common ${framework} Bugs to Avoid`);
      const bugs = Array.isArray(fwInfo.commonBugs) ? fwInfo.commonBugs : fwInfo.commonBugs.split(', ');
      for (const [i, bug] of bugs.entries()) {
        sections.push(`${i + 1}. ${bug}`);
      }
    }
    if (fwInfo.testExamples) {
      sections.push('');
      sections.push(`### Example Test (${framework})`);
      sections.push('```');
      sections.push(fwInfo.testExamples.unit);
      sections.push('```');
    }
    sections.push('');
  } else if (role === 'verifier' && fwInfo) {
    sections.push('### Verifier Guidance');
    sections.push('- Verify files are in correct framework directories');
    sections.push('- Check naming follows detected conventions');
    sections.push('- Scan for anti-patterns from the list above');
    sections.push('- Verify tests use the correct test framework');
    if (fwInfo.verificationRules) {
      sections.push('');
      sections.push(`### ${framework} Verification Checklist`);
      for (const rule of fwInfo.verificationRules) {
        sections.push(`- [ ] ${rule}`);
      }
    }
    sections.push('');
  } else if (role === 'reviewer' && fwInfo) {
    sections.push('### Reviewer Guidance');
    sections.push(`- Check code follows ${framework} conventions`);
    if (fwInfo.antiPatterns) {
      sections.push(`- Scan for anti-patterns: ${fwInfo.antiPatterns}`);
    }
    if (fwInfo.patterns) {
      sections.push(`- Verify patterns used: ${fwInfo.patterns}`);
    }
    sections.push('- Compare naming with existing project files');
    sections.push('- Flag over-engineering: unnecessary abstractions, premature optimization');
    if (fwInfo.verificationRules) {
      sections.push('');
      sections.push(`### ${framework} Review Checklist`);
      for (const rule of fwInfo.verificationRules) {
        sections.push(`- [ ] ${rule}`);
      }
    }
    sections.push('');
  } else {
    // Generic role guidance (no framework info or general role)
    if (role === 'planner') {
      sections.push('### Planner Guidance');
      sections.push('- Ensure task file paths match framework directory structure');
      sections.push('- Include test tasks using the detected test framework');
      sections.push('- Set must_haves that reference framework conventions');
    } else if (role === 'executor') {
      sections.push('### Executor Guidance');
      sections.push('- Use framework CLI commands (listed above) to scaffold where possible');
      sections.push('- Follow naming conventions strictly');
      sections.push('- AVOID all listed anti-patterns');
      sections.push('- Write tests in the detected test framework');
    } else if (role === 'verifier') {
      sections.push('### Verifier Guidance');
      sections.push('- Verify files are in correct framework directories');
      sections.push('- Check naming follows detected conventions');
      sections.push('- Scan for anti-patterns from the list above');
      sections.push('- Verify tests use the correct test framework');
    }
    sections.push('');
  }

  return sections.join('\n');
}

/**
 * Find a framework pattern by name (case-insensitive, partial match).
 * @param {string} name - Framework name to look up
 * @returns {object|null} Framework pattern object or null
 */
function findFrameworkPattern(name) {
  if (!name) return null;
  const lower = name.toLowerCase();
  // Exact match first
  for (const [key, value] of Object.entries(STACK_PATTERNS.frameworks)) {
    if (key.toLowerCase() === lower) return value;
  }
  // startsWith match (e.g., "Next.js 15" matches "Next.js")
  for (const [key, value] of Object.entries(STACK_PATTERNS.frameworks)) {
    if (lower.startsWith(key.toLowerCase()) || key.toLowerCase().startsWith(lower)) {
      return value;
    }
  }
  return null;
}

/**
 * Generate Context7 lookup instructions for the detected stack.
 * @param {object|string} detectionOrDevcortexDir - Parsed detection object or devcortexDir path
 * @returns {string} Context7 query instructions
 */
function generateContext7Queries(detectionOrDevcortexDir) {
  const detection = typeof detectionOrDevcortexDir === 'string'
    ? readDetection(detectionOrDevcortexDir)
    : detectionOrDevcortexDir;
  if (!detection) return '';

  const framework = detection.stack?.framework || detection.stack?.primary?.framework;
  const lang = detection.stack?.language || detection.stack?.primary?.language;

  if (!framework && !lang) return '';

  const lines = [];
  lines.push('### Live Documentation (Context7)');
  lines.push('If Context7 MCP is available, query for latest docs:');
  if (framework) {
    lines.push(`1. resolve-library-id: "${framework}"`);
    lines.push(`2. query-docs with the resolved ID for task-relevant topics`);
  }
  if (lang && lang !== 'javascript' && lang !== 'typescript') {
    lines.push(`- Also check: "${lang} standard library" for core patterns`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Get the detected framework name mapped to overlay directory name.
 * @param {string} devcortexDir
 * @returns {string|null} Overlay directory name (e.g., 'laravel', 'nextjs') or null
 */
function getDetectedFramework(devcortexDir) {
  const detection = readDetection(devcortexDir);
  if (!detection?.stack?.primary?.framework && !detection?.stack?.framework) return null;
  const fw = (detection.stack.primary?.framework || detection.stack.framework).toLowerCase();
  const map = {
    'laravel': 'laravel', 'next.js': 'nextjs', 'react native': 'react-native',
    'express': 'express', 'django': 'django', 'fastapi': 'fastapi',
    'rails': 'rails', 'vue.js': 'vuejs', 'nestjs': 'nestjs',
    'flutter': 'flutter', 'spring boot': 'spring-boot', 'sveltekit': 'sveltekit',
    'astro': 'astro'
  };
  return map[fw] || null;
}

module.exports = {
  generateExpertise,
  generateContext7Queries,
  findFrameworkPattern,
  getDetectedFramework,
  STACK_PATTERNS
};
