## Next.js-Specific Verification

### Route Structure
- [ ] Page components exist in `app/` directory structure
- [ ] `loading.tsx` exists for pages with async data fetching
- [ ] `error.tsx` exists for route segments with error-prone operations
- [ ] `layout.tsx` exists for shared navigation/headers

### Component Checks
- [ ] Client components have `"use client"` directive at top
- [ ] Server Components do NOT use hooks (useState, useEffect)
- [ ] No `useEffect` for data fetching in server-renderable pages

### API Route Checks
- [ ] Route Handlers export correct HTTP method functions
- [ ] Responses use `NextResponse.json()` format
- [ ] Error responses return appropriate status codes

### Metadata
- [ ] Pages export `metadata` or `generateMetadata()` for SEO
- [ ] Dynamic routes have `generateStaticParams()` if applicable
