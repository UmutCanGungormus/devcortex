## Next.js-Specific Planning

### Task Ordering
1. **Layouts first**: Create layout.tsx before page components
2. **Server Components first**: Default to Server Components, add "use client" only when needed
3. **API Routes separate**: Plan Route Handlers as distinct tasks from pages
4. **Error boundaries**: Include loading.tsx and error.tsx for each route group

### Standard Feature Pattern
For each new route/feature, plan these tasks:
1. Layout component (if new route group)
2. Page component (Server Component by default)
3. Loading state (loading.tsx)
4. Error boundary (error.tsx)
5. API Route Handler (if needed)
6. Client components (only for interactivity)
7. Tests

### must_haves Template for Next.js
```yaml
truths:
  - "Page renders correctly as Server Component"
  - "loading.tsx shows skeleton/spinner during data fetch"
  - "error.tsx catches and displays errors gracefully"
  - "No useEffect used for data fetching (Server Component handles it)"
artifacts:
  - path: "app/{route}/page.tsx"
  - path: "app/{route}/loading.tsx"
  - path: "app/{route}/error.tsx"
```
