'use strict';

/**
 * Stack Intelligence — Framework Catalog
 *
 * Knowledge base mapping detected frameworks to their capabilities,
 * Context7 documentation sources, specialist agents, and commands.
 * Used by agent-generator.cjs and the enrich command.
 */
const FRAMEWORK_CATALOG = {
  'Laravel': {
    language: 'php',
    context7Id: 'laravel/framework',
    capabilities: ['eloquent', 'migrations', 'artisan', 'queues', 'authentication', 'routing', 'middleware', 'testing'],
    agents: [
      { name: 'eloquent-expert', focus: 'ORM, relationships, query builder', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'artisan-specialist', focus: 'CLI commands, migrations, seeders', tools: 'Read, Write, Bash, Grep, Glob' }
    ],
    commands: [
      { name: 'eloquent', description: 'Generate Eloquent models and relationships' },
      { name: 'queue-job', description: 'Create and manage Laravel queue jobs' }
    ]
  },
  'Next.js': {
    language: 'javascript',
    context7Id: 'vercel/next.js',
    capabilities: ['app-router', 'server-components', 'route-handlers', 'server-actions', 'middleware', 'api-routes'],
    agents: [
      { name: 'app-router-expert', focus: 'App Router, layouts, loading, error boundaries', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'rsc-specialist', focus: 'React Server Components, data fetching, caching', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: [
      { name: 'route', description: 'Generate Next.js routes and API handlers' },
      { name: 'component', description: 'Create Next.js components with proper patterns' }
    ]
  },
  'Django': {
    language: 'python',
    context7Id: 'django/django',
    capabilities: ['orm', 'migrations', 'admin', 'views', 'forms', 'drf', 'authentication'],
    agents: [
      { name: 'django-orm-expert', focus: 'Models, querysets, migrations', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'drf-specialist', focus: 'Django REST Framework serializers, viewsets', tools: 'Read, Write, Edit, Bash, Grep, Glob' }
    ],
    commands: [
      { name: 'model', description: 'Generate Django models with migrations' },
      { name: 'api-endpoint', description: 'Create DRF API endpoints' }
    ]
  },
  'FastAPI': {
    language: 'python',
    context7Id: 'fastapi/fastapi',
    capabilities: ['routes', 'pydantic', 'dependency-injection', 'middleware', 'background-tasks'],
    agents: [
      { name: 'fastapi-expert', focus: 'Routes, Pydantic models, dependency injection', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'fastapi-async-specialist', focus: 'Async handlers, background tasks, WebSocket endpoints', tools: 'Read, Write, Edit, Bash, Grep, Glob' }
    ],
    commands: [
      { name: 'endpoint', description: 'Create FastAPI endpoints with Pydantic schemas' }
    ]
  },
  'React Native': {
    language: 'javascript',
    context7Id: 'facebook/react-native',
    capabilities: ['navigation', 'native-modules', 'expo', 'animations', 'state-management'],
    agents: [
      { name: 'rn-navigation-expert', focus: 'React Navigation, deep linking, tab/stack navigators', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'expo-specialist', focus: 'Expo modules, EAS Build, OTA updates', tools: 'Read, Write, Edit, Bash, Grep, Glob' }
    ],
    commands: [
      { name: 'screen', description: 'Create new screen with navigation integration' }
    ]
  },
  'NestJS': {
    language: 'javascript',
    context7Id: 'nestjs/nest',
    capabilities: ['modules', 'providers', 'guards', 'interceptors', 'pipes', 'microservices'],
    agents: [
      { name: 'nestjs-architect', focus: 'Module design, dependency injection, guards', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'nestjs-testing-specialist', focus: 'Unit testing with mocks, e2e testing, test modules', tools: 'Read, Write, Edit, Bash, Grep, Glob' }
    ],
    commands: [
      { name: 'resource', description: 'Generate NestJS CRUD resource with DTOs' }
    ]
  },
  'Vue.js': {
    language: 'javascript',
    context7Id: 'vuejs/core',
    capabilities: ['composition-api', 'pinia', 'vue-router', 'vite'],
    agents: [
      { name: 'vue-composition-expert', focus: 'Composition API, composables, reactivity', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: [
      { name: 'composable', description: 'Create Vue composables and components' }
    ]
  },
  'Express': {
    language: 'javascript',
    context7Id: 'expressjs/express',
    capabilities: ['routing', 'middleware', 'error-handling', 'templating'],
    agents: [
      { name: 'express-expert', focus: 'Routing, middleware chains, error handling', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'express-middleware-specialist', focus: 'Custom middleware, auth guards, rate limiting, CORS', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: []
  },
  'SvelteKit': {
    language: 'javascript',
    context7Id: 'sveltejs/kit',
    capabilities: ['routes', 'load-functions', 'form-actions', 'hooks', 'adapters'],
    agents: [
      { name: 'sveltekit-expert', focus: 'Routes, load functions, form actions', tools: 'Read, Write, Edit, Grep, Glob' },
      { name: 'svelte-store-specialist', focus: 'Svelte stores, reactivity, component composition', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: []
  },
  'Spring Boot': {
    language: 'java',
    context7Id: 'spring-projects/spring-boot',
    capabilities: ['rest-controllers', 'jpa', 'security', 'dependency-injection', 'testing'],
    agents: [
      { name: 'spring-jpa-expert', focus: 'JPA entities, repositories, query methods, transactions', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'spring-security-specialist', focus: 'Spring Security, OAuth2, JWT, role-based access', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: []
  },
  'Flutter': {
    language: 'dart',
    context7Id: 'flutter/flutter',
    capabilities: ['widgets', 'state-management', 'navigation', 'platform-channels', 'testing'],
    agents: [
      { name: 'flutter-widget-expert', focus: 'Widget composition, state management, animations', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'flutter-platform-specialist', focus: 'Platform channels, native integration, plugins', tools: 'Read, Write, Edit, Bash, Grep, Glob' }
    ],
    commands: []
  },
  'Rails': {
    language: 'ruby',
    context7Id: 'rails/rails',
    capabilities: ['activerecord', 'controllers', 'views', 'migrations', 'testing', 'jobs'],
    agents: [
      { name: 'activerecord-expert', focus: 'Models, associations, validations, migrations, scopes', tools: 'Read, Write, Edit, Bash, Grep, Glob' },
      { name: 'rails-controller-specialist', focus: 'Controllers, routes, strong params, API mode', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: []
  },
  'Astro': {
    language: 'javascript',
    context7Id: 'withastro/astro',
    capabilities: ['islands', 'content-collections', 'ssr', 'integrations'],
    agents: [
      { name: 'astro-island-expert', focus: 'Island architecture, partial hydration, content collections', tools: 'Read, Write, Edit, Grep, Glob' }
    ],
    commands: []
  }
};

/**
 * Get the full catalog entry for a framework.
 * @param {string} framework - Framework name (case-sensitive, e.g. 'Laravel')
 * @returns {object|null}
 */
function getCatalogEntry(framework) {
  return FRAMEWORK_CATALOG[framework] || null;
}

/**
 * Get the capabilities array for a framework.
 * @param {string} framework - Framework name
 * @returns {string[]}
 */
function getCapabilities(framework) {
  const entry = FRAMEWORK_CATALOG[framework];
  return entry ? entry.capabilities : [];
}

/**
 * Get all framework names in the catalog.
 * @returns {string[]}
 */
function getAllFrameworks() {
  return Object.keys(FRAMEWORK_CATALOG);
}

module.exports = { FRAMEWORK_CATALOG, getCatalogEntry, getCapabilities, getAllFrameworks };
