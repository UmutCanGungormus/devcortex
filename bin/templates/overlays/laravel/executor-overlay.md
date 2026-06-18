## Laravel-Specific Execution Rules

### Migrations
- Always create migration before model: `php artisan make:migration create_X_table`
- Use `php artisan make:model -mf` to scaffold model + migration + factory together
- Test migration rollback: `php artisan migrate:rollback --step=1`
- Never modify existing migrations in production — create new ones

### Eloquent
- Use query scopes for reusable queries: `scopeActive`, `scopeVerified`
- Never use raw SQL in controllers — use Eloquent or Query Builder
- Always eager-load relationships: `User::with('posts')->get()` to prevent N+1
- Use `$fillable` or `$guarded` on every model — never leave mass assignment unprotected

### Controllers
- Use API Resource Controllers: `php artisan make:controller UserController --api`
- Validate with Form Requests, not inline: `php artisan make:request StoreUserRequest`
- Return API Resources for JSON: `return new UserResource($user)`
- Keep controllers thin — extract business logic to Service or Action classes

### Queue Jobs
- Always implement `ShouldQueue` for background tasks
- Use `$tries` and `$backoff` properties for retry strategy
- Implement `failed()` method for error handling
- Never use `resolve()` in job constructor — serialize only IDs

### Testing
- Use `RefreshDatabase` trait for database tests
- Use factories for test data: `User::factory()->create()`
- Assert database state: `$this->assertDatabaseHas('users', ['email' => ...])`
- Use `actingAs($user)` for authenticated requests
