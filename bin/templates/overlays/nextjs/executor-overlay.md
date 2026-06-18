## Next.js-Specific Execution Rules

### App Router
- Server Components are the default — only add `"use client"` when you need interactivity
- Use `loading.tsx` for Suspense boundaries on async pages
- Use `error.tsx` for error boundaries
- Place shared layouts in `layout.tsx` at each route segment

### Data Fetching
- Fetch data in Server Components, not in client useEffect
- Use Server Actions for mutations (form submissions, data writes)
- Cache fetch results with `next.revalidate` or `cache: 'force-cache'`
- Use `generateStaticParams()` for static generation of dynamic routes

### API Route Handlers
- Export named functions matching HTTP methods: `GET`, `POST`, `PUT`, `DELETE`
- Use `NextRequest` and `NextResponse` types
- Place in `app/api/` directory

### Testing
- Use `@testing-library/react` for component tests
- Mock `next/navigation` hooks in tests
- Test Server Components as async functions
- Use `render()` + `screen.getByRole()` pattern
